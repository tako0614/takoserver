import { sanitizedMessage } from "../error-envelope.ts";
import { canonicalJson, isSha256Digest } from "../json.ts";
import type { Clock, JsonObject } from "../ports.ts";
import { acceptedAuthorityFromGrant, assertAcceptedAuthorityGrant } from "./accepted-authority.ts";
import type { EngineContext, EngineMutationCommit, TakoformEngine } from "./engine.ts";
import { exactInstalledForm, type FormRegistry, sameFormRef } from "./forms.ts";
import type { TakoformHostAuthority } from "./host-authority.ts";
import { awaitInlineExecution } from "./inline-lifetime.ts";
import { receiptProjectable } from "./receipt-projection.ts";
import {
  type DeferredOperationRecord,
  LEGACY_OPERATION_GENERATION_CONFLICT,
  type ResourceAddress,
  type TakoformStore,
} from "./store.ts";
import {
  CROSS_RESOURCE_PRECONDITION,
  TakoformHostError,
  type TakoformStoredResource,
  type TakoformV1Alpha3FormRef,
} from "./types.ts";
import {
  exactQuery,
  failure,
  idempotencyKey,
  mutationBodySnapshot,
  mutationFingerprint,
  type ParsedMutationCommand,
  parseMutationCommand,
  portableResourceView,
  type ResourcePath,
  requiredQuery,
  resourceResponse,
  samePathResource,
} from "./wire.ts";

const OPERATION_API_VERSION = "operations.takoform.com/v1alpha1";
const DEFAULT_POLLS_BEFORE_COMMIT = 2;
const DEFAULT_LEASE_MILLISECONDS = 30_000;

type AcceptedMutationCommand = ParsedMutationCommand | { readonly operation: "delete" };

export interface DeferredOperationsConfiguration {
  readonly shouldDefer: (input: {
    readonly request: Request;
    readonly operation: "create" | "update" | "import" | "delete";
    readonly formRef: TakoformV1Alpha3FormRef;
  }) => boolean | Promise<boolean>;
  readonly pollsBeforeCommit?: number;
  readonly retryAfterSeconds?: number;
  readonly leaseMilliseconds?: number;
  /**
   * Execute the durable command under its lease before answering the mutation.
   * A terminal result retains the ordinary resource wire response; a provider
   * repair remains durable and is resumed by maintenance after process loss.
   */
  readonly executeOnAccept?: boolean;
  /**
   * Bounds how long a mutation or poll request waits on inline execution
   * before answering with the deferred contract (202 for a mutation, a pending
   * Operation for a poll). In a Worker, the request lifetime retains the
   * unfinished attempt after this budget. That extension is finite (currently
   * up to 30 seconds after response), so the durable lease and scheduled drain
   * must still recover an attempt that outlives it or dies with the isolate.
   * Omit to keep every inline attempt unbounded.
   */
  readonly inlineExecuteMilliseconds?: number;
}

export interface DeferredOperations {
  accept(
    context: EngineContext,
    path: ResourcePath,
    operation: "apply" | "import" | "delete",
  ): Promise<Response | null>;
  poll(context: EngineContext, id: string): Promise<Response | null>;
  cancel(context: EngineContext, id: string): Promise<Response | null>;
  drainProviderRepairs(limit?: number): Promise<{
    readonly candidates: number;
    readonly acquired: number;
    readonly settled: number;
    readonly pending: number;
  }>;
}

/**
 * Persistent operation coordinator around the ordinary lifecycle engine.
 *
 * It stores only the portable mutation and closed lifecycle headers, then
 * reconstructs a fresh EngineContext on every lease acquisition. Provider work
 * therefore remains in the existing engine, while the final resource fence,
 * replay, and terminal operation are one store batch.
 */
