import { createHash, createHmac } from "node:crypto";
import type { Sql } from "./ports.ts";
import {
  createV2QueueSettlementAuthority,
  createV2QueueSettlementEndpoint,
} from "./providers/selfhost-v2-queue-transport.ts";
import type { QueueCustody } from "./queue-custody.ts";
import { v2QueueId } from "./queue-v2-identity.ts";
import {
  cancelQueueReservationBeforeSend,
  refuseQueueReservationsBeforeFirstDelivery,
} from "./selfhost-v2-queue-cancel.ts";
import type { V2QueueConsumerCapability } from "./takoform-v2/worker-queue-admission.ts";
import {
  authorizeV2QueueBatchSend,
  confirmV2QueueBatchRetirement,
  createV2QueueDelivery,
  listV2AuthorizedQueueExecutions,
  listV2AuthorizedQueueExecutionsForWorker,
  type V2QueueBatchExecutionIdentity,
  verifyV2QueueSettlementScope,
} from "./takoform-v2/worker-queue-delivery.ts";
import type { WorkerdWorkerRuntimeOwner } from "./workerd-worker-runtime-owner.ts";

export interface SelfhostV2QueueCompositionOptions {
  readonly sql: Sql;
  readonly custody: QueueCustody;
  readonly capability: V2QueueConsumerCapability;
  /** Must be stable across Host restarts; supplied from operator-private custody. */
  readonly settlementKey: Uint8Array;
  readonly ownerForWorkerUid: (uid: string) => Promise<WorkerdWorkerRuntimeOwner>;
  /** Operator-owned stable port; a recovered native graph retains this address. */
  readonly privatePort: number;
  /** Internal deterministic-test cadence; production defaults to 30s. */
  readonly renewalIntervalMillis?: number;
  /**
   * Called when a never-sent reservation could not be refunded after bounded
   * retries, so it will wait out its 120 second expiry. Cause only; no payload.
   */
  readonly onCancelFailure?: (cause: unknown) => void;
  /**
   * Called when selecting a batch threw. A reservation it wrote holds the
   * Consumer until its 120 second expiry, so the cause must reach the log
   * rather than vanish into an `unknown` pass. Cause only; no payload.
   */
  readonly onClaimFailure?: (cause: unknown) => void;
  /** Internal deterministic-test clock for retirement retries; defaults to a monotonic clock. */
  readonly now?: () => number;
}

interface UnretiredReceipt {
  readonly execution: V2QueueBatchExecutionIdentity;
  readonly receiptDigest: string;
  readonly outcome: "ack" | "retry";
  readonly claims: readonly {
    readonly messageId: string;
    readonly queueId: string;
    readonly leaseToken: string;
  }[];
  /** Failed retirement attempts so far, and when the next one may run. */
  attempts: number;
  nextAttemptAt: number;
}

const RECEIPT_DIGEST = /^[a-f0-9]{64}$/u;
// A lock that outlasted the busy timeout blocks the Host for that long on each
// attempt, so later attempts back off: 1 s, 2 s, 4 s ... at most one minute.
const RETIREMENT_RETRY_FIRST_MS = 1_000;
const RETIREMENT_RETRY_MAX_MS = 60_000;

function sameExecution(
  left: V2QueueBatchExecutionIdentity,
  right: V2QueueBatchExecutionIdentity,
): boolean {
  return (
    left.batchId === right.batchId &&
    left.reservationToken === right.reservationToken &&
    left.queueUid === right.queueUid &&
    left.consumerUid === right.consumerUid &&
    left.generation === right.generation &&
    left.workerUid === right.workerUid &&
    left.servingSourceOperationId === right.servingSourceOperationId &&
    left.workerVersionUid === right.workerVersionUid &&
    left.workerVersionGeneration === right.workerVersionGeneration &&
    left.incarnationOperationId === right.incarnationOperationId
  );
}

/**
 * Private Queue vertical: accepted Core claim/0082 receipt, native one-shot
 * handler, SQL 0083 execution lifetime, and authenticated durable settlement.
 * It does not register public Queue Forms or expose a management endpoint.
 */
