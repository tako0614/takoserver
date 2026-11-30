import { bytesDigest, canonicalJson } from "../json.ts";
import type { WorkerdPublicationIdentity } from "../workerd-runtime.ts";
import type { WorkerdWorkerRuntimeOwner } from "../workerd-worker-runtime-owner.ts";
import {
  fixedReferencesForContainerConsumerWorkerDeployment,
  prepareContainerConsumerWorkerDeploymentReferences,
} from "./forms/container-consumer-references.ts";
import {
  CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL,
  isForwardFamilyWorkerVersionForm,
  parseContainerConsumerWorkerDeploymentSpec,
  validateContainerConsumerWorkerDeploymentUpdate,
  WORKER_DEPLOYMENT_SLOT_FORM_URLS,
} from "./forms/container-consumer-specs.ts";
import {
  fixedReferencesForForwardWorkerDeployment,
  prepareForwardWorkerDeploymentReferences,
  referencesForWorkerDeployment,
} from "./forms/worker-references.ts";
import {
  FORWARD_WORKER_DEPLOYMENT_FORM_URL,
  parseForwardWorkerDeploymentSpec,
  parseForwardWorkerVersionSpec,
  parseWorkerDeploymentSpec,
  parseWorkerVersionSpec,
  validateForwardWorkerDeploymentUpdate,
  validateWorkerDeploymentUpdate,
  WORKER_DEPLOYMENT_FORM_URL,
  WorkerFormValidationError,
} from "./forms/worker-specs.ts";
import {
  TakoformV2Error,
  type V2AdmissionPredicate,
  type V2BackendResult,
  type V2Execution,
  type V2Form,
} from "./types.ts";
import type {
  WorkerCronTriggerAdmissionInput,
  WorkerCronTriggerAdmissionResolution,
} from "./worker-cron-trigger-backend.ts";
import type {
  V2WorkerPublicationResolution,
  V2WorkerPublicationSnapshot,
} from "./worker-publication-state.ts";

/** This is an internal lifecycle adapter, not a declaration of complete Form support. */
export const WORKER_DEPLOYMENT_BACKEND_ID = "selfhost-v2-worker-deployment-owner-v1";

type PublicationState = {
  resolve(input: {
    execution: V2Execution;
    incumbentSourceOperationId?: string;
  }): Promise<V2WorkerPublicationResolution>;
};

type RuntimeOwner = Pick<WorkerdWorkerRuntimeOwner, "workerResourceUid" | "execute">;

/** Cron authority reads live and accepted-pending attachments without a runtime effect. */
export interface V2ScheduledAttachmentRequirementReader {
  requiresScheduledHandler(
    input: WorkerCronTriggerAdmissionInput,
  ): Promise<WorkerCronTriggerAdmissionResolution>;
}

const unknown = (): V2BackendResult => ({
  kind: "unknown",
  code: "worker_publication_unconfirmed",
  message: "The Worker publication or retirement is not yet confirmed",
});

/**
 * One self-host runtime owner can serve only one Deployment UID per Worker, across every
 * Deployment Form that can own it (WORKER_DEPLOYMENT_SLOT_FORM_URLS), whichever order they
 * were created in. A Form missing from that list would let a second UID in unnoticed.
 */
function deploymentAdmission(input: {
  readonly principal: string;
  readonly space: string;
  readonly resourceUid: string;
  readonly spec: unknown;
}): V2AdmissionPredicate {
  const workerUid = parseWorkerDeploymentSpec(input.spec).worker.resourceUid;
  return {
    // The Host embeds this predicate in its atomic CREATE/UPDATE statement.
    // A deleting or failed Resource still owns its UID until DELETE settles;
    // a same-UID update excludes itself, while a deleted UID can be replaced.
    sql: `NOT EXISTS (SELECT 1 FROM tf_v2_resources other
      WHERE other.form_url IN (${WORKER_DEPLOYMENT_SLOT_FORM_URLS.map(() => "?").join(", ")})
        AND other.principal = ? AND other.space = ?
        AND other.deleted_at IS NULL AND other.uid <> ?
        AND json_extract(other.spec_json, '$.worker.resourceUid') = ?)`,
    params: [
      ...WORKER_DEPLOYMENT_SLOT_FORM_URLS,
      input.principal,
      input.space,
      input.resourceUid,
      workerUid,
    ],
    detail:
      "This self-host Worker already has a WorkerDeployment. Update the existing Deployment or delete it before creating a replacement.",
  };
}