export function createDeferredOperations(input: {
  readonly configuration: DeferredOperationsConfiguration;
  readonly engine: TakoformEngine;
  readonly store: TakoformStore;
  readonly forms: FormRegistry;
  readonly authority?: TakoformHostAuthority;
  readonly clock: Clock;
  readonly randomId: () => string;
  readonly omitObservedStatus?: boolean;
  /** Retained alpha/beta wire duplicated path group/kind in exact lifecycle queries. */
  readonly resourceQueryIncludesPathIdentity?: boolean;
}): DeferredOperations {
  const pollsBeforeCommit = boundedInteger(
    input.configuration.pollsBeforeCommit ?? DEFAULT_POLLS_BEFORE_COMMIT,
    1,
    100,
    "pollsBeforeCommit",
  );
  const retryAfterSeconds = boundedInteger(
    input.configuration.retryAfterSeconds ?? 1,
    0,
    3_600,
    "retryAfterSeconds",
  );
  const leaseMilliseconds = boundedInteger(
    input.configuration.leaseMilliseconds ?? DEFAULT_LEASE_MILLISECONDS,
    1,
    3_600_000,
    "leaseMilliseconds",
  );
  const inlineExecuteMilliseconds =
    input.configuration.inlineExecuteMilliseconds === undefined
      ? undefined
      : boundedInteger(
          input.configuration.inlineExecuteMilliseconds,
          1,
          3_600_000,
          "inlineExecuteMilliseconds",
        );

  return {
    async accept(context, path, operation) {
      // Provision redemption carries non-replayable authority and stays
      // synchronous until it has its own durable resumption contract.
      if (context.beforeCreate || context.commercialAuthority || context.provisionOnly) {
        return null;
      }
      // A retained deferred receipt is identified by the original request,
      // not by the lifecycle operation a live Resource would select today.
      // In particular, an immutable Form's successful create is still a
      // create replay after the Resource exists, and a successful delete is
      // still a delete replay after it no longer exists.
      const key = idempotencyKey(context.request);
      const bodySnapshot = await mutationBodySnapshot(context.request);
      const fingerprint = mutationFingerprint(context.request, bodySnapshot.digest);
      const mutationCommand =
        operation === "delete"
          ? ({ operation: "delete" } as const)
          : parseMutationCommand(context.request, operation, bodySnapshot.bytes);
      const replaySpace =
        operation === "delete"
          ? deleteReplaySpace(context, input.resourceQueryIncludesPathIdentity)
          : (
              await acceptedMutation(
                context,
                path,
                mutationCommand,
                input.forms,
                input.store,
                undefined,
                input.resourceQueryIncludesPathIdentity,
              )
            ).space;
      const replayKey = [
        "deferred-v1",
        context.tenantId,
        context.principalId,
        replaySpace,
        operation,
        key,
      ].join("\0");
      const existingReplay = await input.store.readDeferredOperationByReplay(replayKey);
      if (existingReplay) {
        if (existingReplay.fingerprint !== fingerprint) throw new TakoformHostError();
        if (existingReplay.operation !== operation) {
          throw new TakoformHostError("resource_not_found", 404);
        }
        if (operation === "delete") {
          if (!sameReplayTarget(existingReplay, context, path, replaySpace)) {
            throw new TakoformHostError("resource_not_found", 404);
          }
          if (isSuccessfulDelete(existingReplay)) {
            return immediateTerminalResponse(existingReplay, "delete", input.omitObservedStatus);
          }
        } else if (!(await replayRetired(existingReplay, input.store))) {
          const parsed = await acceptedMutation(
            context,
            path,
            mutationCommand,
            input.forms,
            input.store,
            undefined,
            input.resourceQueryIncludesPathIdentity,
          );
          if (
            !sameReplayTarget(existingReplay, context, path, parsed.space) ||
            !sameFormRef(existingReplay.target.formRef, parsed.formRef) ||
            (context.expectedResourceUid !== undefined &&
              parsed.current?.metadata.uid !== context.expectedResourceUid) ||
            (parsed.current &&
              parsed.current.metadata.uid !==
                (existingReplay.acceptedUid ?? existingReplay.resourceUid))
          ) {
            throw new TakoformHostError("resource_not_found", 404);
          }
          const originalOperation =
            operation === "import"
              ? "import"
              : existingReplay.acceptedUid === undefined
                ? "create"
                : "update";
          if (input.authority) {
            const grant = await input.authority.authorizeMutation({
              operation: originalOperation,
              context: {
                tenantId: context.tenantId,
                principalId: context.principalId,
                space: parsed.space,
              },
              formRef: parsed.formRef,
            });
            if (operation === "apply" && existingReplay.acceptedAuthority) {
              try {
                assertAcceptedAuthorityGrant({
                  summary: existingReplay.acceptedAuthority,
                  lifecycleOperation: originalOperation as "create" | "update",
                  formRef: parsed.formRef,
                  grant,
                });
              } catch {
                throw new TakoformHostError("form_unavailable", 503);
              }
            }
          }
          return input.configuration.executeOnAccept
            ? await executeAccepted(existingReplay, originalOperation, context.lifetime)
            : acceptedResponse(existingReplay.id, retryAfterSeconds);
        }
      }
      const accepted = await acceptedMutation(
        context,
        path,
        mutationCommand,
        input.forms,
        input.store,
        input.authority,
        input.resourceQueryIncludesPathIdentity,
      );
      if (
        !context.workerEndpointOriginReservationId &&
        !(await input.configuration.shouldDefer({
          request: context.request,
          operation: accepted.lifecycleOperation,
          formRef: accepted.formRef,
        }))
      ) {
        return null;
      }

      const replay = existingReplay;
      if (replay) {
        if (replay.fingerprint !== fingerprint) throw new TakoformHostError();
        if (await replayRetired(replay, input.store)) {
          const retired = await input.store.retireDeferredOperation(replay.id, replay.replayKey);
          if (!retired) {
            return input.configuration.executeOnAccept
              ? await executeAccepted(replay, accepted.lifecycleOperation, context.lifetime)
              : acceptedResponse(replay.id, retryAfterSeconds);
          }
          if (replay.committedUid) {
            await input.store.releaseCommittedResourceClaims(replay.tenantId, replay.committedUid);
          }
        } else {
          return input.configuration.executeOnAccept
            ? await executeAccepted(replay, accepted.lifecycleOperation, context.lifetime)
            : acceptedResponse(replay.id, retryAfterSeconds);
        }
      }

      const url = new URL(context.request.url);
      const operationId = nextIdentifier("op", input.randomId);
      const resourceUid = accepted.current?.metadata.uid ?? nextIdentifier("uid", input.randomId);
      const record = await input.store.acceptDeferredOperation(
        {
          id: operationId,
          tenantId: context.tenantId,
          principalId: context.principalId,
          operation,
          phase: "pending",
          requestPath: url.pathname,
          requestQuery: url.search,
          requestHeaders: retainedLifecycleHeaders(context.request),
          ...(accepted.body === undefined ? {} : { requestBody: accepted.body }),
          fingerprint,
          replayKey,
          target: {
            space: accepted.space,
            apiVersion: path.apiVersion,
            kind: path.kind,
            name: path.name,
            formRef: structuredClone(accepted.formRef),
          },
          ...(accepted.current
            ? {
                acceptedUid: accepted.current.metadata.uid,
                acceptedGeneration: accepted.current.metadata.generation,
                acceptedRevision: accepted.current.metadata.revision,
              }
            : {}),
          ...(operation === "apply" && accepted.authority
            ? {
                acceptedAuthority: acceptedAuthorityFromGrant({
                  lifecycleOperation:
                    accepted.lifecycleOperation === "create" ? "create" : "update",
                  formRef: accepted.formRef,
                  ...(accepted.authority?.fence ? { fence: accepted.authority.fence } : {}),
                }),
              }
            : {}),
          resourceUid,
          ...(context.workerEndpointOriginReservationId
            ? { workerEndpointOriginReservationId: context.workerEndpointOriginReservationId }
            : {}),
          pollsRemaining: pollsBeforeCommit,
          createdAt: input.clock().toISOString(),
        },
        operation === "apply" && accepted.authority?.fence ? accepted.authority.fence : undefined,
      );
      if (record.fingerprint !== fingerprint) throw new TakoformHostError();
      return input.configuration.executeOnAccept
        ? await executeAccepted(record, accepted.lifecycleOperation, context.lifetime)
        : acceptedResponse(record.id, retryAfterSeconds);
    },

    async poll(context, id) {
      const existing = await readVisibleOperation(context, id);
      if (!existing) return null;
      if (context.request.method !== "GET") throw new TakoformHostError();
      if (isTerminal(existing)) return terminalResponse(existing);

      const leaseToken = nextIdentifier("lease", input.randomId);
      const advanced = await input.store.advanceDeferredOperation({
        tenantId: context.tenantId,
        principalId: context.principalId,
        id,
        leaseToken,
        leaseUntil: input.clock().getTime() + leaseMilliseconds,
      });
      const operation = advanced.operation;
      if (!operation) return null;
      if (isTerminal(operation)) return terminalResponse(operation);
      if (!advanced.acquired) return pendingResponse(operation.id, retryAfterSeconds);

      if (!(await executeInline(operation, leaseToken, "observe", context.lifetime))) {
        return pendingResponse(operation.id, retryAfterSeconds);
      }
      const settled = await input.store.readDeferredOperation(
        operation.tenantId,
        operation.principalId,
        operation.id,
      );
      if (!settled) throw new TakoformHostError("operation_not_found", 404);
      return isTerminal(settled)
        ? terminalResponse(settled)
        : pendingResponse(settled.id, retryAfterSeconds);
    },

    async cancel(context, id) {
      const existing = await readVisibleOperation(context, id);
      if (!existing) return null;
      if (context.request.method !== "POST") throw new TakoformHostError();
      idempotencyKey(context.request);
      if (isTerminal(existing)) return terminalResponse(existing);
      const terminalJson = failureTerminal(
        existing.id,
        "operation_cancelled",
        "operation was cancelled before completion",
      );
      const outcome = await input.store.cancelDeferredOperation({
        tenantId: context.tenantId,
        principalId: context.principalId,
        id,
        terminalJson,
      });
      if (outcome === "cancelled") {
        await input.store.releaseResourceClaims(existing.id);
        return jsonResponse(terminalJson);
      }
      if (outcome === "settled") {
        const settled = await input.store.readDeferredOperation(
          context.tenantId,
          context.principalId,
          id,
        );
        return settled ? terminalResponse(settled) : null;
      }
      if (outcome === "not_found") return null;
      throw new TakoformHostError("operation_cancelled", 409);
    },

    async drainProviderRepairs(limit = 64) {
      const boundedLimit = boundedInteger(limit, 1, 1_000, "provider repair limit");
      const candidates = await input.store.recoverableDeferredProviderOperations(boundedLimit);
      let acquired = 0;
      let settled = 0;
      let pending = 0;
      for (const candidate of candidates) {
        const leaseToken = nextIdentifier("lease", input.randomId);
        const advanced = await input.store.advanceDeferredOperation({
          tenantId: candidate.tenantId,
          principalId: candidate.principalId,
          id: candidate.id,
          leaseToken,
          leaseUntil: input.clock().getTime() + leaseMilliseconds,
        });
        if (!advanced.acquired || !advanced.operation) continue;
        acquired += 1;
        await execute(advanced.operation, leaseToken, "converge");
        const current = await input.store.readDeferredOperation(
          candidate.tenantId,
          candidate.principalId,
          candidate.id,
        );
        if (current && isTerminal(current)) settled += 1;
        else pending += 1;
      }
      return { candidates: candidates.length, acquired, settled, pending };
    },
  };

  async function readVisibleOperation(
    context: EngineContext,
    id: string,
  ): Promise<DeferredOperationRecord | null> {
    const existing = await input.store.readDeferredOperation(
      context.tenantId,
      context.principalId,
      id,
    );
    // A foreign deferred operation must never fall through to the legacy lookup.
    if (!existing && (await input.store.deferredOperationExists(id))) {
      throw new TakoformHostError("operation_not_found", 404);
    }
    return existing;
  }

  async function executeAccepted(
    record: DeferredOperationRecord,
    lifecycleOperation: "create" | "update" | "import" | "delete",
    lifetime: EngineContext["lifetime"],
  ): Promise<Response> {
    const responseOperation =
      record.operation === "apply"
        ? record.acceptedUid === undefined
          ? "create"
          : "update"
        : lifecycleOperation;
    if (isTerminal(record)) {
      return immediateTerminalResponse(record, responseOperation, input.omitObservedStatus);
    }
    const leaseToken = nextIdentifier("lease", input.randomId);
    let advanced = await input.store.advanceDeferredOperation({
      tenantId: record.tenantId,
      principalId: record.principalId,
      id: record.id,
      leaseToken,
      leaseUntil: input.clock().getTime() + leaseMilliseconds,
    });
    // The first transition persists the non-cancellable committing boundary;
    // a distinct fenced write then acquires execution. Inline mode performs
    // both writes, preserving the same crash point used by asynchronous polls.
    if (!advanced.acquired && advanced.operation?.phase === "committing") {
      advanced = await input.store.advanceDeferredOperation({
        tenantId: record.tenantId,
        principalId: record.principalId,
        id: record.id,
        leaseToken,
        leaseUntil: input.clock().getTime() + leaseMilliseconds,
      });
    }
    if (!advanced.operation) throw new TakoformHostError("operation_not_found", 404);
    if (isTerminal(advanced.operation)) {
      return immediateTerminalResponse(
        advanced.operation,
        responseOperation,
        input.omitObservedStatus,
      );
    }
    if (!advanced.acquired) return acceptedResponse(record.id, retryAfterSeconds);
    // A provider plan or receipt can leave the command nonterminal while the
    // executor reports a repair-needed error. The durable record is the public
    // authority in that case: reread it before answering so a pending repair
    // is tracked by its Operation handle rather than leaking the stale error.
    if (!(await executeInline(advanced.operation, leaseToken, "observe", lifetime))) {
      return acceptedResponse(record.id, retryAfterSeconds);
    }
    const settled = await input.store.readDeferredOperation(
      record.tenantId,
      record.principalId,
      record.id,
    );
    if (!settled) throw new TakoformHostError("operation_not_found", 404);
    return isTerminal(settled)
      ? immediateTerminalResponse(settled, responseOperation, input.omitObservedStatus)
      : acceptedResponse(settled.id, retryAfterSeconds);
  }

  async function execute(
    operation: DeferredOperationRecord,
    leaseToken: string,
    deleteRecoveryAction: "observe" | "converge",
  ): Promise<
    { readonly kind: "settled" } | { readonly kind: "repair"; readonly error: TakoformHostError }
  > {
    const url = new URL(
      `https://durable-operation.invalid${operation.requestPath}${operation.requestQuery}`,
    );
    const request = new Request(url, {
      method:
        operation.operation === "delete"
          ? "DELETE"
          : operation.operation === "import"
            ? "POST"
            : "PUT",
      headers: operation.requestHeaders,
      ...(operation.requestBody === undefined ? {} : { body: operation.requestBody }),
    });
    const context: EngineContext = {
      request,
      url,
      tenantId: operation.tenantId,
      principalId: operation.principalId,
      ...(operation.workerEndpointOriginReservationId
        ? { workerEndpointOriginReservationId: operation.workerEndpointOriginReservationId }
        : {}),
      durableOperation: {
        id: operation.id,
        resourceUid: operation.resourceUid,
        ...(operation.acceptedRevision !== undefined
          ? { acceptedRevision: operation.acceptedRevision }
          : {}),
        claimOwnerId: leaseToken,
        deleteRecoveryAction,
        ...(operation.acceptedAuthority ? { acceptedAuthority: operation.acceptedAuthority } : {}),
        commit: async (mutation) => {
          await input.store.commitDeferredMutation({
            operation,
            leaseToken,
            mutation: storedCommit(
              mutation,
              successTerminal(operation.id, mutation, input.omitObservedStatus),
            ),
          });
        },
        commitDefinitiveProviderFailure: async (failure) => {
          return await input.store.commitDefinitiveProviderMutationFailure({
            saga: failure.saga,
            providerLeaseToken: failure.providerLeaseToken,
            claimOwnerId: leaseToken,
            operation: failure.operation,
            ...(failure.charge ? { charge: failure.charge } : {}),
            ...(failure.recoveryAction ? { recoveryAction: failure.recoveryAction } : {}),
            ...(failure.compensation ? { compensation: failure.compensation } : {}),
            hostOperation: {
              kind: "deferred",
              operation,
              leaseToken,
              terminalJson: failureTerminal(
                operation.id,
                failure.error.code,
                failure.error.publicMessage ?? diagnosticMessage(failure.error.code),
                failure.error.hostCode,
              ),
            },
          });
        },
      },
    };
    const path: ResourcePath = {
      apiVersion: operation.target.apiVersion,
      kind: operation.target.kind,
      name: operation.target.name,
      ...(operation.operation === "import" ? { action: "import" } : {}),
    };
    try {
      await assertAcceptedTarget(operation, input.store);
      if (operation.operation === "apply") await input.engine.apply(context, path);
      else if (operation.operation === "import") await input.engine.importResource(context, path);
      else await input.engine.remove(context, path);
    } catch (error) {
      const providerReceipt = await input.store.readProviderMutationReceipt(
        operation.tenantId,
        operation.id,
        operation.resourceUid,
      );
      const providerPlan = providerReceipt
        ? false
        : await input.store.providerMutationPlanExists(
            operation.tenantId,
            operation.id,
            operation.resourceUid,
          );
      if (providerReceipt && !carriableReceipt(operation, providerReceipt, input.forms)) {
        // The provider acted, so this exact receipt remains the only recovery
        // authority even when the current Form cannot publish it. Retiring the
        // saga and minting a new operation/resource identity would not be a
        // retry: provider execution is keyed by the operation identity and may
        // create a second native object. Hold the command until an explicit
        // adopt-or-compensate recovery can consume this receipt.
        console.error(
          canonicalJson({
            event: "takoform.deferred_operation.unpublishable_receipt",
            operationId: operation.id,
            operation: operation.operation,
            kind: operation.target.kind,
          }),
        );
        const refusal = new TakoformHostError(
          "unsupported_capability",
          422,
          undefined,
          `the provider's answer for this ${operation.target.kind} is not one ${operation.target.kind}@${operation.target.formRef.definitionVersion} can publish, so this Host cannot record it; the exact provider receipt is retained for explicit adopt-or-compensate repair, and changing configuration or repeating this request will not dispatch the provider again`,
        );
        await input.store.holdDeferredProviderRepair({ operation, leaseToken });
        return { kind: "repair", error: refusal };
      }
      if (providerReceipt || providerPlan) {
        console.error(
          canonicalJson({
            event: "takoform.deferred_operation.repair_required",
            operationId: operation.id,
            operation: operation.operation,
            boundary: providerReceipt ? "receipt" : "plan",
            errorCode: error instanceof TakoformHostError ? error.code : "internal_error",
          }),
        );
        await input.store.holdDeferredProviderRepair({ operation, leaseToken });
        return {
          kind: "repair",
          error:
            error instanceof TakoformHostError
              ? error
              : new TakoformHostError("internal_error", 500),
        };
      }
      const hostError =
        error instanceof TakoformHostError ? error : new TakoformHostError("internal_error", 500);
      if (hostError.hostCode === LEGACY_OPERATION_GENERATION_CONFLICT) {
        await input.store.holdDeferredProviderRepair({ operation, leaseToken });
        return { kind: "repair", error: hostError };
      }
      if (!(error instanceof TakoformHostError)) {
        console.error(
          canonicalJson({
            event: "takoform.deferred_operation.failed",
            operationId: operation.id,
            operation: operation.operation,
            errorClass: error instanceof Error ? error.name : "unknown",
          }),
        );
      }
      await input.store.settleDeferredFailure({
        operation,
        leaseToken,
        terminalJson: failureTerminal(
          operation.id,
          hostError.code,
          // The Host's own sentence wins over the code's when it has one: a
          // provider refusal names the cause, and "the deferred mutation was
          // refused" names nothing the operator can act on.
          hostError.publicMessage ?? diagnosticMessage(hostError.code),
          // And the Host's own classification travels with it: a refusal whose
          // truth is held by a neighbour is not the answer to the next
          // identical request once that neighbour changes.
          hostError.hostCode,
        ),
      });
    }
    return { kind: "settled" };
  }

  /**
   * Inline execution bounded by the configured millisecond budget. Returns
   * false when the budget expired first: the attempt is left running under
   * its lease, so a later poll either finds its commits or re-acquires the
   * record after lease expiry and resumes the saga from the durable markers.
   */
  async function executeInline(
    operation: DeferredOperationRecord,
    leaseToken: string,
    deleteRecoveryAction: "observe" | "converge",
    lifetime: EngineContext["lifetime"],
  ): Promise<boolean> {
    const settled = await awaitInlineExecution(
      execute(operation, leaseToken, deleteRecoveryAction),
      inlineExecuteMilliseconds,
      lifetime?.waitUntil,
      (error) => {
        console.error(
          canonicalJson({
            event: "takoform.deferred_operation.inline_attempt_failed",
            operationId: operation.id,
            operation: operation.operation,
            errorClass: error instanceof Error ? error.name : "unknown",
          }),
        );
      },
    );
    if (!settled) {
      console.error(
        canonicalJson({
          event: "takoform.deferred_operation.inline_budget_exceeded",
          operationId: operation.id,
          operation: operation.operation,
          kind: operation.target.kind,
          budgetMilliseconds: inlineExecuteMilliseconds,
        }),
      );
      return false;
    }
    return true;
  }
}

