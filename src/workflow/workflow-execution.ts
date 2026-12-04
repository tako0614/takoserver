import type { TakoformInterfaceRef } from "../interface-ref.ts";
import type { Clock, JsonObject, Row, Sql, SqlParam, SqlStatement } from "../ports.ts";
import {
  addDuration,
  encodeDocument,
  generatedIdentifier,
  inputIdentifier,
  normalizeScope,
  nullableString,
  parseDocument,
  rowValue,
} from "../workflow-data.ts";
import {
  isWorkflowCallInputError,
  isWorkflowRuntimeError,
  isWorkflowStepError,
  type WorkflowApplicationOutcome,
  type WorkflowDriver,
  WorkflowRuntimeError,
  WorkflowStepError,
} from "../workflow-driver.ts";
import {
  createWorkflowInstances,
  isExactWorkflowV3InterfaceRef,
  WORKFLOW_MAX_TERMINAL_RETENTION_SECONDS,
  type WorkflowErrorReason,
  WorkflowInstanceError,
  type WorkflowInstanceStatus,
  type WorkflowInstances,
  type WorkflowScope,
} from "./workflow-instances.ts";
import {
  requireWorkflowResourceDeletionContribution,
  type WorkflowResourceDeletionContribution,
  workflowResourceLiveSql,
} from "./workflow-resource-lifecycle.ts";
import {
  requireV2WorkflowResourceAuthority,
  type V2WorkflowResourceAuthority,
  v2WorkflowLiveSql,
} from "./workflow-v2-resource-authority.ts";

export {
  type WorkflowApplicationOutcome,
  WorkflowCallInputError,
  type WorkflowDriver,
  WorkflowRuntimeError,
  WorkflowStepError,
} from "../workflow-driver.ts";

/**
 * Private isolation protocol, NOT the JavaScript Binding/callee API.
 *
 * openPaused registers before resolving and evaluates no application code.
 * run and extendDeadline must refuse an already-stopped/expired context.
 * stop is linearizable against those operations: "stopped" acknowledges that
 * this exact registered context cannot execute again. "not_registered" does
 * not acknowledge an opening context. Deadlines must survive controller loss.
 *
 * No self-host or WfP adapter currently qualifies this protocol.
 */
export interface WorkflowExecutionHost {
  /**
   * The controller calls this once for the exact current SQL claim identity.
   * After that lease expires, a successor must use a new run epoch and owner;
   * an old stopped registration cannot be reopened under its stale fence.
   */
  openPaused(
    identity: WorkflowRunIdentity,
    input: JsonObject | undefined,
    hardDeadline: number,
  ): Promise<WorkflowPausedSession>;
  /**
   * A "stopped" acknowledgement includes the host-side barrier: all
   * application/driver frames emitted or enqueued before the stop are
   * delivered and processed (or the session permanently fails) before this
   * Promise resolves.  No old frame may arrive after the acknowledgement;
   * adapters that cannot prove that barrier must reject.
   */
  stop(
    identity: WorkflowRunIdentity,
    reason: WorkflowStopReason,
  ): Promise<"stopped" | "not_registered">;
}

export interface WorkflowPausedSession {
  /** Resolve application outcomes; reject infrastructure failures. Select the current deployment here. */
  run(driver: WorkflowDriver): Promise<WorkflowApplicationOutcome>;
  /** Cannot resurrect a stopped context or one whose previous deadline elapsed. */
  extendDeadline(until: number): Promise<void>;
}

type TerminalOutcome =
  | { readonly kind: "complete"; readonly output?: JsonObject }
  | { readonly kind: "failed"; readonly reason: WorkflowErrorReason };

export type WorkflowStopReason = "park" | "complete" | "run_failed" | "termination" | "lease_lost";

export interface WorkflowRunIdentity {
  readonly scope: WorkflowScope;
  readonly instanceId: string;
  readonly executionId: string;
  readonly createdAt: number;
  readonly epoch: number;
  readonly owner: string;
  /** Absolute lifetime ceiling, not the renewable run lease. */
  readonly deadlineAt: number;
}

export interface WorkflowRuntimeOptions {
  readonly sql: Sql;
  readonly clock: Clock;
  readonly randomId: () => string;
  /** Resolve at or after the instant; cancellation may resolve or reject. */
  readonly waitUntil: (epochMs: number, signal: AbortSignal) => Promise<void>;
  readonly host: WorkflowExecutionHost;
  readonly leaseMs?: number;
  /** Exact opt-in to the unpublished worker.workflow@3.0.0 contract. */
  readonly workflowInterfaceRef?: TakoformInterfaceRef;
  /** Source-only Resource admission on the same durable Sql as this runtime. */
  readonly workflowResourceDeletion?: WorkflowResourceDeletionContribution;
  /** Boot-resolved v2 authority; never supplied from an application Binding. */
  readonly v2ResourceAuthority?: V2WorkflowResourceAuthority;
}

export type WorkflowRunOutcome =
  | { readonly kind: "complete"; readonly output?: JsonObject }
  | { readonly kind: "parked" }
  | { readonly kind: "terminal"; readonly status: WorkflowInstanceStatus }
  | { readonly kind: "deferred"; readonly retryAt: number }
  | { readonly kind: "stale" };

export interface WorkflowRuntime {
  readonly instances: WorkflowInstances;
  runOne(scope: WorkflowScope, id: string): Promise<WorkflowRunOutcome>;
  /** v2 DELETE only: prove an expired physical row has no running child owner. */
  retireExpiredForResourceDelete(scope: WorkflowScope, id: string): Promise<void>;
}

const ACTIVE = "'queued', 'running', 'sleeping', 'waiting'";
const TERMINAL = "'complete', 'errored', 'terminated'";
const RETENTION_MS = WORKFLOW_MAX_TERMINAL_RETENTION_SECONDS * 1_000;
const MAX_STEPS = 1_024;
const MAX_SECONDS = 31_536_000;
const CLAIM_ID =
  "tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND created_at = ? AND run_epoch = ? AND run_owner = ?";
const RUNNABLE_BASE = `${CLAIM_ID} AND termination_requested = 0 AND status = 'running' AND run_lease_until > ? AND deadline_at > ? AND retention_until > ?`;
const STEP_ID = "execution_id = ? AND execution_created_at = ? AND name = ?";

