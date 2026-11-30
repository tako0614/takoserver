import type { Clock, Sql } from "../ports.ts";
import type { V2OperatorFormFactory } from "../takoform-v2/application.ts";
import type { createStaticAssetBundleCustody } from "../takoform-v2/forms/static-asset-bundle-backend.ts";
import type { createWorkerBundleCustody } from "../takoform-v2/forms/worker-bundle-backend.ts";
import type { WorkerCronTriggerTickResult } from "../takoform-v2/worker-cron-trigger-scheduler.ts";
import type { createInternalV2WorkerVersionForm } from "../takoform-v2/worker-lifecycle-backend.ts";
import type { createWorkerdWorkerModuleInspector } from "../workerd-worker-module-inspector.ts";
import type {
  OpenWorkerdWorkerRuntimeOwnerOptions,
  WorkerdWorkerRuntimeOwner,
} from "../workerd-worker-runtime-owner.ts";
import type { WorkflowRuntime } from "../workflow/workflow-execution.ts";

type ActorOwnerForward = NonNullable<OpenWorkerdWorkerRuntimeOwnerOptions["v2ActorForward"]>;
type ActorOwnerSource = Parameters<ActorOwnerForward["openIncarnation"]>[0];
type ActorOwnerIncarnation = ReturnType<ActorOwnerForward["openIncarnation"]>;
type ActorOwnerRetirement = NonNullable<OpenWorkerdWorkerRuntimeOwnerOptions["v2ActorRetirement"]>;
type WorkflowOwnerForward = NonNullable<OpenWorkerdWorkerRuntimeOwnerOptions["v2WorkflowForward"]>;
export type WorkflowRunOnce = WorkflowRuntime["runOne"];
export type WorkflowDuePoll = {
  readonly examined: number;
  readonly selected: number;
  readonly outcomes: readonly Awaited<ReturnType<WorkflowRunOnce>>[];
};

/** Trusted app-layer boot; portable Worker composition only attaches its explicit ports. */
export interface SelfhostV2ActorBootPort {
  /** Exact accepted-source withdrawal; no matching Actor child is a no-op. */
  quiesceIncarnation: ActorOwnerRetirement["quiesceIncarnation"];
  prepare(input: {
    readonly sql: Sql;
    readonly targetKey: string;
    readonly bundleCustody: NonNullable<ReturnType<typeof createWorkerBundleCustody>>;
    readonly inspector: ReturnType<typeof createWorkerdWorkerModuleInspector>;
    readonly ownerForWorker: (uid: string) => Promise<WorkerdWorkerRuntimeOwner | null>;
    /** One global gate for all restored Actor brokers; false until every proof completes. */
    readonly actorInvocationReady: () => boolean;
  }): {
    readonly namespaceForm: ReturnType<V2OperatorFormFactory>[string];
    readonly bindingAuthority: NonNullable<
      Parameters<typeof createInternalV2WorkerVersionForm>[0]["v2ActorBinding"]
    >;
    readonly forwardBoot: {
      openIncarnation(
        identity: ActorOwnerSource & { readonly principal: string; readonly space: string },
      ): ActorOwnerIncarnation;
    };
  };
}

/** The Workflow Host and its forward broker share this composition's accepted SQL graph. */
export interface SelfhostV2WorkflowBootPort {
  prepare(input: {
    readonly sql: Sql;
    readonly clock: Clock;
    readonly targetKey: string;
    readonly workerdBinary: string;
    readonly bundleCustody: NonNullable<ReturnType<typeof createWorkerBundleCustody>>;
    readonly assetCustody?: NonNullable<ReturnType<typeof createStaticAssetBundleCustody>>;
    readonly inspector: ReturnType<typeof createWorkerdWorkerModuleInspector>;
    readonly ownerForWorker: (uid: string) => Promise<WorkerdWorkerRuntimeOwner | null>;
  }): {
    readonly workflowForm: ReturnType<V2OperatorFormFactory>[string];
    readonly bindingAuthority: NonNullable<
      Parameters<typeof createInternalV2WorkerVersionForm>[0]["v2WorkflowBinding"]
    >;
    readonly forwardBoot: WorkflowOwnerForward;
    /** Bounded, exact-v2-target due poll; the runtime owns final execution authority. */
    pollWorkflowDue(): Promise<WorkflowDuePoll>;
    /** One trusted execution call; the runtime retains SQL/native claim authority. */
    readonly runWorkflowOnce: WorkflowRunOnce;
    /** Stop guarded Workflow children and release selected owner leases before owner suspension. */
    close(): Promise<void>;
  };
}

/** The entry scheduler observes only these two factory operations. */
export interface SelfhostV2DuePollPort {
  pollScheduledDue(): Promise<WorkerCronTriggerTickResult>;
  pollWorkflowDue(): Promise<WorkflowDuePoll>;
}