/**
 * Whether a held provider receipt is one the Form can still carry.
 *
 * The engine holds every receipt to its Form before it materializes a Resource:
 * a driver may only report what its Form declares. When that check refuses, the
 * mutation has already happened, so the command is held for provider repair —
 * and for this one failure the hold is permanent. The receipt is durable, the
 * Form is frozen, and nothing an operator does makes the stored answer
 * publishable, so every later apply of the same plan-derived key resumed the
 * same command and read back the same refusal. A real self-host recorded it: a
 * Worker endpoint created under a Host configured to publish a ported address,
 * refused by `WorkerEndpoint@0.1.0`, and that Space could not create the
 * endpoint again on a Host where every other Space succeeded first time.
 *
 * A Form this Host cannot resolve is not an answer: the hold stands, which is
 * the behaviour that was there before.
 */
function carriableReceipt(
  operation: DeferredOperationRecord,
  receipt: { readonly observed?: JsonObject; readonly outputs?: JsonObject },
  forms: FormRegistry,
): boolean {
  // Only a mutation that materializes a Resource has its receipt held to the
  // Form. A delete's receipt is provider evidence of a removal and is never
  // projected onto anything, so asking this of one would call every delete
  // unpublishable and abandon a real provider repair.
  if (operation.operation === "delete") return true;
  const form = exactInstalledForm(operation.target.formRef, forms);
  return !form || receiptProjectable(form, receipt);
}