export function createSelfhostV2QueueComposition(options: SelfhostV2QueueCompositionOptions) {
  if (
    !options.sql ||
    !options.custody ||
    typeof options.capability?.observeCurrentServing !== "function" ||
    typeof options.ownerForWorkerUid !== "function" ||
    !(options.settlementKey instanceof Uint8Array) ||
    options.settlementKey.byteLength < 32 ||
    !Number.isInteger(options.privatePort) ||
    options.privatePort < 1 ||
    options.privatePort > 65_535 ||
    (options.renewalIntervalMillis !== undefined &&
      (!Number.isSafeInteger(options.renewalIntervalMillis) ||
        options.renewalIntervalMillis < 10 ||
        options.renewalIntervalMillis > 30_000)) ||
    (options.now !== undefined && typeof options.now !== "function")
  )
    throw new TypeError("v2 Queue requires SQL, custody, native owner and private authority");
  const key = new Uint8Array(options.settlementKey);
  const delivery = createV2QueueDelivery({
    sql: options.sql,
    custody: options.custody,
    capability: options.capability,
  });
  const auth = createV2QueueSettlementAuthority({
    key,
    scope: {
      native: {
        async observeQueueTarget(input) {
          try {
            const owner = await options.ownerForWorkerUid(input.workerUid);
            return await owner.observeQueueTarget(input);
          } catch {
            return { kind: "unknown" };
          }
        },
      },
      core: {
        verifyV2QueueSettlementScope: async (input) =>
          await verifyV2QueueSettlementScope(options.sql, input),
      },
    },
  });
  const endpoint = createV2QueueSettlementEndpoint({
    custody: options.custody,
    auth,
    queueIdForUid: v2QueueId,
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.privatePort,
    fetch: endpoint,
  });
  if (server.port !== options.privatePort) {
    void server.stop(true);
    throw new Error("v2 Queue private port binding differs from configured port");
  }
  const address = `127.0.0.1:${options.privatePort}`;
  const settlementBinding = Object.freeze({
    address,
    bindingToken: auth.bindingToken,
    queueIdForUid: v2QueueId,
  });
  const defaultToken = (batchId: string, messageId: string, outcome: "ack" | "retry") =>
    createHmac("sha256", key)
      .update("default-settlement/v2\0")
      .update(JSON.stringify([batchId, messageId, outcome]))
      .digest("base64url");

  /**
   * Handler receipts whose SQL 0083 retirement failed after the handler
   * finished (for example a lock that outlasted the busy timeout), keyed by
   * batch. The child that ran the batch is still alive, so physical absence
   * never retires it, and its Consumer would stay occupied until a restart
   * replaced that child. The receipt is exact and deterministic, so later
   * passes repeat the same CAS, with backoff. Memory only: after a restart the
   * child is gone and absence applies. A row that left `send_authorized` some
   * other way is never listed again, so its receipt is simply dropped at the
   * next restart. No message bodies.
   */
  const unretiredReceipts = new Map<string, UnretiredReceipt>();
  // Monotonic, so a wall-clock step back cannot postpone a retry.
  const now = options.now ?? (() => performance.now());

  function deferRetirement(receipt: UnretiredReceipt): void {
    receipt.attempts += 1;
    receipt.nextAttemptAt =
      now() +
      Math.min(RETIREMENT_RETRY_MAX_MS, RETIREMENT_RETRY_FIRST_MS * 2 ** (receipt.attempts - 1));
  }

  async function retireByReceipt(receipt: UnretiredReceipt): Promise<boolean> {
    const retired = await confirmV2QueueBatchRetirement(options.sql, {
      execution: receipt.execution,
      kind: "handler_and_wait_until",
      receiptDigest: receipt.receiptDigest,
    }).catch(() => "unknown" as const);
    return retired === "retired" || retired === "already_retired";
  }

  // ModuleWorker's default is per pending message. Earlier tenant ACK/retry
  // is terminal; an unknown SQL result is not treated as success.
  async function settleDefaults(receipt: UnretiredReceipt): Promise<boolean> {
    const { execution, outcome } = receipt;
    for (const claim of receipt.claims) {
      const settled = await options.custody
        .settleRegisteredBatchMessage({
          batchId: execution.batchId,
          messageId: claim.messageId,
          expected: {
            queueId: claim.queueId,
            consumerId: execution.consumerUid,
            generation: execution.generation,
            leaseToken: claim.leaseToken,
          },
          decision: { outcome },
          settlementToken: defaultToken(execution.batchId, claim.messageId, outcome),
        })
        .catch(() => "unavailable" as const);
      if (settled !== "settled" && settled !== "already_settled") return false;
    }
    return true;
  }

  /** A remembered exact handler receipt when due, else proven physical absence. */
  async function retireAuthorized(execution: V2QueueBatchExecutionIdentity): Promise<boolean> {
    const remembered = unretiredReceipts.get(execution.batchId);
    const receipt =
      remembered && sameExecution(remembered.execution, execution) ? remembered : null;
    if (receipt && now() >= receipt.nextAttemptAt) {
      if (await retireByReceipt(receipt)) {
        unretiredReceipts.delete(execution.batchId);
        // A failed default settlement leaves its lease to expire and redeliver.
        await settleDefaults(receipt);
        return true;
      }
      deferRetirement(receipt);
    }
    // A child alive is answered by the owner without a SQL write.
    const absent = await retireOnlyIfPhysicallyAbsent(execution);
    if (absent && receipt) unretiredReceipts.delete(execution.batchId);
    return absent;
  }

  /** SQL 0083 is a candidate, never native absence authority. */
  async function retireOnlyIfPhysicallyAbsent(
    execution: V2QueueBatchExecutionIdentity,
  ): Promise<boolean> {
    try {
      const owner = await options.ownerForWorkerUid(execution.workerUid);
      const absence = await owner.observeQueuePhysicalAbsence({
        workerUid: execution.workerUid,
        incarnationId: execution.incarnationOperationId,
        servingSourceOperationId: execution.servingSourceOperationId,
      });
      if (
        absence.kind !== "confirmed_absent" ||
        absence.workerUid !== execution.workerUid ||
        absence.incarnationId !== execution.incarnationOperationId ||
        absence.servingSourceOperationId !== execution.servingSourceOperationId ||
        !/^[a-f0-9]{64}$/u.test(absence.receiptDigest)
      )
        return false;
      // The owner receipt is per physical child, but SQL requires a unique
      // retirement receipt per batch. A lost ACK repeats this exact digest.
      const receiptDigest = createHash("sha256")
        .update("queue-physical-absence-batch/v1\0")
        .update(
          JSON.stringify([
            absence.receiptDigest,
            execution.batchId,
            execution.reservationToken,
            execution.queueUid,
            execution.consumerUid,
            execution.generation,
            execution.workerUid,
            execution.servingSourceOperationId,
            execution.workerVersionUid,
            execution.workerVersionGeneration,
            execution.incarnationOperationId,
          ]),
        )
        .digest("hex");
      const result = await confirmV2QueueBatchRetirement(options.sql, {
        execution,
        kind: "incarnation_absent",
        receiptDigest,
      });
      return result === "retired" || result === "already_retired";
    } catch {
      return false;
    }
  }

  /** Includes Consumers in UPDATE/DELETE reconciliation, never sends events. */
  async function reconcileWorkerAuthorizedAbsence(input: {
    readonly workerUid: string;
    readonly afterBatchId?: string;
  }): Promise<{
    readonly kind: "reconciled" | "unknown";
    readonly retired: number;
    readonly nextCursor: string | null;
  }> {
    let page: Awaited<ReturnType<typeof listV2AuthorizedQueueExecutionsForWorker>>;
    try {
      page = await listV2AuthorizedQueueExecutionsForWorker(options.sql, input);
    } catch {
      return { kind: "unknown", retired: 0, nextCursor: null };
    }
    let retired = 0;
    let unknown = false;
    for (const execution of page.executions) {
      if (await retireAuthorized(execution)) retired += 1;
      else unknown = true;
    }
    return {
      kind: unknown ? "unknown" : "reconciled",
      retired,
      nextCursor: page.nextCursor,
    };
  }

  async function reconcileAuthorizedAbsence(input: {
    readonly consumerUid: string;
    readonly principal: string;
    readonly space: string;
    readonly targetKey: string;
  }): Promise<{ readonly kind: "reconciled" | "unknown"; readonly retired: number }> {
    let executions: readonly V2QueueBatchExecutionIdentity[];
    try {
      executions = await listV2AuthorizedQueueExecutions(options.sql, input);
    } catch {
      return { kind: "unknown", retired: 0 };
    }
    let retired = 0;
    let unknown = false;
    for (const execution of executions) {
      if (await retireAuthorized(execution)) retired += 1;
      else unknown = true;
    }
    return { kind: unknown ? "unknown" : "reconciled", retired };
  }

  /** Refund a provably unsent reservation, retrying a transient lock. */
  const cancelBeforeSend = (batch: {
    readonly batchId: string;
    readonly reservationToken: string;
  }): Promise<boolean> =>
    cancelQueueReservationBeforeSend({
      sql: options.sql,
      batch,
      ...(options.onCancelFailure ? { report: options.onCancelFailure } : {}),
    });

  async function deliverOnce(input: {
    readonly consumerUid: string;
    readonly principal: string;
    readonly space: string;
    readonly targetKey: string;
  }): Promise<{ readonly kind: "idle" | "unknown" | "handler_resolved" | "handler_rejected" }> {
    const scope = { ...input };
    // Recovery may have replaced a physical child while retaining its logical
    // serving Operation. First retire only executions with a remembered exact
    // handler receipt or a provably absent child; unresolved sends stay
    // occupied and are never resent here.
    await reconcileAuthorizedAbsence(scope);
    const batch = await delivery.claimRegisteredBatch(scope).catch((cause: unknown) => {
      try {
        options.onClaimFailure?.(cause);
      } catch {
        /* Reporting must not turn a refused selection into a pass failure. */
      }
      return { kind: "unknown" as const };
    });
    if (batch.kind !== "ready") return { kind: batch.kind };
    let owner: WorkerdWorkerRuntimeOwner;
    try {
      owner = await options.ownerForWorkerUid(batch.workerUid);
    } catch {
      await cancelBeforeSend(batch);
      return { kind: "unknown" };
    }
    const execution = (target: {
      readonly workerVersionUid: string;
      readonly workerVersionGeneration: number;
      readonly incarnationOperationId: string;
    }): V2QueueBatchExecutionIdentity => ({
      batchId: batch.batchId,
      reservationToken: batch.reservationToken,
      queueUid: batch.queueUid,
      consumerUid: batch.consumerUid,
      generation: batch.generation,
      workerUid: batch.workerUid,
      servingSourceOperationId: batch.servingSourceOperationId,
      ...target,
    });
    const outcome = await owner
      .invokeQueue({
        ...batch,
        mintCapability: auth.mint,
        authorizeSend: async (target) =>
          await authorizeV2QueueBatchSend(options.sql, execution(target)),
        renewalIntervalMillis: options.renewalIntervalMillis ?? 30_000,
        renewLease: async (target) => {
          const native = await owner.observeQueueTarget({
            workerUid: batch.workerUid,
            versionId: target.versionId,
            incarnationId: target.incarnationOperationId,
            servingSourceOperationId: batch.servingSourceOperationId,
          });
          if (native.kind !== "confirmed") return false;
          return (
            (await options.custody.renewRegisteredV2BatchLeases({
              ...execution(target),
              queueId: v2QueueId(batch.queueUid),
            })) === "renewed"
          );
        },
      })
      .catch(() => ({ kind: "unknown" as const }));
    if (outcome.kind === "unknown") {
      // Only a provably unsent reservation can be refunded. An authorized
      // batch remains occupied after response loss, even if every ACK landed.
      await cancelBeforeSend(batch);
      return { kind: "unknown" };
    }
    const receipt: UnretiredReceipt = {
      execution: execution(outcome),
      receiptDigest: outcome.receiptDigest,
      outcome: outcome.kind === "handler_resolved" ? "ack" : "retry",
      claims: batch.claims.map(({ messageId, queueId, leaseToken }) => ({
        messageId,
        queueId,
        leaseToken,
      })),
      attempts: 0,
      nextAttemptAt: 0,
    };
    if (!(await retireByReceipt(receipt))) {
      if (RECEIPT_DIGEST.test(receipt.receiptDigest)) {
        deferRetirement(receipt);
        unretiredReceipts.set(batch.batchId, receipt);
      }
      return { kind: "unknown" };
    }
    if (!(await settleDefaults(receipt))) return { kind: "unknown" };
    return { kind: outcome.kind };
  }

  return Object.freeze({
    /** Pass this exact boot object to every v2 native UID owner. */
    settlementBinding,
    reconcileAuthorizedAbsence,
    reconcileWorkerAuthorizedAbsence,
    deliverOnce,
    /**
     * Call once at Host start, before the first delivery pass: refuses every
     * unsent reservation an earlier process left, so its messages come back
     * now. See refuseQueueReservationsBeforeFirstDelivery for why no proof
     * that the earlier writer is gone is needed. Resolves to the count.
     */
    refuseReservationsBeforeFirstDelivery: (): Promise<number> =>
      refuseQueueReservationsBeforeFirstDelivery({
        sql: options.sql,
        ...(options.onCancelFailure ? { report: options.onCancelFailure } : {}),
      }),
    close: async () => {
      await server.stop(true);
    },
  });
}