/**
 * Connect the accepted v2 Operation to the UID-owned native runtime owner.
 * No other native sender may be installed for the same Worker UID/target.
 * The caller owns that mapping, durable owner lock, and runtime lifecycle.
 */
type DeploymentFormOptions = {
  readonly targetKey: string;
  readonly publicationState: PublicationState;
  readonly ownerForWorker: (workerUid: string) => Promise<RuntimeOwner> | RuntimeOwner;
  /** A missing reader is refusal, never evidence that no Cron attachment exists. */
  readonly scheduledAttachments: V2ScheduledAttachmentRequirementReader;
};
type DeploymentFormUrl =
  | typeof WORKER_DEPLOYMENT_FORM_URL
  | typeof FORWARD_WORKER_DEPLOYMENT_FORM_URL
  | typeof CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL;

export function createWorkerDeploymentForm(
  options: DeploymentFormOptions,
  forward = false,
): V2Form {
  return deploymentForm(
    options,
    forward ? FORWARD_WORKER_DEPLOYMENT_FORM_URL : WORKER_DEPLOYMENT_FORM_URL,
  );
}

/**
 * Each factory serves exactly one Deployment Form, so the Operation's own Form is compared
 * for exact equality; the Version Forms it may select are decided where the graph is read.
 */
function deploymentForm(options: DeploymentFormOptions, formUrl: DeploymentFormUrl): V2Form {
  if (!options.targetKey) throw new TypeError("targetKey is required");
  if (!options.scheduledAttachments) throw new TypeError("scheduledAttachments is required");
  const forward = formUrl !== WORKER_DEPLOYMENT_FORM_URL;

  async function run(execution: V2Execution): Promise<V2BackendResult> {
    if (
      execution.form !== formUrl ||
      execution.backendId !== WORKER_DEPLOYMENT_BACKEND_ID ||
      execution.targetKey !== options.targetKey ||
      (execution.action !== "create" &&
        execution.action !== "update" &&
        execution.action !== "delete")
    )
      return unknown();

    let spec: ReturnType<typeof parseWorkerDeploymentSpec>;
    try {
      spec = parseWorkerDeploymentSpec(execution.spec);
    } catch {
      return unknown();
    }
    // The resolver checks the exact SQL Operation, lease, backend key, owner,
    // Space, accepted spec, sealed references, and current graph. The returned
    // snapshot is never a caller-provided desired-state authority.
    const before = await options.publicationState.resolve({ execution });
    if (before.kind !== "ready") {
      // WorkerDeployment 0.4.0 must not activate a selection that leaves an
      // attached Endpoint without HTTP. The reader refuses this before any
      // native send could be made for the Operation, so it settles without
      // effect instead of holding the Worker's publication queue.
      if (execution.action !== "delete" && before.code === "fetch_unavailable")
        return {
          kind: "no_effect",
          code: "worker_fetch_handler_missing",
          message:
            "The Worker has a WorkerEndpoint, so every selected Worker Version must declare fetch or serve assets",
        };
      return unknown();
    }
    if (!matchesExecution(before.snapshot, execution, spec)) return unknown();
    if (!(await before.stillCurrent())) return unknown();

    let attachment: Extract<
      Awaited<ReturnType<V2ScheduledAttachmentRequirementReader["requiresScheduledHandler"]>>,
      { kind: "ready" }
    > | null = null;
    if (execution.action !== "delete") {
      const result = await options.scheduledAttachments
        .requiresScheduledHandler({
          workerUid: spec.worker.resourceUid,
          principal: execution.principal,
          space: execution.space,
          targetKey: options.targetKey,
          sourceOperationId: execution.operationId,
          leaseToken: execution.leaseToken,
          backendId: execution.backendId,
          backendKey: execution.backendKey,
        })
        .catch(() => ({ kind: "unknown" as const }));
      if (result.kind !== "ready" || !(await result.stillCurrent().catch(() => false)))
        return unknown();
      attachment = result;
      let missingScheduledHandler = false;
      try {
        missingScheduledHandler =
          result.required &&
          (before.snapshot.deployment?.versions.some(
            (version) =>
              !(
                isForwardFamilyWorkerVersionForm(version.form)
                  ? parseForwardWorkerVersionSpec(version.spec)
                  : parseWorkerVersionSpec(version.spec)
              ).handlers.includes("scheduled"),
          ) ??
            true);
      } catch {
        return unknown();
      }
      if (missingScheduledHandler) {
        if (
          !(await before.stillCurrent().catch(() => false)) ||
          !(await result.stillCurrent().catch(() => false))
        )
          return unknown();
        return {
          kind: "no_effect",
          code: "worker_scheduled_handler_missing",
          message: "Every selected Worker Version must declare the scheduled handler",
        };
      }
    }

    let owner: RuntimeOwner;
    try {
      owner = await options.ownerForWorker(spec.worker.resourceUid);
    } catch {
      return unknown();
    }
    if (
      owner.workerResourceUid !== spec.worker.resourceUid ||
      !(await before.stillCurrent()) ||
      (attachment && !(await attachment.stillCurrent().catch(() => false)))
    )
      return unknown();

    // The owner persists the exact Operation's incarnation before the native
    // send and reconciles its own uncertain state. Reconcile deliberately calls
    // that same owner; it never creates another identity or infers no effect.
    let result: Awaited<ReturnType<RuntimeOwner["execute"]>>;
    try {
      result = await owner.execute(execution);
    } catch {
      return unknown();
    }
    if (result.kind === "abandoned_before_activation") {
      // The owner proved this Operation's only incarnation never served and
      // retired it; nothing it published can still arrive. Settle with no
      // effect so the committed graph keeps serving and a re-apply can retry.
      if (
        result.operationId !== execution.operationId ||
        (execution.action !== "create" && execution.action !== "update") ||
        !(await before.stillCurrent()) ||
        (attachment && !(await attachment.stillCurrent().catch(() => false)))
      )
        return unknown();
      return {
        kind: "no_effect",
        code: "worker_incarnation_retired_before_activation",
        message:
          "This publication's Worker incarnation was retired before it was activated; nothing it published served. Re-apply to retry.",
      };
    }
    if (result.kind !== "confirmed") return unknown();

    // A native acknowledgement is not a Host settlement fence. Re-resolve the
    // entire SQL graph after all owner awaits, including lease expiry. A serving
    // current-operation marker may be used as incumbent only after exact native
    // readback, never as an independent authority for a different Operation.
    const after = await options.publicationState.resolve({
      execution,
      ...(result.identity === null ? {} : { incumbentSourceOperationId: execution.operationId }),
    });
    if (
      after.kind !== "ready" ||
      !matchesExecution(after.snapshot, execution, spec) ||
      !(await before.stillCurrent()) ||
      !(await after.stillCurrent()) ||
      (attachment && !(await attachment.stillCurrent().catch(() => false)))
    )
      return unknown();

    if (execution.action === "delete") {
      // The owner returns null only after admission closure, invocation
      // cancellation, and physical retirement receipts for every incarnation.
      return result.identity === null
        ? {
            kind: "complete",
            observed: { ready: false, active: false, selectedVersions: [] },
            output: {},
          }
        : unknown();
    }
    if (
      result.identity === null ||
      !(await exactV2WorkerPublicationIdentity(
        result.identity,
        after.snapshot,
        execution.operationId,
      )) ||
      !(await after.stillCurrent())
    )
      return unknown();

    return {
      kind: "complete",
      observed: {
        ready: true,
        active: true,
        selectedVersions: spec.versions.map(({ workerVersion, weight }) => ({
          resourceUid: workerVersion.resourceUid,
          weight,
        })),
      },
      output: {},
    };
  }

  return {
    validateCreate(spec) {
      try {
        parseWorkerDeploymentSpec(spec);
      } catch (error) {
        if (error instanceof WorkerFormValidationError) throw new TakoformV2Error(error.code, 422);
        throw error;
      }
    },
    validateUpdate(previousSpec, spec) {
      try {
        validateWorkerDeploymentUpdate(previousSpec, spec);
      } catch (error) {
        if (error instanceof WorkerFormValidationError) throw new TakoformV2Error(error.code, 422);
        throw error;
      }
    },
    async prepareAdmission(input) {
      try {
        const admission = deploymentAdmission(input);
        if (formUrl === CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL)
          return await prepareContainerConsumerWorkerDeploymentReferences(input, admission);
        return forward
          ? await prepareForwardWorkerDeploymentReferences(input, admission)
          : admission;
      } catch (error) {
        if (error instanceof WorkerFormValidationError) throw new TakoformV2Error(error.code, 422);
        throw error;
      }
    },
    references(spec) {
      try {
        if (formUrl === CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL)
          return fixedReferencesForContainerConsumerWorkerDeployment(
            parseContainerConsumerWorkerDeploymentSpec(spec),
          );
        return forward
          ? fixedReferencesForForwardWorkerDeployment(parseForwardWorkerDeploymentSpec(spec))
          : referencesForWorkerDeployment(parseWorkerDeploymentSpec(spec));
      } catch (error) {
        if (error instanceof WorkerFormValidationError) throw new TakoformV2Error(error.code, 422);
        throw error;
      }
    },
    rejectDeleteWhileReferenced: true,
    backend: {
      id: WORKER_DEPLOYMENT_BACKEND_ID,
      targetKey: options.targetKey,
      execute: run,
      reconcile: run,
    },
  };
}