/** First fence is before provider work; the store repeats it in the commit batch. */
async function assertAcceptedTarget(
  operation: DeferredOperationRecord,
  store: TakoformStore,
): Promise<void> {
  const current = await store.readResource({
    tenantId: operation.tenantId,
    space: operation.target.space,
    apiVersion: operation.target.apiVersion,
    kind: operation.target.kind,
    name: operation.target.name,
  });
  if (operation.acceptedUid === undefined) {
    if (current) throw new TakoformHostError("uid_mismatch", 409);
    return;
  }
  if (!current) throw new TakoformHostError("resource_not_found", 404);
  if (
    current.metadata.uid !== operation.acceptedUid ||
    !sameFormRef(current.form.formRef, operation.target.formRef)
  ) {
    throw new TakoformHostError("uid_mismatch", 409);
  }
  if (current.metadata.generation !== operation.acceptedGeneration) {
    throw new TakoformHostError("generation_conflict", 412);
  }
  // A delete is not fenced by the revision it was accepted at. The store
  // repeats this rule inside the commit batch; `deleteFencesRevision` there
  // carries why.
  if (
    operation.operation !== "delete" &&
    current.metadata.revision !== operation.acceptedRevision
  ) {
    throw new TakoformHostError("revision_conflict", 412);
  }
}