export function createWorkflowRuntime(options: WorkflowRuntimeOptions): WorkflowRuntime {
  const leaseMs = options.leaseMs ?? 30_000;
  if (
    !Number.isSafeInteger(leaseMs) ||
    leaseMs < 2 ||
    leaseMs > 86_400_000 ||
    typeof options.waitUntil !== "function" ||
    typeof options.host?.openPaused !== "function" ||
    typeof options.host?.stop !== "function" ||
    (options.workflowInterfaceRef !== undefined &&
      !isExactWorkflowV3InterfaceRef(options.workflowInterfaceRef))
  ) {
    throw new WorkflowRuntimeError("invalid_runtime_input");
  }
  if (options.workflowResourceDeletion && options.v2ResourceAuthority) {
    throw new WorkflowRuntimeError("invalid_runtime_input");
  }
  if (options.workflowResourceDeletion) {
    if (options.workflowInterfaceRef === undefined) {
      throw new WorkflowRuntimeError("invalid_runtime_input");
    }
    requireWorkflowResourceDeletionContribution(options.workflowResourceDeletion, options.sql);
  }
  if (options.v2ResourceAuthority) {
    requireV2WorkflowResourceAuthority(options.v2ResourceAuthority, options.sql);
  }
  const liveInstance = options.v2ResourceAuthority
    ? v2WorkflowLiveSql(
        "tf_workflow_instances.tenant_id",
        "tf_workflow_instances.workflow_resource_uid",
      )
    : options.workflowResourceDeletion
      ? workflowResourceLiveSql(
          "tf_workflow_instances.tenant_id",
          "tf_workflow_instances.workflow_resource_uid",
        )
      : "1 = 1";
  const RUNNABLE = `${RUNNABLE_BASE} AND ${liveInstance}`;
  const RUN_EXISTS = `EXISTS (SELECT 1 FROM tf_workflow_instances WHERE ${RUNNABLE})`;
  const sql: Sql = {
    query: (statement, params) => backend(() => options.sql.query(statement, params)),
    run: (statement, params) => backend(() => options.sql.run(statement, params)),
    batch: (statements) =>
      backend(async () => {
        const result = await options.sql.batch(statements);
        if (result.length !== statements.length)
          throw new WorkflowRuntimeError("backend_unavailable");
        return result;
      }),
  };
  // The store owns its error mapping, including retryable private ID collisions.
  const store = createWorkflowInstances({
    sql: options.sql,
    clock: options.clock,
    randomId: options.randomId,
    ...(options.workflowInterfaceRef === undefined
      ? {}
      : { workflowInterfaceRef: options.workflowInterfaceRef }),
    ...(options.workflowResourceDeletion === undefined
      ? {}
      : { workflowResourceDeletion: options.workflowResourceDeletion }),
    ...(options.v2ResourceAuthority === undefined
      ? {}
      : { v2ResourceAuthority: options.v2ResourceAuthority }),
  });
  const now = (): number => {
    const value = options.clock().getTime();
    if (!Number.isSafeInteger(value) || value < 0)
      throw new WorkflowRuntimeError("backend_unavailable");
    return value;
  };

  async function read(scope: WorkflowScope, id: string): Promise<InstanceRow | null> {
    const rows = await sql.query(
      "SELECT * FROM tf_workflow_instances WHERE tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ?",
      [scope.tenantId, scope.workflowResourceUid, id],
    );
    if (rows.length > 1) throw new WorkflowRuntimeError("backend_unavailable");
    return rows[0] ? parseInstance(rows[0], scope, id) : null;
  }

  async function runnable(identity: WorkflowRunIdentity): Promise<boolean> {
    const timestamp = now();
    const rows = await sql.query(`SELECT 1 AS ok FROM tf_workflow_instances WHERE ${RUNNABLE}`, [
      ...claimParams(identity),
      timestamp,
      timestamp,
      timestamp,
    ]);
    return rows.length === 1;
  }

  /** Only call after acknowledgement or a proven hard-deadline expiry. */
  async function clearOwner(identity: WorkflowRunIdentity): Promise<void> {
    await sql.run(
      `UPDATE tf_workflow_instances SET run_owner = NULL, run_lease_until = NULL, revision = revision + 1 WHERE ${CLAIM_ID}`,
      claimParams(identity),
    );
  }

  async function stop(identity: WorkflowRunIdentity, reason: WorkflowStopReason): Promise<void> {
    for (;;) {
      const ack = await hostCall(() => options.host.stop(identity, reason));
      if (ack === "stopped") return;
      if (ack !== "not_registered") throw new WorkflowRuntimeError("host_unavailable");
      const timestamp = now();
      const current = await read(identity.scope, identity.instanceId);
      // An epoch can be replaced only after its lease expired or stop was
      // acknowledged. An owner may be cleared only by this same rule.
      if (
        !current ||
        !sameClaim(current, identity) ||
        current.leaseUntil === null ||
        current.leaseUntil <= timestamp ||
        identity.deadlineAt <= timestamp
      )
        return;
      const target = Math.min(current.leaseUntil, identity.deadlineAt);
      const controller = new AbortController();
      try {
        await options.waitUntil(target, controller.signal);
      } finally {
        controller.abort();
      }
      // Broken injected timers must not busy-loop or fabricate an expiry.
      if (now() < target) throw new WorkflowRuntimeError("host_unavailable");
    }
  }

  async function stopAndClear(
    identity: WorkflowRunIdentity,
    reason: WorkflowStopReason,
  ): Promise<void> {
    await stop(identity, reason);
    await clearOwner(identity);
  }

  async function retireExpiredForResourceDelete(scope: WorkflowScope, id: string): Promise<void> {
    if (!options.v2ResourceAuthority) throw new WorkflowRuntimeError("invalid_runtime_input");
    const normalizedScope = normalizeScope(scope);
    const normalizedId = inputIdentifier(id, "instance id");
    const current = await read(normalizedScope, normalizedId);
    if (!current || current.retentionUntil > now()) throw new WorkflowRuntimeError("stale_claim");
    if (current.owner !== null) await stopAndClear(identityOf(current), "termination");
    const after = await read(normalizedScope, normalizedId);
    if (
      !after ||
      !sameIncarnation(after, current) ||
      after.retentionUntil > now() ||
      after.owner !== null ||
      after.leaseUntil !== null
    )
      throw new WorkflowRuntimeError("stale_claim");
  }

  /**
   * Set the private termination bit without changing the public instance
   * status.  Ownership and the execution fence are part of this CAS so a
   * delayed request can never target a replacement incarnation.
   */
  async function requestTermination(current: InstanceRow, timestamp: number): Promise<boolean> {
    const ownerClause =
      current.owner === null
        ? " AND run_owner IS NULL AND run_lease_until IS NULL"
        : " AND run_owner = ?";
    const result = await sql.run(
      "UPDATE tf_workflow_instances SET termination_requested = 1, updated_at = ?, revision = revision + 1 WHERE " +
        "tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND created_at = ? AND run_epoch = ? " +
        "AND termination_requested = 0 AND status IN (" +
        ACTIVE +
        ") AND retention_until > ?" +
        ownerClause,
      [
        timestamp,
        ...incarnationParams(current),
        current.epoch,
        timestamp,
        ...(current.owner === null ? [] : [current.owner]),
      ],
    );
    return result.changes === 1;
  }

  /**
   * Clear a termination bit left on a row that another path already made
   * terminal (most commonly lazy lifetime expiry).  This does not alter that
   * terminal winner; it only releases an old owner after the usual stop proof.
   */
  async function clearTerminalTermination(current: InstanceRow): Promise<void> {
    const ownerClause = current.owner === null ? " AND run_owner IS NULL" : " AND run_owner = ?";
    const timestamp = now();
    await sql.run(
      "UPDATE tf_workflow_instances SET run_owner = NULL, run_lease_until = NULL, termination_requested = 0, revision = revision + 1 WHERE " +
        "tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND created_at = ? AND run_epoch = ? " +
        "AND status IN (" +
        TERMINAL +
        ") AND termination_requested = 1 AND retention_until > ?" +
        ownerClause,
      [
        ...incarnationParams(current),
        current.epoch,
        timestamp,
        ...(current.owner === null ? [] : [current.owner]),
      ],
    );
  }

  /**
   * After a termination intent is durable, no application code may run.  A
   * live owner must be stopped; an expired lease or hard deadline is already a
   * proof that this exact context cannot continue.  The final CAS then chooses
   * `terminated`, unless the absolute lifetime elapsed first.
   */
  async function recoverTermination(
    current: InstanceRow,
    expected: Pick<InstanceRow, "executionId" | "createdAt"> = current,
  ): Promise<WorkflowRunOutcome> {
    if (!sameIncarnation(current, expected)) return { kind: "stale" };
    let candidate = current;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const retentionNow = now();
      if (candidate.retentionUntil <= retentionNow) {
        // A retained-id incarnation is no longer visible to callers.  Do not
        // revive it by writing a late termination result; stop a still-live
        // owner only when the exact lease/deadline proof requires it.
        if (
          candidate.owner !== null &&
          candidate.leaseUntil !== null &&
          candidate.leaseUntil > retentionNow &&
          candidate.deadlineAt > retentionNow
        ) {
          await stop(identityOf(candidate), "termination");
        }
        return { kind: "stale" };
      }
      if (!candidate.terminationRequested) {
        if (isTerminal(candidate.status)) return { kind: "terminal", status: candidate.status };
        return { kind: "stale" };
      }
      if (isTerminal(candidate.status)) {
        if (candidate.owner !== null) {
          const timestamp = now();
          if (
            candidate.leaseUntil !== null &&
            candidate.leaseUntil > timestamp &&
            candidate.deadlineAt > timestamp
          ) {
            await stop(identityOf(candidate), "termination");
          }
        }
        await clearTerminalTermination(candidate);
        return { kind: "terminal", status: candidate.status };
      }

      const timestamp = now();
      if (
        candidate.owner !== null &&
        candidate.leaseUntil !== null &&
        candidate.leaseUntil > timestamp &&
        candidate.deadlineAt > timestamp
      ) {
        await stop(identityOf(candidate), "termination");
      }

      const afterStop = await read(candidate.scope, candidate.instanceId);
      if (!afterStop) return { kind: "stale" };
      if (!sameIncarnation(afterStop, expected) || afterStop.epoch !== candidate.epoch)
        return { kind: "stale" };
      if (!afterStop.terminationRequested || isTerminal(afterStop.status)) {
        candidate = afterStop;
        continue;
      }

      const settled = await finalizeTermination(afterStop);
      if (settled !== null) return settled;
      const latest = await read(candidate.scope, candidate.instanceId);
      if (!latest) return { kind: "stale" };
      if (!sameIncarnation(latest, expected)) return { kind: "stale" };
      candidate = latest;
    }
    throw new WorkflowRuntimeError("stale_claim");
  }

  /** Final CAS for a durable termination intent, including journal cleanup. */
  async function finalizeTermination(current: InstanceRow): Promise<WorkflowRunOutcome | null> {
    const timestamp = now();
    const expired = timestamp >= current.deadlineAt;
    const status: WorkflowInstanceStatus = expired ? "errored" : "terminated";
    const endedAt = expired ? current.deadlineAt : timestamp;
    const errorJson = expired ? '{"reason":"lifetime_exceeded"}' : null;
    const ownerClause = current.owner === null ? " AND run_owner IS NULL" : " AND run_owner = ?";
    const parentWhere =
      "tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND created_at = ? AND run_epoch = ? " +
      "AND termination_requested = 1 AND status IN (" +
      ACTIVE +
      ") AND retention_until > ?" +
      ownerClause;
    const parentParams = [
      ...incarnationParams(current),
      current.epoch,
      timestamp,
      ...(current.owner === null ? [] : [current.owner]),
    ];
    const cleanupGuard =
      "EXISTS (SELECT 1 FROM tf_workflow_instances WHERE " +
      "tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND created_at = ? " +
      "AND status = ?)";
    const results = await sql.batch(
      terminalJournalBatch(
        {
          sql:
            "UPDATE tf_workflow_instances SET status = ?, output_json = NULL, error_json = ?, " +
            "retention_until = ?, wake_at = NULL, pending_step_name = NULL, run_owner = NULL, " +
            "run_lease_until = NULL, termination_requested = 0, updated_at = ?, revision = revision + 1 WHERE " +
            parentWhere,
          params: [
            status,
            errorJson,
            addDuration(endedAt, RETENTION_MS, "terminal retention"),
            endedAt,
            ...parentParams,
          ],
        },
        cleanupGuard,
        [
          current.executionId,
          current.createdAt,
          ...instanceParams(current),
          current.executionId,
          current.createdAt,
          status,
        ],
        [
          current.executionId,
          ...instanceParams(current),
          current.executionId,
          current.createdAt,
          status,
        ],
      ),
    );
    if (results.length !== 3) throw new WorkflowRuntimeError("backend_unavailable");
    if (results[0]?.changes !== 1) return null;
    return { kind: "terminal", status };
  }

  const instances: WorkflowInstances = {
    ...store,
    async terminate(scope, id) {
      const normalizedScope = normalizeScope(scope);
      const normalizedId = inputIdentifier(id, "instance id");
      try {
        // Resolve lazy lifetime expiry before sampling the execution fence.  A
        // terminal row remains authoritative; a retained owner still needs
        // the exact host stop proof before this operation can resolve.
        const target = await read(normalizedScope, normalizedId);
        if (!target) throw new WorkflowInstanceError("unknown_instance");
        const targetIncarnation = {
          executionId: target.executionId,
          createdAt: target.createdAt,
        };
        await store.get(normalizedScope, normalizedId);
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const current = await read(normalizedScope, normalizedId);
          if (!current) throw new WorkflowInstanceError("unknown_instance");
          if (!sameIncarnation(current, targetIncarnation))
            throw new WorkflowRuntimeError("stale_claim");
          if (current.terminationRequested) {
            const recovered = await recoverTermination(current, targetIncarnation);
            if (recovered.kind === "terminal") return;
            continue;
          }
          if (isTerminal(current.status)) {
            if (current.owner !== null) {
              // Repeated terminal requests still finish a stop abandoned by
              // another controller. A terminal SQL status is not itself an
              // acknowledgement that application code stopped.
              await stopAndClear(identityOf(current), "termination");
            }
            return;
          }

          const timestamp = now();
          if (await requestTermination(current, timestamp)) {
            const marked = await read(normalizedScope, normalizedId);
            if (!marked) throw new WorkflowInstanceError("unknown_instance");
            if (!sameIncarnation(marked, targetIncarnation))
              throw new WorkflowRuntimeError("stale_claim");
            const recovered = await recoverTermination(marked, targetIncarnation);
            if (recovered.kind === "terminal") return;
          }
          // A concurrent claim/expiry/termination won the CAS.  Re-read the
          // exact public id; never call the old store.terminate after waiting,
          // because that could target a retained-id replacement.
        }
        throw new WorkflowRuntimeError("stale_claim");
      } catch (error) {
        if (error instanceof WorkflowInstanceError) throw error;
        throw new WorkflowInstanceError("backend_unavailable");
      }
    },
  };

  async function runOne(scope: WorkflowScope, id: string): Promise<WorkflowRunOutcome> {
    const normalizedScope = normalizeScope(scope);
    const normalizedId = inputIdentifier(id, "instance id");
    // Reuse the instance store's lifetime/retention authority.
    await store.get(normalizedScope, normalizedId);
    let current = await read(normalizedScope, normalizedId);
    if (!current) throw new WorkflowRuntimeError("stale_claim");
    if (current.terminationRequested) return recoverTermination(current);
    if (isTerminal(current.status)) {
      if (current.owner !== null) await stopAndClear(identityOf(current), "termination");
      return { kind: "terminal", status: current.status };
    }
    const timestamp = now();
    const retryAt = Math.max(
      current.wakeAt ?? timestamp,
      current.owner === null ? timestamp : (current.leaseUntil ?? timestamp),
    );
    if (retryAt > timestamp)
      return { kind: "deferred", retryAt: Math.min(retryAt, current.deadlineAt) };
    const owner = generatedIdentifier(options.randomId(), "run owner");
    const leaseUntil = Math.min(current.deadlineAt, addDuration(timestamp, leaseMs, "run lease"));
    if (leaseUntil <= timestamp) return { kind: "deferred", retryAt: timestamp };
    const claimed = await sql.run(
      "UPDATE tf_workflow_instances SET status = 'running', run_epoch = run_epoch + 1, run_owner = ?, run_lease_until = ?, wake_at = NULL, pending_step_name = NULL, updated_at = ?, revision = revision + 1 " +
        "WHERE tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND created_at = ? AND run_epoch = ? " +
        "AND status IN (" +
        ACTIVE +
        ") AND deadline_at > ? AND retention_until > ? " +
        "AND termination_requested = 0 " +
        "AND (run_owner IS NULL OR run_lease_until <= ?) AND (wake_at IS NULL OR wake_at <= ?)" +
        ` AND ${liveInstance}`,
      [
        owner,
        leaseUntil,
        timestamp,
        ...incarnationParams(current),
        current.epoch,
        timestamp,
        timestamp,
        timestamp,
        timestamp,
      ],
    );
    if (claimed.changes !== 1) return { kind: "stale" };
    const identity: WorkflowRunIdentity = {
      ...identityOf({ ...current, owner }),
      epoch: current.epoch + 1,
    };
    // A termination intent can win immediately after the claim.  Fence that
    // race before opening the host so no new application context is started.
    if (!(await runnable(identity))) {
      await clearOwner(identity);
      current = await read(normalizedScope, normalizedId);
      if (current?.terminationRequested)
        return recoverTermination(current, {
          executionId: identity.executionId,
          createdAt: identity.createdAt,
        });
      if (current && isTerminal(current.status)) {
        return { kind: "terminal", status: current.status };
      }
      return { kind: "stale" };
    }
    return execute(identity, current.paramsJson, leaseUntil);
  }

  async function terminalize(
    identity: WorkflowRunIdentity,
    outcome: TerminalOutcome,
    encodedOutput?: string | null,
  ): Promise<WorkflowRunOutcome> {
    const timestamp = now();
    const expired = timestamp >= identity.deadlineAt;
    const status = expired || outcome.kind === "failed" ? "errored" : "complete";
    const endedAt = expired ? identity.deadlineAt : timestamp;
    const output =
      !expired && outcome.kind === "complete" && outcome.output !== undefined
        ? (encodedOutput ?? encodeDocument(outcome.output))
        : null;
    const reason = expired
      ? "lifetime_exceeded"
      : outcome.kind === "failed"
        ? outcome.reason
        : null;
    const terminalGuard =
      CLAIM_ID +
      " AND termination_requested = 0" +
      " AND status IN (" +
      ACTIVE +
      ")" +
      (expired
        ? " AND deadline_at <= ?"
        : " AND status = 'running' AND run_lease_until > ? AND deadline_at > ?") +
      ` AND ${liveInstance}`;
    const terminalParams = [...claimParams(identity), timestamp, ...(expired ? [] : [timestamp])];
    const cleanupGuard =
      "EXISTS (SELECT 1 FROM tf_workflow_instances WHERE " +
      CLAIM_ID +
      " AND status IN (" +
      TERMINAL +
      "))";
    const results = await sql.batch(
      terminalJournalBatch(
        {
          sql:
            "UPDATE tf_workflow_instances SET status = ?, output_json = ?, error_json = ?, retention_until = ?, wake_at = NULL, pending_step_name = NULL, updated_at = ?, revision = revision + 1 WHERE " +
            terminalGuard,
          params: [
            status,
            output,
            reason === null ? null : encodeDocument({ reason }),
            addDuration(endedAt, RETENTION_MS, "terminal retention"),
            endedAt,
            ...terminalParams,
          ],
        },
        cleanupGuard,
        [identity.executionId, identity.createdAt, ...claimParams(identity)],
        [identity.executionId, ...claimParams(identity)],
      ),
    );
    if (results[0]?.changes !== 1) return { kind: "stale" };
    if (status === "errored") return { kind: "terminal", status: "errored" };
    return output === null
      ? { kind: "complete" }
      : { kind: "complete", output: parseDocument(output) };
  }

  async function execute(
    identity: WorkflowRunIdentity,
    paramsJson: string | null,
    initialLease: number,
  ): Promise<WorkflowRunOutcome> {
    const heartbeatAbort = new AbortController();
    const interrupted = deferred<WorkflowRunOutcome>();
    let finishing = false;
    let fatal: unknown;
    let stepActive = false;
    let finishPromise: Promise<WorkflowRunOutcome> | undefined;
    let mutationTail: Promise<void> = Promise.resolve();
    const exhaustedStepErrors = new WeakSet<WorkflowStepError>();
    let heartbeat: Promise<void> = Promise.resolve();

    async function withMutation<T>(work: () => Promise<T>): Promise<T> {
      const previous = mutationTail;
      let release!: () => void;
      mutationTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      if (finishing) {
        release();
        throw new WorkflowRuntimeError("stale_claim");
      }
      try {
        return await work();
      } finally {
        release();
      }
    }

    async function drainMutations(): Promise<void> {
      await mutationTail;
    }

    async function finish(outcome: TerminalOutcome): Promise<WorkflowRunOutcome> {
      if (finishPromise) return finishPromise;
      finishing = true;
      heartbeatAbort.abort();
      finishPromise = (async () => {
        // Snapshot a successful output before a delayed host stop can mutate
        // the application object.  Publication itself still waits for stop
        // acknowledgement below.
        const encodedOutput =
          outcome.kind === "complete" && outcome.output !== undefined
            ? encodeDocument(outcome.output)
            : null;
        await stop(identity, outcome.kind === "complete" ? "complete" : "run_failed");
        await drainMutations();
        const settled = await terminalize(identity, outcome, encodedOutput);
        await clearOwner(identity);
        return settled;
      })();
      // A transition failure is a coordinator/host failure, not a signal to
      // the application Promise.  Surface it through the private interrupted
      // channel while keeping post-latch app errors suppressed below.
      void finishPromise.catch(failInfrastructure);
      return finishPromise;
    }

    function mismatch(): Promise<never> {
      if (!finishPromise) {
        const terminal = finish({
          kind: "failed",
          reason: "step_definition_mismatch",
        });
        void terminal.then(interrupted.resolve, failInfrastructure);
      }
      return never();
    }

    function failInfrastructure(error: unknown): void {
      fatal ??= error;
      finishing = true;
      heartbeatAbort.abort();
      interrupted.reject(error);
    }

    async function boundedFailure(
      reason: "lifetime_exceeded" | "step_limit_exceeded",
    ): Promise<never> {
      const terminal = finish({ kind: "failed", reason });
      void terminal.then(interrupted.resolve, failInfrastructure);
      return never();
    }

    async function park(
      name: string,
      status: "sleeping" | "waiting",
      wakeAt: number,
    ): Promise<never> {
      finishing = true;
      heartbeatAbort.abort();
      // The journal holds the private park intent. Publish sleeping/waiting
      // only after this execution context has actually stopped.
      try {
        await stop(identity, "park");
        await drainMutations();
        // A definition mismatch may have latched while the park stop was
        // pending.  Its terminal transition owns publication and this park
        // continuation must not resurrect a sleeping/waiting state.
        if (finishPromise) return never();
        const timestamp = now();
        const updated = await sql.run(
          "UPDATE tf_workflow_instances SET status = ?, pending_step_name = ?, " +
            // Close event-before-park even when sendEvent saw status=running.
            "wake_at = CASE WHEN ? = 'waiting' AND EXISTS (" +
            "SELECT 1 FROM tf_workflow_events AS event JOIN tf_workflow_steps AS step " +
            "ON event.execution_id = step.execution_id AND event.type = step.wait_type " +
            "WHERE step.execution_id = tf_workflow_instances.execution_id AND step.execution_created_at = tf_workflow_instances.created_at " +
            "AND step.name = ? AND event.created_at <= step.timeout_at) THEN ? ELSE ? END, " +
            "run_owner = NULL, run_lease_until = NULL, updated_at = ?, revision = revision + 1 WHERE " +
            RUNNABLE,
          [
            status,
            name,
            status,
            name,
            timestamp,
            wakeAt,
            timestamp,
            ...claimParams(identity),
            timestamp,
            timestamp,
            timestamp,
          ],
        );
        // Another terminal transition may have won while stop was pending.
        // Its same-claim owner can now be released; a replacement is untouched.
        if (updated.changes !== 1) await clearOwner(identity);
        interrupted.resolve(updated.changes === 1 ? { kind: "parked" } : { kind: "stale" });
      } catch (error) {
        // A park transition owns its own Promise and must report stop/SQL
        // failures through the private coordinator channel.  serialize's
        // finishing suppression intentionally does not handle this path.
        failInfrastructure(error);
      }
      return never();
    }

    async function serialize<T>(work: () => Promise<T>): Promise<T> {
      if (finishing) return never();
      if (stepActive) return mismatch();
      stepActive = true;
      try {
        if (!(await runnable(identity))) throw new WorkflowRuntimeError("stale_claim");
        if (finishing) return never();
        const result = await work();
        if (finishing) return never();
        return result;
      } catch (error) {
        if (finishing) return never();
        if (isWorkflowCallInputError(error)) throw error.error;
        if (isWorkflowStepError(error)) {
          // Capture the classification before JavaScript receives the object.
          if (error.code === "step_failed") exhaustedStepErrors.add(error);
          throw error;
        }
        if (finishing) return never();
        failInfrastructure(error);
        // Infrastructure faults cannot be caught by app code as a park/error
        // sentinel. The host is stopped by execute's rejection path.
        return never();
      } finally {
        stepActive = false;
      }
    }

    async function step(name: string, kind: StepKind, config: JsonObject): Promise<StepRow> {
      const existing = await readStep(identity, name);
      if (existing) {
        if (
          existing.state !== "complete" &&
          existing.state !== "errored" &&
          existing.kind !== kind
        ) {
          return mismatch();
        }
        return existing;
      }
      const created = await withMutation(async (): Promise<StepRow | null> => {
        const timestamp = now();
        const inserted = await sql.run(
          "INSERT INTO tf_workflow_steps (tenant_id, workflow_resource_uid, instance_id, execution_id, execution_created_at, name, kind, state, config_json, created_at, updated_at, revision) " +
            "SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, 1 WHERE " +
            RUN_EXISTS +
            " AND (SELECT COUNT(*) FROM tf_workflow_steps WHERE execution_id = ? AND execution_created_at = ?) < ?",
          [
            ...incarnationParams(identity),
            name,
            kind,
            encodeDocument(config),
            timestamp,
            timestamp,
            ...claimParams(identity),
            timestamp,
            timestamp,
            timestamp,
            identity.executionId,
            identity.createdAt,
            MAX_STEPS,
          ],
        );
        if (inserted.changes !== 1) {
          if (!(await runnable(identity))) throw new WorkflowRuntimeError("stale_claim");
          return null;
        }
        const insertedStep = await readStep(identity, name);
        if (!insertedStep) throw new WorkflowRuntimeError("backend_unavailable");
        return insertedStep;
      });
      if (created === null) return boundedFailure("step_limit_exceeded");
      return created;
    }

    async function changeStep(
      name: string,
      prior: StepRow,
      assignment: string,
      values: readonly SqlParam[],
    ): Promise<StepRow> {
      return withMutation(async () => {
        const timestamp = now();
        const result = await sql.run(
          "UPDATE tf_workflow_steps SET " +
            assignment +
            ", updated_at = ?, revision = revision + 1 WHERE " +
            STEP_ID +
            " AND revision = ? AND " +
            RUN_EXISTS,
          [
            ...values,
            timestamp,
            identity.executionId,
            identity.createdAt,
            name,
            prior.revision,
            ...claimParams(identity),
            timestamp,
            timestamp,
            timestamp,
          ],
        );
        if (result.changes !== 1) throw new WorkflowRuntimeError("stale_claim");
        const updated = await readStep(identity, name);
        if (!updated) throw new WorkflowRuntimeError("stale_claim");
        return updated;
      });
    }

    async function completeStep(
      name: string,
      prior: StepRow,
      resultJson: string | null,
    ): Promise<JsonObject | undefined> {
      // The callback result is encoded before entering this helper. Keeping
      // SQL settlement outside that validation path prevents a failed commit
      // from being mistaken for an application retryable failure.
      const saved = await changeStep(
        name,
        prior,
        "state = 'complete', result_json = ?, error_json = NULL, wake_at = NULL, timeout_at = NULL",
        [resultJson],
      );
      return memo(saved);
    }

    const driver: WorkflowDriver = {
      async stopBarrier() {
        // A physical stop may originate outside finish()/park().  Closing the
        // mutation gate alone would leave the outer application waiting on
        // interrupted forever; report a typed Host failure on that path.
        if (!finishing) failInfrastructure(new WorkflowRuntimeError("host_unavailable"));
        // finish()/park() already own their outcome.  In every case the Host
        // must not acknowledge stop while an accepted mutation is unresolved.
        await drainMutations();
      },
      do(prepareName, preparePending) {
        return serialize(async () => {
          const rawName = await prepareName();
          if (finishing) return never();
          const key = inputIdentifier(rawName, "step name");
          let current = await readStep(identity, key);
          if (finishing) return never();
          if (current && (current.state === "complete" || current.state === "errored"))
            return memo(current);
          if (current && current.kind !== "do") return mismatch();
          const pending = await preparePending();
          if (finishing) return never();
          const requestedDelays = retryDelays(pending.retryDelaysSeconds);
          if (typeof pending.effect !== "function")
            throw new WorkflowRuntimeError("invalid_runtime_input");
          current = await step(key, "do", { retryDelaysSeconds: requestedDelays });
          const savedConfig = parseDocument(current.configJson);
          const delays = retryDelays(savedConfig.retryDelaysSeconds);
          if (current.state === "retry_wait") {
            const wake = integer(current.wakeAt);
            if (wake > now()) return park(key, "sleeping", Math.min(wake, identity.deadlineAt));
            current = await changeStep(key, current, "state = 'pending', wake_at = NULL", []);
          }
          // Both future attempts and already-durable wake times belong to the
          // first journaled plan, even when replay runs a newer deployment.
          const attempts =
            current.retryProgressJson === null
              ? 0
              : integer(parseDocument(current.retryProgressJson).attempt);
          if (finishing) return never();
          let resultJson: string | null;
          try {
            const value = await pending.effect();
            if (finishing) return never();
            resultJson = value === undefined ? null : encodeDocument(value);
          } catch (error) {
            if (isWorkflowRuntimeError(error)) throw error;
            const delay = delays[attempts];
            if (delay === undefined) {
              await changeStep(key, current, "state = 'errored', error_json = ?", [
                '{"reason":"step_failed"}',
              ]);
              throw new WorkflowStepError("step_failed");
            }
            const wake = addDuration(now(), delay * 1_000, "retry wake");
            await changeStep(
              key,
              current,
              "state = 'retry_wait', retry_progress_json = ?, wake_at = ?",
              [encodeDocument({ attempt: attempts + 1 }), wake],
            );
            return park(key, "sleeping", Math.min(wake, identity.deadlineAt));
          }
          return completeStep(key, current, resultJson);
        });
      },
      sleep(prepareName, preparePending) {
        return serialize(async () => {
          const rawName = await prepareName();
          if (finishing) return never();
          const key = inputIdentifier(rawName, "step name");
          const previous = await readStep(identity, key);
          if (finishing) return never();
          if (previous && (previous.state === "complete" || previous.state === "errored")) {
            memo(previous);
            return;
          }
          if (previous && previous.kind !== "sleep") return mismatch();
          const duration = secondsValue(await preparePending(), 0);
          if (finishing) return never();
          let current = await step(key, "sleep", { seconds: duration });
          if (finishing) return never();
          const savedDuration = secondsValue(parseDocument(current.configJson).seconds, 0);
          const wake =
            current.wakeAt ?? addDuration(current.createdAt, savedDuration * 1_000, "sleep wake");
          if (wake > identity.deadlineAt) return boundedFailure("lifetime_exceeded");
          if (wake <= now()) {
            await completeStep(key, current, null);
            return;
          }
          if (current.state === "pending") {
            current = await changeStep(key, current, "state = 'waiting', wake_at = ?", [wake]);
          }
          return park(key, "sleeping", integer(current.wakeAt));
        });
      },
      waitForEvent(prepareName, preparePending) {
        return serialize(async () => {
          const rawName = await prepareName();
          if (finishing) return never();
          const key = inputIdentifier(rawName, "step name");
          const previous = await readStep(identity, key);
          if (finishing) return never();
          if (previous && (previous.state === "complete" || previous.state === "errored"))
            return memo(previous);
          if (previous && previous.kind !== "wait") return mismatch();
          const pending = await preparePending();
          if (finishing) return never();
          const normalizedType = inputIdentifier(pending.type, "event type");
          const timeout = secondsValue(pending.timeoutSeconds, 1);
          let current = await step(key, "wait", { type: normalizedType, timeoutSeconds: timeout });
          if (finishing) return never();
          const config = parseDocument(current.configJson);
          const savedType = inputIdentifier(config.type, "event type");
          const timeoutAt =
            current.timeoutAt ??
            addDuration(
              current.createdAt,
              secondsValue(config.timeoutSeconds, 1) * 1_000,
              "wait timeout",
            );
          if (current.state === "pending") {
            current = await changeStep(
              key,
              current,
              "state = 'waiting', wait_type = ?, timeout_at = ?, wake_at = ?",
              [savedType, timeoutAt, timeoutAt],
            );
          }
          const events = await sql.query(
            "SELECT event_id FROM tf_workflow_events WHERE tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND type = ? AND created_at <= ? ORDER BY event_id LIMIT 1",
            [...instanceParams(identity), identity.executionId, savedType, timeoutAt],
          );
          if (events[0]) {
            const eventId = integer(rowValue(events[0], "event_id"));
            const timestamp = now();
            const eventWhere =
              "event_id = ? AND tenant_id = ? AND workflow_resource_uid = ? AND instance_id = ? AND execution_id = ? AND type = ? AND created_at <= ?";
            const eventParams = [
              eventId,
              ...instanceParams(identity),
              identity.executionId,
              savedType,
              timeoutAt,
            ];
            const results = await withMutation(() =>
              sql.batch([
                {
                  sql:
                    "UPDATE tf_workflow_steps SET state = 'complete', result_json = (SELECT payload_json FROM tf_workflow_events WHERE " +
                    eventWhere +
                    "), error_json = NULL, wake_at = NULL, updated_at = ?, revision = revision + 1 WHERE " +
                    STEP_ID +
                    " AND revision = ? AND state = 'waiting' AND EXISTS (SELECT 1 FROM tf_workflow_events WHERE " +
                    eventWhere +
                    ") AND " +
                    RUN_EXISTS,
                  params: [
                    ...eventParams,
                    timestamp,
                    identity.executionId,
                    identity.createdAt,
                    key,
                    current.revision,
                    ...eventParams,
                    ...claimParams(identity),
                    timestamp,
                    timestamp,
                    timestamp,
                  ],
                },
                {
                  sql:
                    "DELETE FROM tf_workflow_events WHERE " +
                    eventWhere +
                    " AND EXISTS (SELECT 1 FROM tf_workflow_steps WHERE " +
                    STEP_ID +
                    " AND revision = ? AND state = 'complete') AND " +
                    RUN_EXISTS,
                  params: [
                    ...eventParams,
                    identity.executionId,
                    identity.createdAt,
                    key,
                    current.revision + 1,
                    ...claimParams(identity),
                    timestamp,
                    timestamp,
                    timestamp,
                  ],
                },
              ]),
            );
            if (results[0]?.changes !== 1 || results[1]?.changes !== 1)
              throw new WorkflowRuntimeError("stale_claim");
            const saved = await readStep(identity, key);
            if (!saved) throw new WorkflowRuntimeError("stale_claim");
            return memo(saved);
          }
          if (timeoutAt <= now()) {
            await changeStep(key, current, "state = 'errored', error_json = ?", [
              '{"reason":"wait_timeout"}',
            ]);
            throw new WorkflowStepError("wait_timeout");
          }
          return park(key, "waiting", Math.min(timeoutAt, identity.deadlineAt));
        });
      },
      definitionMismatch() {
        return mismatch();
      },
    };

    async function hasUnsettledStep(): Promise<boolean> {
      // An unfinished journal from a prior context is still an unsettled
      // definition; replay cannot silently settle around it.
      const rows = await sql.query(
        "SELECT 1 AS unsettled FROM tf_workflow_steps WHERE execution_id = ? AND execution_created_at = ? AND state NOT IN ('complete', 'errored') LIMIT 1",
        [identity.executionId, identity.createdAt],
      );
      return rows.length !== 0;
    }

    try {
      // Re-check immediately before opening the host.  A termination intent
      // may have raced the claim/pre-open read; clearing only this exact claim
      // leaves the durable intent for the recovery path and does not start
      // application code under a cancelled execution.
      if (!(await runnable(identity))) {
        await clearOwner(identity);
        const current = await read(identity.scope, identity.instanceId);
        if (current?.terminationRequested)
          return recoverTermination(current, {
            executionId: identity.executionId,
            createdAt: identity.createdAt,
          });
        if (current && isTerminal(current.status)) {
          return { kind: "terminal", status: current.status };
        }
        return { kind: "stale" };
      }
      const session = await hostCall(() =>
        options.host.openPaused(
          identity,
          paramsJson === null ? undefined : parseDocument(paramsJson),
          initialLease,
        ),
      );
      if (typeof session?.run !== "function" || typeof session.extendDeadline !== "function") {
        throw new WorkflowRuntimeError("host_unavailable");
      }
      if (!(await runnable(identity))) {
        await stopAndClear(identity, "lease_lost");
        return { kind: "stale" };
      }
      heartbeat = (async () => {
        try {
          while (!heartbeatAbort.signal.aborted) {
            const target = Math.min(
              identity.deadlineAt,
              addDuration(now(), Math.max(1, Math.floor(leaseMs / 2)), "heartbeat"),
            );
            await options.waitUntil(target, heartbeatAbort.signal);
            if (heartbeatAbort.signal.aborted) return;
            if (now() < target) throw new WorkflowRuntimeError("host_unavailable");
            if (now() >= identity.deadlineAt) {
              interrupted.resolve(await finish({ kind: "failed", reason: "lifetime_exceeded" }));
              return;
            }
            const timestamp = now();
            const next = Math.min(
              identity.deadlineAt,
              addDuration(timestamp, leaseMs, "renewed lease"),
            );
            const result = await sql.run(
              "UPDATE tf_workflow_instances SET run_lease_until = ?, revision = revision + 1 WHERE " +
                RUNNABLE,
              [next, ...claimParams(identity), timestamp, timestamp, timestamp],
            );
            if (heartbeatAbort.signal.aborted) return;
            if (result.changes !== 1) throw new WorkflowRuntimeError("stale_claim");
            // SQL first; failed extension means no more settlement by this run.
            await hostCall(() => session.extendDeadline(next));
          }
        } catch (error) {
          if (!heartbeatAbort.signal.aborted) failInfrastructure(error);
        }
      })();
      const application = Promise.resolve()
        .then(() => session.run(driver))
        .then(
          async (outcome) => {
            if (finishing) return interrupted.promise;
            // A host run cannot settle while any step call is still in flight
            // or while a prior crash left an unfinished journal entry.  Latch
            // the private mismatch terminal before inspecting the outcome so
            // even a fabricated run_threw cannot outrank it.
            if (stepActive || (await hasUnsettledStep())) return mismatch();
            if (finishing) return interrupted.promise;
            if (
              !outcome ||
              (outcome.kind !== "complete" && outcome.kind !== "failed") ||
              (outcome.kind === "failed" &&
                outcome.reason !== "run_threw" &&
                !(
                  outcome.reason === "step_failed" &&
                  exhaustedStepErrors.has(outcome.error) &&
                  outcome.error.code === "step_failed"
                ))
            ) {
              throw new WorkflowRuntimeError("host_unavailable");
            }
            return finish(outcome);
          },
          (error: unknown) => {
            // A successful stop may reject the host's outstanding run promise.
            // Parking/terminalization owns that outcome, not the transport race.
            if (finishing) return interrupted.promise;
            throw error;
          },
        );
      return await Promise.race([application, interrupted.promise]);
    } catch (error) {
      finishing = true;
      heartbeatAbort.abort();
      // Even failed opens may have registered a paused context. Never clear
      // their owner or let a new epoch start without stop/deadline proof.
      await stopAndClear(identity, "lease_lost");
      throw fatal ?? error;
    } finally {
      heartbeatAbort.abort();
      await heartbeat;
    }
  }

  async function readStep(identity: WorkflowRunIdentity, name: string): Promise<StepRow | null> {
    const rows = await sql.query(`SELECT * FROM tf_workflow_steps WHERE ${STEP_ID}`, [
      identity.executionId,
      identity.createdAt,
      name,
    ]);
    if (rows.length > 1) throw new WorkflowRuntimeError("backend_unavailable");
    return rows[0] ? parseStep(rows[0]) : null;
  }

  return { instances, runOne, retireExpiredForResourceDelete };
}