function matchesExecution(
  snapshot: V2WorkerPublicationSnapshot,
  execution: V2Execution,
  spec: ReturnType<typeof parseWorkerDeploymentSpec>,
): boolean {
  if (
    snapshot.sourceOperationId !== execution.operationId ||
    snapshot.worker.uid !== spec.worker.resourceUid ||
    snapshot.worker.principal !== execution.principal ||
    snapshot.worker.space !== execution.space
  )
    return false;
  if (execution.action === "delete") return snapshot.deployment === null;
  const deployment = snapshot.deployment;
  return (
    deployment !== null &&
    deployment.uid === execution.resourceUid &&
    deployment.generation === execution.generation &&
    canonicalJson(deployment.spec) === canonicalJson(spec) &&
    canonicalJson(deployment.versions.map(({ uid, weight }) => ({ uid, weight }))) ===
      canonicalJson(
        spec.versions.map(({ workerVersion, weight }) => ({
          uid: workerVersion.resourceUid,
          weight,
        })),
      )
  );
}

/** Compare one native receipt with the complete SQL-resolved Worker graph. */
export async function exactV2WorkerPublicationIdentity(
  identity: WorkerdPublicationIdentity,
  snapshot: V2WorkerPublicationSnapshot,
  operationId: string,
): Promise<boolean> {
  if (!snapshot.deployment) return false;
  const versions = [];
  for (const version of snapshot.deployment.versions) {
    const digest = await bytesDigest(
      new TextEncoder().encode(`${version.uid}\u0000${version.generation}`),
    );
    versions.push({
      versionId: `v2-${digest.slice("sha256:".length)}`,
      workerVersionUid: version.uid,
      weight: version.weight,
    });
  }
  const expected: WorkerdPublicationIdentity = {
    generation: `takoserver-v2-operation:${operationId}`,
    workerResourceUid: snapshot.worker.uid,
    hostnames: snapshot.endpoint ? [snapshot.endpoint.output.hostname] : [],
    versions,
  };
  return canonicalJson(identity) === canonicalJson(expected);
}