async function acceptedMutation(
  context: EngineContext,
  path: ResourcePath,
  command: AcceptedMutationCommand,
  forms: FormRegistry,
  store: TakoformStore,
  authority?: TakoformHostAuthority,
  resourceQueryIncludesPathIdentity = false,
): Promise<{
  readonly lifecycleOperation: "create" | "update" | "import" | "delete";
  readonly formRef: TakoformV1Alpha3FormRef;
  readonly space: string;
  readonly current: Awaited<ReturnType<TakoformStore["readResource"]>>;
  readonly body?: string;
  readonly authority?: Awaited<ReturnType<TakoformHostAuthority["authorizeMutation"]>>;
}> {
  if (command.operation !== "delete") {
    const { bodyText: body, parsed } = command;
    const form = exactInstalledForm(parsed.form.formRef, forms);
    if (!form || !samePathResource(parsed, path)) {
      throw new TakoformHostError("form_unknown", 404);
    }
    const address: ResourceAddress = {
      tenantId: context.tenantId,
      space: parsed.metadata.space,
      apiVersion: parsed.apiVersion,
      kind: parsed.kind,
      name: parsed.metadata.name,
    };
    const current = await store.readResource(address);
    if (current && !sameFormRef(current.form.formRef, parsed.form.formRef)) {
      throw new TakoformHostError("resource_not_found", 404);
    }
    let authorityGrant: Awaited<ReturnType<TakoformHostAuthority["authorizeMutation"]>> | undefined;
    if (authority) {
      authorityGrant = await authority.authorizeMutation({
        operation: command.operation === "import" ? "import" : current ? "update" : "create",
        context: {
          tenantId: context.tenantId,
          principalId: context.principalId,
          space: parsed.metadata.space,
        },
        formRef: parsed.form.formRef,
      });
    }
    return {
      lifecycleOperation: command.operation === "import" ? "import" : current ? "update" : "create",
      formRef: structuredClone(parsed.form.formRef),
      space: parsed.metadata.space,
      current,
      body,
      ...(authorityGrant ? { authority: authorityGrant } : {}),
    };
  }

  exactQuery(
    context.url,
    resourceQueryIncludesPathIdentity
      ? ["space", "group", "kind", "definitionVersion", "schemaDigest"]
      : ["space", "definitionVersion", "schemaDigest"],
  );
  const space = requiredQuery(context.url, "space");
  const form = exactInstalledForm(
    {
      apiVersion: path.apiVersion,
      kind: path.kind,
      definitionVersion: requiredQuery(context.url, "definitionVersion"),
      schemaDigest: requiredQuery(context.url, "schemaDigest"),
    },
    forms,
  );
  if (
    !form ||
    (resourceQueryIncludesPathIdentity &&
      (requiredQuery(context.url, "group") !== path.apiVersion ||
        requiredQuery(context.url, "kind") !== path.kind))
  ) {
    throw new TakoformHostError("form_unknown", 404);
  }
  const current = await store.readResource({
    tenantId: context.tenantId,
    space,
    apiVersion: path.apiVersion,
    kind: path.kind,
    name: path.name,
  });
  if (!current || !sameFormRef(current.form.formRef, form.identity.formRef)) {
    throw new TakoformHostError("resource_not_found", 404);
  }
  if (authority) {
    await authority.authorizeRetained({
      operation: "delete",
      context: {
        tenantId: context.tenantId,
        principalId: context.principalId,
        space,
      },
      resource: current,
    });
  }
  return {
    lifecycleOperation: "delete",
    formRef: structuredClone(form.identity.formRef),
    space,
    current,
  };
}