interface InstanceRow {
  readonly scope: WorkflowScope;
  readonly instanceId: string;
  readonly executionId: string;
  readonly createdAt: number;
  readonly epoch: number;
  readonly owner: string | null;
  readonly leaseUntil: number | null;
  readonly deadlineAt: number;
  readonly retentionUntil: number;
  readonly wakeAt: number | null;
  readonly status: WorkflowInstanceStatus;
  readonly paramsJson: string | null;
  readonly terminationRequested: boolean;
}
type StepKind = "do" | "sleep" | "wait";
interface StepRow {
  readonly kind: StepKind;
  readonly state: "pending" | "retry_wait" | "waiting" | "complete" | "errored";
  readonly revision: number;
  readonly createdAt: number;
  readonly configJson: string;
  readonly retryProgressJson: string | null;
  readonly resultJson: string | null;
  readonly errorJson: string | null;
  readonly wakeAt: number | null;
  readonly timeoutAt: number | null;
}

function terminalJournalBatch(
  parent: SqlStatement,
  cleanupGuard: string,
  stepParams: readonly SqlParam[],
  eventParams: readonly SqlParam[],
): readonly SqlStatement[] {
  return [
    parent,
    {
      sql:
        "DELETE FROM tf_workflow_steps WHERE execution_id = ? AND execution_created_at = ? AND " +
        cleanupGuard,
      params: stepParams,
    },
    {
      sql: `DELETE FROM tf_workflow_events WHERE execution_id = ? AND ${cleanupGuard}`,
      params: eventParams,
    },
  ];
}