type FamilyDeploymentOptions =
  | { readonly targetKey: string }
  | (Omit<Parameters<typeof createWorkerDeploymentForm>[0], "publicationState"> & {
      readonly publicationState: PublicationState & {
        resolveForward(input: {
          execution: V2Execution;
          incumbentSourceOperationId?: string;
        }): Promise<V2WorkerPublicationResolution>;
        resolveForDeploymentForm?: (formUrl: string) => PublicationState["resolve"];
      };
    });

/** Exact forward admission; no legacy runtime fallback or default registration. */
export function createForwardWorkerDeploymentForm(options: FamilyDeploymentOptions): V2Form {
  return familyDeploymentForm(options, FORWARD_WORKER_DEPLOYMENT_FORM_URL);
}

/**
 * WorkerDeployment 0.7.0: the 0.6.0 execution ABI over the closed 0.5.0 / 0.7.0 / 0.8.0
 * Version set. A separate identity, so an accepted 0.6.0 Deployment is never reinterpreted.
 */
export function createContainerConsumerWorkerDeploymentForm(
  options: FamilyDeploymentOptions,
): V2Form {
  return familyDeploymentForm(options, CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL);
}

function familyDeploymentForm(
  options: FamilyDeploymentOptions,
  formUrl:
    | typeof FORWARD_WORKER_DEPLOYMENT_FORM_URL
    | typeof CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL,
): V2Form {
  if (!options.targetKey) throw new TypeError("targetKey is required");
  if ("publicationState" in options) {
    const resolve =
      options.publicationState.resolveForDeploymentForm?.(formUrl) ??
      options.publicationState.resolveForward.bind(options.publicationState);
    return deploymentForm(
      {
        ...options,
        publicationState: { resolve },
      },
      formUrl,
    );
  }
  const consumer = formUrl === CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL;
  const unavailable = async (execution: V2Execution): Promise<V2BackendResult> => ({
    kind: "unknown",
    code:
      execution.form === formUrl &&
      execution.targetKey === options.targetKey &&
      execution.backendId === WORKER_DEPLOYMENT_BACKEND_ID
        ? "worker_forward_materializer_unavailable"
        : "worker_forward_identity_unavailable",
    message: "The forward Worker materializer is unavailable",
  });
  return {
    validateCreate(spec) {
      try {
        (consumer ? parseContainerConsumerWorkerDeploymentSpec : parseForwardWorkerDeploymentSpec)(
          spec,
        );
      } catch (error) {
        if (error instanceof WorkerFormValidationError) throw new TakoformV2Error(error.code, 422);
        throw error;
      }
    },
    validateUpdate(previous, spec) {
      try {
        (consumer
          ? validateContainerConsumerWorkerDeploymentUpdate
          : validateForwardWorkerDeploymentUpdate)(previous, spec);
      } catch (error) {
        if (error instanceof WorkerFormValidationError) throw new TakoformV2Error(error.code, 422);
        throw error;
      }
    },
    references(spec) {
      return consumer
        ? fixedReferencesForContainerConsumerWorkerDeployment(
            parseContainerConsumerWorkerDeploymentSpec(spec),
          )
        : fixedReferencesForForwardWorkerDeployment(parseForwardWorkerDeploymentSpec(spec));
    },
    prepareAdmission(input) {
      const admission = deploymentAdmission(input);
      return consumer
        ? prepareContainerConsumerWorkerDeploymentReferences(input, admission)
        : prepareForwardWorkerDeploymentReferences(input, admission);
    },
    rejectDeleteWhileReferenced: true,
    backend: {
      id: WORKER_DEPLOYMENT_BACKEND_ID,
      targetKey: options.targetKey,
      execute: unavailable,
      reconcile: unavailable,
    },
  };
}