function deleteReplaySpace(
  context: EngineContext,
  resourceQueryIncludesPathIdentity = false,
): string {
  exactQuery(
    context.url,
    resourceQueryIncludesPathIdentity
      ? ["space", "group", "kind", "definitionVersion", "schemaDigest"]
      : ["space", "definitionVersion", "schemaDigest"],
  );
  return requiredQuery(context.url, "space");
}

function sameReplayTarget(
  replay: DeferredOperationRecord,
  context: EngineContext,
  path: ResourcePath,
  space: string,
): boolean {
  if (
    replay.tenantId !== context.tenantId ||
    replay.principalId !== context.principalId ||
    replay.target.space !== space ||
    replay.target.apiVersion !== path.apiVersion ||
    replay.target.kind !== path.kind ||
    replay.target.name !== path.name
  ) {
    return false;
  }
  if (replay.operation !== "delete") return true;
  if (
    context.url.searchParams.has("group") &&
    requiredQuery(context.url, "group") !== path.apiVersion
  ) {
    return false;
  }
  if (context.url.searchParams.has("kind") && requiredQuery(context.url, "kind") !== path.kind) {
    return false;
  }
  const schemaDigest = requiredQuery(context.url, "schemaDigest");
  if (!isSha256Digest(schemaDigest)) throw new TakoformHostError();
  return sameFormRef(replay.target.formRef, {
    apiVersion: path.apiVersion,
    kind: path.kind,
    definitionVersion: requiredQuery(context.url, "definitionVersion"),
    schemaDigest,
  });
}

function isSuccessfulDelete(replay: DeferredOperationRecord): boolean {
  if (replay.operation !== "delete" || replay.phase !== "succeeded") return false;
  const document = terminalDocument(replay);
  return isRecord(document.result) && document.result.deleted === true;
}

function retainedLifecycleHeaders(request: Request): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of [
    "content-type",
    "idempotency-key",
    "if-match",
    "if-none-match",
    "takoform-expected-generation",
  ]) {
    const value = request.headers.get(name);
    if (value !== null) result[name] = value;
  }
  return result;
}