function instanceParams(
  identity: Pick<WorkflowRunIdentity, "scope" | "instanceId">,
): readonly SqlParam[] {
  return [identity.scope.tenantId, identity.scope.workflowResourceUid, identity.instanceId];
}
function incarnationParams(
  identity: Pick<WorkflowRunIdentity, "scope" | "instanceId" | "executionId" | "createdAt">,
): readonly SqlParam[] {
  return [...instanceParams(identity), identity.executionId, identity.createdAt];
}
function claimParams(identity: WorkflowRunIdentity): readonly SqlParam[] {
  return [...incarnationParams(identity), identity.epoch, identity.owner];
}
function identityOf(row: InstanceRow): WorkflowRunIdentity {
  if (row.owner === null) throw new WorkflowRuntimeError("backend_unavailable");
  return {
    scope: row.scope,
    instanceId: row.instanceId,
    executionId: row.executionId,
    createdAt: row.createdAt,
    epoch: row.epoch,
    owner: row.owner,
    deadlineAt: row.deadlineAt,
  };
}
function sameClaim(row: InstanceRow, identity: WorkflowRunIdentity): boolean {
  return (
    row.executionId === identity.executionId &&
    row.createdAt === identity.createdAt &&
    row.epoch === identity.epoch &&
    row.owner === identity.owner
  );
}
function sameIncarnation(
  row: Pick<InstanceRow, "executionId" | "createdAt">,
  expected: Pick<InstanceRow, "executionId" | "createdAt">,
): boolean {
  return row.executionId === expected.executionId && row.createdAt === expected.createdAt;
}
function isTerminal(status: WorkflowInstanceStatus): boolean {
  return status === "complete" || status === "errored" || status === "terminated";
}
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new WorkflowRuntimeError("backend_unavailable");
  }
  return value;
}
function numberOrNull(row: Row, key: string): number | null {
  const value = rowValue(row, key);
  return value === null ? null : integer(value);
}
function parseInstance(row: Row, scope: WorkflowScope, instanceId: string): InstanceRow {
  const status = rowValue(row, "status");
  const executionId = rowValue(row, "execution_id");
  if (
    typeof status !== "string" ||
    !["queued", "running", "sleeping", "waiting", "complete", "errored", "terminated"].includes(
      status,
    ) ||
    typeof executionId !== "string"
  )
    throw new WorkflowRuntimeError("backend_unavailable");
  const owner = nullableString(row, "run_owner");
  const leaseUntil = numberOrNull(row, "run_lease_until");
  if ((owner === null) !== (leaseUntil === null))
    throw new WorkflowRuntimeError("backend_unavailable");
  const terminationRequested = rowValue(row, "termination_requested");
  if (terminationRequested !== 0 && terminationRequested !== 1)
    throw new WorkflowRuntimeError("backend_unavailable");
  return {
    scope,
    instanceId,
    executionId,
    status: status as WorkflowInstanceStatus,
    createdAt: integer(rowValue(row, "created_at")),
    epoch: integer(rowValue(row, "run_epoch")),
    owner,
    leaseUntil,
    deadlineAt: integer(rowValue(row, "deadline_at")),
    retentionUntil: integer(rowValue(row, "retention_until")),
    wakeAt: numberOrNull(row, "wake_at"),
    paramsJson: nullableString(row, "params_json"),
    terminationRequested: terminationRequested === 1,
  };
}
function parseStep(row: Row): StepRow {
  const kind = rowValue(row, "kind");
  const state = rowValue(row, "state");
  const configJson = nullableString(row, "config_json");
  if (
    typeof kind !== "string" ||
    !["do", "sleep", "wait"].includes(kind) ||
    typeof state !== "string" ||
    !["pending", "retry_wait", "waiting", "complete", "errored"].includes(state) ||
    configJson === null
  )
    throw new WorkflowRuntimeError("backend_unavailable");
  return {
    kind: kind as StepKind,
    state: state as StepRow["state"],
    configJson,
    revision: integer(rowValue(row, "revision")),
    createdAt: integer(rowValue(row, "created_at")),
    retryProgressJson: nullableString(row, "retry_progress_json"),
    resultJson: nullableString(row, "result_json"),
    errorJson: nullableString(row, "error_json"),
    wakeAt: numberOrNull(row, "wake_at"),
    timeoutAt: numberOrNull(row, "timeout_at"),
  };
}
function memo(step: StepRow): JsonObject | undefined {
  if (step.state === "errored") {
    const error = step.errorJson === null ? null : parseDocument(step.errorJson);
    if (error?.reason !== "step_failed" && error?.reason !== "wait_timeout") {
      throw new WorkflowRuntimeError("backend_unavailable");
    }
    throw new WorkflowStepError(error.reason);
  }
  return step.resultJson === null ? undefined : parseDocument(step.resultJson);
}
function secondsValue(value: unknown, minimum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > MAX_SECONDS
  ) {
    throw new WorkflowStepError("invalid_duration");
  }
  return value;
}
function retryDelays(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > 99)
    throw new WorkflowRuntimeError("invalid_runtime_input");
  return value.map((delay) => {
    if (!Number.isSafeInteger(delay) || delay < 0 || delay > 43_200)
      throw new WorkflowRuntimeError("invalid_runtime_input");
    return delay;
  });
}
async function backend<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new WorkflowRuntimeError("backend_unavailable");
  }
}
async function hostCall<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new WorkflowRuntimeError("host_unavailable");
  }
}
function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A fatal driver call can arrive before the outer race attaches.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}
function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}