function storedCommit(
  mutation: EngineMutationCommit,
  terminalJson: string,
): Parameters<TakoformStore["commitDeferredMutation"]>[0]["mutation"] {
  return {
    kind: mutation.kind,
    resourceUid: mutation.resourceUid,
    address: mutation.address,
    expectedRevision: mutation.expectedRevision,
    ...(mutation.kind === "write"
      ? {
          resource: mutation.resource,
          relations: mutation.relations,
          ...(mutation.claimKeys ? { claimKeys: mutation.claimKeys } : {}),
          ...(mutation.dependencySet ? { dependencySet: mutation.dependencySet } : {}),
          ...(mutation.preserveClaims ? { preserveClaims: true as const } : {}),
        }
      : {}),
    replayKey: mutation.replayKey,
    replay: mutation.replay,
    ...(mutation.providerReceipt ? { providerReceipt: mutation.providerReceipt } : {}),
    ...(mutation.providerEffect ? { providerEffect: mutation.providerEffect } : {}),
    ...(mutation.kind === "delete" && mutation.deletionTombstone
      ? { deletionTombstone: mutation.deletionTombstone }
      : {}),
    ...(mutation.authorityFence ? { authorityFence: mutation.authorityFence } : {}),
    terminalJson,
  };
}

function successTerminal(
  id: string,
  mutation: EngineMutationCommit,
  omitObservedStatus = false,
): string {
  if (mutation.kind === "delete") {
    return canonicalJson({
      ...operationDocument(id, true),
      result: { deleted: true },
    });
  }
  const resource = portableResourceView(mutation.resource, omitObservedStatus);
  return canonicalJson({
    ...operationDocument(id, true),
    result: { resource },
  });
}

function failureTerminal(id: string, code: string, message: string, hostCode?: string): string {
  return canonicalJson({
    ...operationDocument(id, true),
    error: {
      code,
      message: sanitizedMessage(message) ?? code.replaceAll("_", " "),
      requestId: `req_${id}`,
      retryable: false,
      ...(hostCode === undefined ? {} : { hostCode }),
    },
  });
}

function operationDocument(id: string, done: boolean): JsonObject {
  return { apiVersion: OPERATION_API_VERSION, kind: "Operation", id, done };
}

function acceptedResponse(id: string, retryAfterSeconds: number): Response {
  return new Response(canonicalJson({ operation: operationDocument(id, false) }), {
    status: 202,
    headers: {
      "content-type": "application/json",
      "retry-after": String(retryAfterSeconds),
    },
  });
}

function pendingResponse(id: string, retryAfterSeconds: number): Response {
  return new Response(canonicalJson(operationDocument(id, false)), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "retry-after": String(retryAfterSeconds),
    },
  });
}

function terminalResponse(operation: DeferredOperationRecord): Response {
  const document = terminalDocument(operation);
  if (isRecord(document.result) && isRecord(document.result.resource)) {
    document.result.resource = portableResourceView(
      document.result.resource as unknown as TakoformStoredResource,
    );
  }
  return jsonResponse(canonicalJson(document));
}

function immediateTerminalResponse(
  operation: DeferredOperationRecord,
  lifecycleOperation: "create" | "update" | "import" | "delete",
  omitObservedStatus = false,
): Response {
  const document = terminalDocument(operation);
  if (isRecord(document.result) && isRecord(document.result.resource)) {
    return resourceResponse(
      document.result.resource as unknown as TakoformStoredResource,
      lifecycleOperation === "create" ? 201 : 200,
      omitObservedStatus,
    );
  }
  if (lifecycleOperation === "delete" && isRecord(document.result) && document.result.deleted) {
    return new Response(null, { status: 204 });
  }
  if (isRecord(document.error) && typeof document.error.code === "string") {
    return failure(
      document.error.code,
      deferredFailureStatus(document.error.code),
      undefined,
      typeof document.error.message === "string" ? document.error.message : undefined,
      typeof document.error.hostCode === "string" ? document.error.hostCode : undefined,
    );
  }
  throw new TakoformHostError("internal_error", 500);
}

function terminalDocument(operation: DeferredOperationRecord): Record<string, unknown> {
  if (!operation.terminalJson) throw new TakoformHostError("internal_error", 500);
  let document: unknown;
  try {
    document = JSON.parse(operation.terminalJson);
  } catch {
    throw new TakoformHostError("internal_error", 500);
  }
  if (!isRecord(document)) throw new TakoformHostError("internal_error", 500);
  return document;
}

function deferredFailureStatus(code: string): number {
  switch (code) {
    case "insufficient_funds":
      return 402;
    case "policy_denied":
      return 403;
    case "artifact_missing":
    case "form_unknown":
    case "operation_not_found":
    case "resource_not_found":
      return 404;
    case "dependency_in_use":
    case "import_conflict":
    case "migration_required":
    case "offering_mismatch":
    case "operation_cancelled":
    case "resource_busy":
    case "space_mismatch":
    case "uid_mismatch":
      return 409;
    case "generation_conflict":
    case "revision_conflict":
      return 412;
    case "unsupported_capability":
      return 422;
    case "backend_unavailable":
    case "form_unavailable":
    case "unavailable":
      return 503;
    case "internal_error":
      return 500;
    default:
      return 400;
  }
}

function jsonResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTerminal(operation: DeferredOperationRecord): boolean {
  return (
    operation.phase === "succeeded" ||
    operation.phase === "failed" ||
    operation.phase === "cancelled"
  );
}

/**
 * Codes that describe this Host rather than the request, and are therefore
 * re-attempted when the same request is presented again.
 *
 * The split is what the refusal is *about*. `generation_conflict` says the
 * desired state moved under the caller's fence; `uid_mismatch` says they named
 * an incarnation that is not there; `invalid_argument` says the document is
 * wrong. Those are facts about the request, the fingerprint proves the request
 * has not changed, so the stored answer is still the answer.
 *
 * These are not. A capability this Host does not offer, a Form not installed,
 * a backend that was down, a dependency that still existed, a wallet that was
 * empty — none of them is a statement about the request, and each is cured
 * somewhere other than the configuration. The operator fixes the Host and runs
 * the same `tofu apply`, whose plan-derived idempotency key is identical by
 * design; handing them the old refusal pins a Host defect to a resource name
 * until the record ages out, and the only escapes measured on a real self-host
 * were renaming the resource or editing the Host's database.
 *
 * The code is the classification wherever one code means one thing. Where it
 * does not — `invalid_argument` answers a malformed document and a missing
 * neighbour alike — the refusal carries `CROSS_RESOURCE_PRECONDITION` and is
 * re-attempted on that instead. See `replayRetired`.
 */
const REATTEMPTED_SETTLED_FAILURE_CODES: ReadonlySet<string> = new Set([
  "backend_unavailable",
  "deadline_exceeded",
  "dependency_in_use",
  "deletion_protected",
  "form_identity_conflict",
  "form_not_installed",
  "form_unavailable",
  "form_unknown",
  "insufficient_funds",
  "internal_error",
  "migration_required",
  "quota_exceeded",
  "rate_limited",
  "resource_busy",
  "unavailable",
  "unsupported_capability",
]);

/**
 * Whether a stored acceptance under this replay key has stopped being the
 * answer to the request that just arrived.
 *
 * Two cases retire one. A committed mutation whose Resource no longer exists
 * describes an incarnation that is gone. And a settled failure that is a
 * statement about *this Host* rather than about the request is a statement
 * about facts the operator then changes: the released provider recomputes the
 * same plan-derived idempotency key on every run, so `tofu destroy` gets
 * `dependency_in_use` on a parent, deletes the dependents it named, asks again
 * under the same key — and a Host that replayed the refusal would refuse it
 * until the record expired. The same held for `unsupported_capability` after a
 * Host defect was repaired.
 *
 * Which of the two a refusal is cannot always be read off the portable code,
 * because the code taxonomy is closed and released and one of its codes carries
 * both shapes. `invalid_argument` is "your weights do not sum to 10000" — a
 * fact about the request that no repair elsewhere changes — and it is equally
 * "another resource holds this hostname", "a second deployment already holds
 * this Worker": facts about
 * a neighbour, each cured without one byte of this resource's plan moving. So
 * the site that knows says so, by marking its refusal
 * `CROSS_RESOURCE_PRECONDITION`, and a marked refusal is re-attempted whatever
 * its code. Nothing about the wire answer weakens: the code and its `retryable:
 * false` are unchanged, so the caller still gets a definitive refusal now, and
 * only the *next* identical request gets a fresh attempt.
 *
 * The rule and its supersession are recorded in
 * [ADR 0008](../../docs/adr/0008-a-settled-refusal-about-the-host-is-re-attempted.md).
 *
 * Retrying one is a second *attempt*, never a second mutation, and the store is
 * what makes that true rather than the code list: an operation whose provider
 * mutation was receipted, or whose plan is still live, is held for repair and
 * never settled at all. A settled failure is one where either the provider was
 * never invoked, or it answered definitively enough for the engine to
 * terminalize the saga — a precondition failure, whose whole meaning is that
 * nothing was mutated. Cancellation stays terminal: it is not a failure code
 * and never reaches this list.
 */
async function replayRetired(
  operation: DeferredOperationRecord,
  store: TakoformStore,
): Promise<boolean> {
  if (operation.phase === "failed") {
    const refusal = terminalRefusal(operation);
    if (refusal === null) return false;
    return (
      REATTEMPTED_SETTLED_FAILURE_CODES.has(refusal.code) ||
      refusal.hostCode === CROSS_RESOURCE_PRECONDITION
    );
  }
  if (!isTerminal(operation) || !operation.committedUid) return false;
  return (await store.resourceByUid(operation.tenantId, operation.committedUid)) === null;
}

/**
 * What a settled operation refused with, or nothing this Host can act on.
 *
 * Both members are read, because the portable code is not always the whole
 * classification: `invalid_argument` answers a malformed document and a missing
 * neighbour alike, and only the `hostCode` separates them.
 */
function terminalRefusal(
  operation: DeferredOperationRecord,
): { readonly code: string; readonly hostCode?: string } | null {
  if (operation.terminalJson === undefined) return null;
  let document: unknown;
  try {
    document = JSON.parse(operation.terminalJson);
  } catch {
    return null;
  }
  if (!isRecord(document)) return null;
  const error = document.error;
  if (!isRecord(error) || typeof error.code !== "string") return null;
  return {
    code: error.code,
    ...(typeof error.hostCode === "string" ? { hostCode: error.hostCode } : {}),
  };
}

function nextIdentifier(prefix: "op" | "uid" | "lease", randomId: () => string): string {
  const suffix = randomId().replace(/[^A-Za-z0-9._-]/gu, "");
  if (suffix.length === 0) throw new TypeError("randomId did not yield an identifier");
  return `${prefix}_${suffix}`.slice(0, 128);
}

function boundedInteger(value: number, minimum: number, maximum: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(`invalid ${name}`);
  }
  return value;
}

function diagnosticMessage(code: string): string {
  const messages: Readonly<Record<string, string>> = {
    resource_not_found: "the accepted resource is absent",
    uid_mismatch: "the accepted resource incarnation changed",
    generation_conflict: "the accepted desired generation changed",
    revision_conflict: "the accepted resource revision changed",
    unsupported_capability: "the required Host capability is unavailable",
    dependency_in_use: "the resource gained a blocking dependency",
    operation_cancelled: "the operation was cancelled",
    backend_unavailable: "the backend is unavailable",
    resource_busy: "the accepted resource changed concurrently",
  };
  return messages[code] ?? "the deferred mutation was refused";
}
