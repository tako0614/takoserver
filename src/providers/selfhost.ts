import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, constants as fsConstants, lstatSync } from "node:fs";
import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseActorAbiRef } from "../actor-abi-ref.ts";
import { parseWorkerCron } from "../cron.ts";
import { bytesDigest, canonicalJson } from "../json.ts";
import type { JsonObject, JsonValue } from "../ports.ts";
import {
  type ApplyInput,
  failed,
  failedWithoutProviderMutation,
  PROVIDER_READBACK_API_VERSION,
  type Provider,
  type ProviderExecutionAuthority,
  type ProviderNativeAbsence,
  type ProviderNativeAbsenceUnknownReason,
  type ProviderNativeReadbackAuthority,
  type ProviderNativeReadbackDescriptor,
  type ProviderNativeReadbackInput,
  type ProviderOffering,
  type ProviderReadAuthorityTarget,
  ProviderReadbackDescriptorError,
  type ProviderRelation,
  type ProviderRuntimeBinding,
  type ProviderSqliteMigration,
  type ProviderSqliteMigrationIdentity,
  type ProviderSqliteMigrationReadTarget,
  type ProviderSqliteMigrationTarget,
  type ProviderTicket,
  type ProviderValue,
  type ResourceIdentity,
  succeeded,
} from "../provider-port.ts";
import {
  MAX_PROVIDER_RUNTIME_INPUT_BINDINGS,
  type ProviderRuntimeInputDispatchedLease,
  type ProviderRuntimeInputLease,
  type ProviderRuntimeInputLeasePort,
  type ProviderRuntimeInputPublicApply,
  type ProviderRuntimeInputRecoveryLease,
  type ProviderRuntimeInputTarget,
} from "../provider-runtime-input-port.ts";
import {
  canonicalWorkerEndpointOrigin,
  derivedProviderResourceIncarnationName,
  derivedProviderResourceName,
} from "../provider-worker-endpoint-origin.ts";
import {
  createSelfhostActorClassRuntime,
  selfhostActorExpectedGraph,
} from "../selfhost-actor-class-runtime.ts";
import {
  canonicalSelfhostWeightedVersions,
  persistedSelfhostWeightedDeployment,
  randomSelfhostDeploymentBasisPoint,
  type SelfhostWeightedDeployment,
  type SelfhostWeightedVersion,
  selectSelfhostWeightedVersion,
} from "../selfhost-weighted-deployment.ts";
import {
  TAKOFORM_MAXIMUM_FILE_BUNDLE_FILES,
  TAKOFORM_MAXIMUM_WORKER_BUNDLE_BYTES,
} from "../takoform/limits.ts";
import {
  parseVectorIndexConfig,
  type VectorIndexConfig,
  VectorIndexInvalidSpecError,
} from "../vector-index-codec.ts";
import {
  type VectorIndexIndex,
  type VectorIndexScope,
  type VectorIndexStore,
  VectorIndexStoreError,
} from "../vector-index-store.ts";
import type {
  ActorResourceGraph,
  ProviderWorkerClassRuntime,
  WorkerClassBindingSelection,
  WorkerClassInspectionVerdict,
  WorkerClassRuntimeContract,
  WorkflowResourceGraph,
} from "../worker-class-runtime-port.ts";
import { internalHostname } from "../workerd-routing.ts";
import {
  readWorkerdActiveDeployment,
  type WorkerdActiveDeployment,
  type WorkerdDeploymentPublication,
  type WorkerdDeploymentVariant,
  type WorkerdModuleMediaType,
  type WorkerdRuntime,
  type WorkerdSite,
} from "../workerd-runtime.ts";
import { compileWorkerdVersionGraph } from "../workerd-version-graph.ts";
import {
  createSelfhostContainerEndpointLifecycle,
  LOCAL_CONTAINER_ENDPOINT_FORM,
  parseSelfhostContainerEndpointNativeId,
  type SelfhostContainerEndpointIngressCapability,
} from "./selfhost-container-endpoint.ts";
import {
  createSelfhostContainerLifecycle,
  type SelfhostContainerCapability,
  selfhostContainerNativeIdentity,
} from "./selfhost-container-lifecycle.ts";
import { SELFHOST_WORKER_EDGE_QUEUE_BINDING_KIND } from "./selfhost-events.ts";
import {
  SELFHOST_EDGE_OBJECTS_BINDING_REF,
  SELFHOST_OBJECT_BUCKET_ID,
  selfhostEdgeObjectsMaterial,
  selfhostObjectBucketNativeId,
} from "./selfhost-runtime-bindings.ts";
import {
  createSelfhostScriptStateStore,
  isSelfhostPortableQueueName,
  type SelfhostCronOwner,
  type SelfhostQueueConsumerAttachment,
  type SelfhostQueueTarget,
  type SelfhostScriptState,
  type SelfhostScriptStateSnapshot,
  SelfhostScriptStateStoreError,
} from "./selfhost-script-state.ts";
import {
  createSelfhostStandardServices,
  SelfhostStandardServiceError,
  type SelfhostStandardServiceIntegration,
  sameSelfhostStandardServiceDeclaration,
} from "./selfhost-standard-services.ts";
import {
  createSelfhostVersionBindingStore,
  deriveSelfhostActorForwardToken,
  deriveSelfhostWorkflowBindingToken,
  normalizeSelfhostVersionBindingSet,
  normalizeWorkflowBindings,
  SELFHOST_WORKER_HANDLER_NAMES,
  type SelfhostRuntimeInputMarker,
  type SelfhostRuntimeInputMarkerIdentity,
  type SelfhostVersionActorBinding,
  type SelfhostVersionBinding,
  type SelfhostVersionBindingSet,
  SelfhostVersionBindingStoreError,
  type SelfhostVersionDataBinding,
  type SelfhostVersionQueueSettings,
  type SelfhostVersionServiceBinding,
  type SelfhostVersionWorkflowBinding,
  type SelfhostWorkerHandlerName,
  type StoredSelfhostVersionBindings,
} from "./selfhost-version-bindings.ts";
import {
  createSelfhostVersionMaterializer,
  type PreparedSelfhostVersionMaterialization,
  SELFHOST_ASSET_STORAGE_LAYOUT,
  SelfhostVersionMaterializationError,
  type SelfhostVersionMaterializationRequest,
  sameSelfhostVersionSnapshot,
} from "./selfhost-version-materialization.ts";
import {
  SELFHOST_WORKER_EDGE_KV_BINDING_KIND,
  SELFHOST_WORKER_EDGE_OBJECTS_BINDING_KIND,
  SELFHOST_WORKER_EDGE_SQL_BINDING_KIND,
  SELFHOST_WORKER_EDGE_VECTOR_BINDING_KIND,
  SELFHOST_WORKER_INTERNAL_BINDING_PREFIX,
  SELFHOST_WORKER_READINESS_HEADER,
  SELFHOST_WORKER_READINESS_PATH,
  SELFHOST_WORKER_READINESS_PROTOCOL,
  selfhostReadinessAnswer,
  selfhostReadinessFailureMessage,
} from "./selfhost-worker-wrapper.ts";
import { assertSafeMigrationSql } from "./sqlite-migration-policy.ts";
import type { WorkerActorClassExpectedGraph } from "./worker-module-semantic-inspection.ts";

/**
 * Provisioning the released Takoform Edge Family on the machine this runs on.
 *
 * One provider, deliberately. A Worker Version that binds a KV namespace and a
 * bucket inherits the provider installation of every relation it pins, and the
 * driver refuses to bridge two installations — so a machine that sold its
 * buckets from one provider and its workers from another could never accept a
 * worker that uses both. Everything a self-hosted deployment executes locally
 * therefore lives behind this one id.
 *
 * What each Form honestly is here:
 *
 * - **EdgeKVNamespace / AtLeastOnceQueue** are namespaces. The data planes key
 *   their contents by resource uid, so creating one is agreeing that a name
 *   exists — the same promise Cloudflare charges per bucket for, with less
 *   machinery. The retained v1beta1 **ObjectBucket** is the same shape, kept
 *   only so already-recorded Deployments can be observed and deleted.
 * - The current **ObjectBucket** is a real store now. Its native name is derived
 *   from the Resource INCARNATION rather than its address alone, for the reason
 *   a KV namespace already is: a customer who destroys a bucket and declares
 *   one with the same name has asked for an empty bucket. Its bytes live under
 *   the data root, its metadata in the control database, and a `bucketBindings`
 *   declaration reaches it as the exact `edge.objects` facade (ADR 0007). A
 *   delete refuses a bucket that still holds anything: emptying a customer's
 *   storage is not something a lifecycle delete may decide, and the Form
 *   declares no field that would ask for it.
 * - **SQLiteDatabase** is a file under the data root. It appears when
 *   something writes to it, and the migration ledger below executes real SQL
 *   against it.
 * - **ModuleWorker / WorkerVersion / WorkerDeployment / WorkerEndpoint /
 *   WorkerCustomDomain** are executed for real: a version materializes its
 *   committed bundle to disk, one Deployment publishes its complete canonical
 *   weighted graph into the workerd runtime, and the endpoint and domain
 *   attachments decide which hostnames route to its one logical router.
 *   Private Versions never acquire routes or service-binding identity.
 * - **WorkerCronTrigger / QueueConsumer** are executed when this deployment
 *   composed a pump and a scheduler, and recorded honestly when it did not. An
 *   attachment writes itself into the script's own durable state and
 *   republishes, which is what puts the event gate in front of the Worker;
 *   `delivering` and `scheduled` say `true` only when something on this machine
 *   actually moves the message or fires the minute.
 *
 * A version's `vars` are projected into the workerd configuration as ordinary
 * environment bindings, kept in a `0600` record beside — never inside — the
 * immutable version directory, whose digest means "the bytes the tenant
 * committed" and must not move because a variable did.
 *
 * `requiredSensitiveVars` travel the same last mile, because workerd has no
 * separate notion of a secret: what makes them sensitive here is the file mode
 * and the rule that no value reaches an observation, an output, a native id, or
 * a log line. They arrive through the one-shot lease port, which this provider
 * only has when the operator configured a seal key ring — so a machine with
 * nowhere to keep a secret at rest advertises no capability and the declaration
 * is refused at admission rather than half-executed.
 */

const MAX_WORKER_VERSION_VARS = 64;
const WORKER_VERSION_VAR_NAME = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/u;
/** The Form's own grammar and ceiling for a `kvBindings`/`sqliteBindings` name. */
const MAX_WORKER_VERSION_DATA_BINDINGS = 64;
const DATA_BINDING_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
const RESOURCE_UID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,254}$/u;
/** Bounded owner entries fit the script-state file and legacy Cron projection. */
export const MAX_SELFHOST_CRON_OWNERS = 64;
const VECTOR_NATIVE_PREFIX = "selfhost-vector";
const VECTOR_NATIVE_SEGMENT = /^tvi-[0-9a-f]{64}$/u;
/** Exact candidate Binding accepted by the forward WorkerVersion Form. */
const SELFHOST_VECTOR_BINDING_REF = Object.freeze({
  apiVersion: "bindings.takoform.com/v1alpha2",
  name: "module-worker.edge-vector",
  version: "1.0.0",
  schemaDigest: "sha256:bc367a665405e405ac99091fb7f1908a382123d63c4acbd807de97c10184a809",
});
/** Exact candidate Interface the VectorIndex Offering must provide. */
const SELFHOST_VECTOR_INTERFACE_REF = Object.freeze({
  apiVersion: "interfaces.takoform.com/v1alpha1",
  name: "edge.vector",
  version: "0.1.0",
  schemaDigest: "sha256:6df8b7680b0ff278cb8fcb6f56c602ec5d6bb9b4ec115a6172e70e6b54d6cada",
});
const SELFHOST_SERVICE_BINDING_REF = Object.freeze({
  apiVersion: "bindings.takoform.com/v1alpha2",
  name: "module-worker.service",
  version: "1.0.0",
  schemaDigest: "sha256:79c3a23e506ffc4607ea2921e3dbe76c7d44b20c76e6181e65c611239b9c51aa",
});
export const SELFHOST_ACTOR_BINDING_REF = Object.freeze({
  apiVersion: "bindings.takoform.com/v1alpha2",
  name: "module-worker.actor",
  version: "1.0.0",
  schemaDigest: "sha256:51f447536158b393b0afb61850d69567db8de91e3a82fa9b9ebc5ab6f87f2c5d",
});
const SELFHOST_ACTOR_INTERFACE_REF = Object.freeze({
  apiVersion: "interfaces.takoform.com/v1alpha1",
  name: "worker.actor",
  version: "1.0.0",
  schemaDigest: "sha256:f5428fb587de80261dd7363dc5b8a3f4aab7e469fa1b5fce8441ad9acbec8218",
});
export const SELFHOST_WORKFLOW_VERSION_FORM_REF = Object.freeze({
  apiVersion: "edge.forms.takoform.com",
  kind: "WorkerVersion",
  definitionVersion: "0.4.0",
  schemaDigest: "sha256:9d2dd1cc902105ff979f7949bc08febfe85f519421e04875bc46b4f59a410c71",
});
export const SELFHOST_WORKFLOW_WORKER_FORM_REF = Object.freeze({
  apiVersion: "edge.forms.takoform.com",
  kind: "ModuleWorker",
  definitionVersion: "0.2.0",
  schemaDigest: "sha256:e3cd4e8c18b9511286e5b5f824c4eaf1bdac7d78fc8d20a87c9cbe4cb6f2255c",
});
const SELFHOST_WORKFLOW_FORM_REF = Object.freeze({
  apiVersion: "edge.forms.takoform.com",
  kind: "DurableWorkflow",
  definitionVersion: "0.2.0",
  schemaDigest: "sha256:21b0c5cfd9722d58ca669297cf856120cf8443aa8f653a36f13d452ddf8e5585",
});
const SELFHOST_WORKFLOW_BINDING_REF = Object.freeze({
  apiVersion: "bindings.takoform.com/v1alpha2",
  name: "module-worker.workflow",
  version: "3.0.0",
  schemaDigest: "sha256:2b8df3ba036b2781ee3ea8af6603b3de5f09226f4eb1f3385565211cdacc854b",
});
const SELFHOST_WORKFLOW_RUNTIME_REF = Object.freeze({
  apiVersion: "interfaces.takoform.com/v1alpha1",
  name: "worker.workflow",
  version: "3.0.0",
  schemaDigest: "sha256:2584721b4bc9f5feef94b272337c348fb67130de57317afaf84aa7ca55246f69",
});
const SQLITE_MIGRATION_LEDGER = "_takoform_sqlite_migrations";
/**
 * How long a ledger statement waits for a tenant's lock, in milliseconds.
 *
 * Kept in step with the data plane's own `busy_timeout` by value: both open the
 * same file, and one of them failing instantly while the other waits is how a
 * migration reports a conflict that was never real.
 */
const SQLITE_LOCK_WAIT_MS = 5_000;
/**
 * How long a publication waits for the runtime to confirm it is the one served,
 * with nothing moving.
 *
 * Long enough for workerd to notice a rewritten configuration and reload on it,
 * short enough that an apply is still an apply. It is measured from the last
 * time the runtime answered with a *different* publication than it had before:
 * a runtime that is still working through configurations is making progress,
 * and a fixed budget spent waiting for one that is stuck is the honest bound.
 * Reaching the end of it is a refusal, not a pass.
 */
const READINESS_IDLE_DEADLINE_MILLIS = 5_000;
/**
 * The end of the wait however much progress the runtime keeps making.
 *
 * The idle bound above is the one that normally fires. This exists so a runtime
 * that never settles cannot hold an apply open forever.
 */
const READINESS_CEILING_MILLIS = 60_000;
const SQLITE_MIGRATION_LEDGER_DDL = `CREATE TABLE IF NOT EXISTS ${SQLITE_MIGRATION_LEDGER} (
  sequence INTEGER PRIMARY KEY NOT NULL CHECK (sequence > 0),
  path TEXT NOT NULL UNIQUE CHECK (length(path) BETWEEN 1 AND 255),
  digest TEXT NOT NULL CHECK (
    substr(digest, 1, 7) = 'sha256:' AND length(digest) = 71 AND
    substr(digest, 8) NOT GLOB '*[^0-9a-f]*'
  )
)`;

export interface SelfhostArtifacts {
  /** The committed manifest a tenant holds, or null if it holds none. */
  manifest(
    tenantRef: string,
    digest: string,
  ): Promise<{
    readonly kind: string;
    readonly mainModule?: string;
    readonly modules?: readonly {
      readonly name: string;
      readonly mediaType?: string;
      readonly digest: string;
    }[];
    readonly files?: readonly {
      readonly path: string;
      readonly mediaType?: string;
      readonly digest: string;
    }[];
  } | null>;
  blob(digest: string): Promise<Uint8Array | null>;
}

export interface SelfhostProviderOptions {
  readonly id?: string;
  readonly offerings: readonly ProviderOffering[];
  /** Exact displaced current Forms; recorded Deployment recovery only. */
  readonly recoveryOfferings?: readonly ProviderOffering[];
  /** Domain-selected forward Actor technical tuple, when composed. */
  readonly actorClassRuntime?: {
    readonly providerInstallationRef: string;
    /** Domain-selected technical tuple; publisher closure is checked by composition. */
    readonly binding: WorkerClassBindingSelection;
    readonly contracts: readonly WorkerClassRuntimeContract[];
    inspect(
      input: Parameters<ProviderWorkerClassRuntime["inspect"]>[0],
      expectedGraph: WorkerActorClassExpectedGraph,
    ): Promise<WorkerClassInspectionVerdict>;
  };
  /** The existing Host-owned Actor namespace registration lifecycle, if composed. */
  readonly actorNamespace?: {
    readCurrentGraph(
      scope: {
        readonly tenantId: string;
        readonly namespaceResourceUid: string;
      },
      signal: AbortSignal,
    ): Promise<ActorResourceGraph | null>;
    registerNamespace(scope: {
      readonly tenantId: string;
      readonly namespaceResourceUid: string;
    }): Promise<void>;
    hasNamespace(scope: {
      readonly tenantId: string;
      readonly namespaceResourceUid: string;
    }): Promise<boolean>;
    namespaceAbsent(scope: {
      readonly tenantId: string;
      readonly namespaceResourceUid: string;
    }): Promise<boolean>;
    forgetNamespace(scope: {
      readonly tenantId: string;
      readonly namespaceResourceUid: string;
    }): Promise<void>;
  };
  /** Optional factual graph and canonical Deployment authority for unpublished Workflow V10. */
  readonly workflowVersionAuthority?: {
    readCurrentGraph(
      scope: { readonly tenantId: string; readonly workflowResourceUid: string },
      signal: AbortSignal,
    ): Promise<WorkflowResourceGraph | null>;
    readVersionDeployment(scope: {
      readonly tenantId: string;
      readonly workerVersionResourceUid: string;
    }): Promise<{
      readonly tenantId: string;
      readonly resourceUid: string;
      readonly state: string;
      readonly providerPackRef: string;
      readonly providerInstallationRef: string;
      readonly nativeId: string;
      readonly observed: JsonObject;
    } | null>;
  };
  /** Explicit native runtime for an independently installed Container Form. */
  readonly container?: SelfhostContainerCapability;
  /** Local unpublished Endpoint attachment; no route exists outside committed Host state. */
  readonly containerEndpointIngress?: SelfhostContainerEndpointIngressCapability;
  /** Explicit, host-private VectorIndex SQL lifecycle service. */
  readonly vectorIndexStore?: VectorIndexStore;
  /** Exact technical relation authorities for post-delete native readback. */
  readonly nativeReadbackAuthorities?: readonly ProviderNativeReadbackAuthority[];
  /**
   * Complete canonical projection used once to qualify legacy Cron state.
   * The callback is not a mutation hook: provider state remains the durable
   * owner projection after qualification.
   */
  readonly listCronOwners?: (input: {
    readonly tenantRef: string;
    readonly space: string;
    readonly workerResourceUid: string;
    readonly form: ProviderOffering["form"];
    readonly limit: number;
  }) => Promise<
    | {
        readonly complete: true;
        readonly owners: readonly { readonly resourceUid: string; readonly cron: string }[];
      }
    | { readonly complete: false }
  >;
  /** Where databases, materialized versions, and script state live. */
  readonly dataRoot: string;
  /**
   * The data root exactly as configured, when it differs from `dataRoot`.
   *
   * A SQLiteDatabase records `outputs.path` from this string and later
   * recognizes its own record by an exact comparison, so Resources created
   * under a relative (`.takoserver`) or symlinked setting keep matching after
   * the entry resolves `dataRoot` to an absolute canonical directory. Only that
   * record uses it; every filesystem operation uses `dataRoot`.
   */
  readonly recordedDataRoot?: string;
  /** The runtime deployments publish into. */
  readonly runtime: WorkerdRuntime;
  readonly artifacts: SelfhostArtifacts;
  /**
   * Suffix of the host-assigned Worker endpoint address
   * (`<script>.<suffix>`). `localhost` by default, because that is the one
   * name a self-hosted machine can honestly promise resolves to itself.
   */
  readonly workerEndpointSuffix?: string;
  /**
   * Scheme of that address, which is a fact about the socket rather than a
   * preference.
   *
   * `https` only where this machine's workerd socket terminates TLS with an
   * operator-configured certificate. Without one the socket speaks plain HTTP,
   * and the Host must publish `http://`: an `https://` endpoint nothing answers
   * on is worse than an honest `http://` one, and the Worker behind it pins the
   * origin its own requests arrive under either way.
   */
  readonly workerEndpointScheme?: "https" | "http";
  /**
   * Port of that address, which is a fact about the socket for the same reason.
   *
   * The workerd socket this machine serves Workers on. Absent, or the scheme's
   * own default, publishes a portless address — which is what a deployment
   * behind an ordinary 443 front end wants. Anything else is carried into the
   * published origin, because a Worker that derives its identity from the
   * request URL sees `…:28988` and would otherwise disagree with the address
   * its own Host advertised.
   */
  readonly workerEndpointPort?: number;
  /** Hostname suffixes custom domains may claim. Empty means any. */
  readonly suffixes?: readonly string[];
  /**
   * The one value-bearing seam for `requiredSensitiveVars`.
   *
   * Absent is a real answer, and the fail-closed one: an operator who has not
   * configured a seal key ring has nowhere to keep a secret at rest, so this
   * provider advertises no runtime-input capability and admission refuses the
   * declaration with `unsupported_capability` before any mutation happens.
   */
  readonly runtimeInputs?: ProviderRuntimeInputLeasePort;
  /** Explicit operator integrations only; none are bundled or enabled by default. */
  readonly standardServiceIntegrations?: readonly SelfhostStandardServiceIntegration[];
  /**
   * Loopback address of this Host's KV and SQL data planes.
   *
   * Absent is a real answer and the fail-closed one. A `kvBindings` or
   * `sqliteBindings` declaration is refused at apply on a deployment that
   * serves no plane, rather than published into a Worker whose `env.KV` would
   * throw on the first request — a broken facade is worse than a refusal,
   * because the refusal names the machine's missing half and the facade does
   * not.
   */
  readonly dataPlaneAddress?: string;
  /**
   * The housekeeping half of the data planes, when this deployment serves them.
   *
   * A lifecycle delete is the only thing that knows a namespace or a database
   * has stopped meaning what it meant, and the planes are the only thing
   * holding the rows and the open handle. Absent means this provider does not
   * serve storage, and there is nothing to reclaim.
   */
  readonly dataPlaneMaintenance?: SelfhostDataPlaneMaintenance;
  /**
   * The pump and the scheduler, when this deployment runs them.
   *
   * Absent is a real answer and the honest one: a Consumer or a Trigger is
   * still recorded and still republished — the declaration is desired state
   * either way — but the ticket says `delivering: false` and
   * `scheduled: false`, because nothing on this machine moves the message or
   * fires the minute. Saying otherwise would make a Host's own observation the
   * thing that lies.
   */
  readonly events?: SelfhostEventRuntime;
}

/**
 * The housekeeping a queue and a schedule need from whatever runs them.
 *
 * Declared here rather than imported, because the pump and the scheduler are
 * composed above this provider and this provider must not depend on them.
 */
export interface SelfhostEventRuntime {
  /** Forgets the next-fire state of one script's triggers, or of one trigger. */
  forgetSchedules(script: string, cron?: string): Promise<void>;
}

/**
 * What a Resource lifecycle asks of the running planes.
 *
 * Declared here rather than imported, because the planes are composed above
 * this provider and this provider must not depend on them.
 */
export interface SelfhostDataPlaneMaintenance {
  /** Drops every stored entry of one KV namespace. */
  deleteKvNamespace(namespaceId: string): Promise<void>;
  /**
   * Drops every stored message of one queue, when the queue stops existing.
   *
   * Here rather than on the event runtime because a queue's messages are
   * storage: they are accepted by this plane and they stop existing with the
   * Resource, whether or not this deployment happens to run a pump.
   */
  deleteQueue(queueId: string): Promise<void>;
  /** Closes and removes one exact SQLite database incarnation and its sidecars. */
  deleteDatabase(name: string): void;
  /**
   * What one bucket still holds.
   *
   * Read-only, and the one question a lifecycle delete has to ask before it
   * removes a bucket: this Host does not destroy objects a customer never
   * asked it to, so a bucket that still holds any is refused rather than
   * emptied. An unfinished multipart upload is counted here but is not one of
   * those objects — see `deleteObjectBucket`.
   */
  objectBucketOccupancy(bucketId: string): Promise<{
    readonly objects: number;
    readonly uploads: number;
  }>;
  /** Drops every row and every file of one bucket incarnation. */
  deleteObjectBucket(bucketId: string): Promise<void>;
  /** Reclaims expired KV rows, bounded, for the maintenance tick. */
  sweepExpiredKv(limit?: number): Promise<number>;
  /** Reclaims multipart uploads past their lifetime, bounded, on the same tick. */
  sweepExpiredObjectUploads(limit?: number): Promise<number>;
  /** Reclaims object files no row names, bounded, on the same tick. */
  reconcileOrphanObjectFiles(limit?: number): Promise<number>;
}

/** Where this machine keeps one SQLite database. */
export function selfhostDatabasePath(dataRoot: string, name: string): string {
  return join(dataRoot, "databases", `${name}.sqlite`);
}

/** Where it keeps the runtime bindings of one immutable Worker Version. */
export function selfhostVersionBindingsRoot(dataRoot: string): string {
  return join(dataRoot, "selfhost", "version-bindings");
}

/** Where it keeps the objects of every bucket incarnation it realizes. */
export function selfhostObjectsRoot(dataRoot: string): string {
  return join(dataRoot, "selfhost", "objects");
}

/** What one running Worker Version may reach, resolved from its own record. */
export interface SelfhostVersionDataGrant {
  readonly secret: string;
  readonly kv: Readonly<Record<string, string>>;
  readonly sql: Readonly<Record<string, string>>;
  /** Producer bindings, with the promise each queue makes about its messages. */
  readonly queue: Readonly<Record<string, SelfhostGrantedQueue>>;
  /** Bucket bindings, resolved to the incarnation this Host derived. */
  readonly objects: Readonly<Record<string, string>>;
  /** Vector bindings, retaining the immutable tenant/Resource scope. Omitted when none exist. */
  readonly vectors?: Readonly<Record<string, VectorIndexScope>>;
}

export interface SelfhostGrantedQueue {
  readonly queueId: string;
  readonly messageRetentionSeconds: number;
  readonly deliveryDelaySeconds: number;
}

/**
 * The read-only half of the data-plane seam, for the composition that serves
 * the planes rather than the provider that publishes into them.
 *
 * It is exported from here because the on-disk layout is this module's, not
 * the entry's: an entry that recomputed the binding root and the database path
 * would be a second definition of where a Worker's data lives, and the two
 * would drift the first time either moved.
 */
export interface SelfhostDataPlaneAccess {
  grant(script: string, versionId: string): Promise<SelfhostVersionDataGrant | null>;
  databasePath(name: string): string;
}

/** Where this machine keeps the durable state of one Worker script. */
export function selfhostScriptStateRoot(dataRoot: string): string {
  return join(dataRoot, "selfhost", "scripts");
}

/**
 * One logical Worker this machine may have to deliver an event to.
 *
 * The weighted Version is deliberately absent. A queue batch and a cron fire
 * select it at their own invocation seam, after `list`, so one outer target
 * never turns one message or schedule into one delivery per Version.
 */
export interface SelfhostEventTarget {
  readonly script: string;
  readonly consumers: readonly SelfhostQueueConsumerAttachment[];
  readonly crons: readonly string[];
}

/** The exact immutable Version selected once for one event invocation. */
export interface SelfhostEventSelection {
  readonly versionId: string;
  readonly workerVersionUid: string;
  /** Presented to the gate in front of the Worker; never logged, never shown. */
  readonly eventToken: string;
  readonly handlers: readonly SelfhostWorkerHandlerName[];
}

/**
 * The read-only half of the event seam, for the pump and the scheduler.
 *
 * Exported from here for the same reason the data-plane access is: the on-disk
 * layout is this module's, and a pump that recomputed where a script's state
 * and its Version's token live would be a second definition of it.
 */
export interface SelfhostEventTargets {
  /** Every serving script with at least one Consumer or Trigger attached. */
  list(): Promise<readonly SelfhostEventTarget[]>;
  /** Selects once from the script's current canonical deployment. */
  select(script: string): Promise<SelfhostEventSelection | null>;
}

/** Scheduler-only claim authority; queue readers need no Cron mutation lock. */
export interface SelfhostCronClaimTargets extends SelfhostEventTargets {
  /** Runs a short SQL seed/claim only while this exact Cron is still attached. */
  withCurrentCron<T>(script: string, cron: string, claim: () => Promise<T>): Promise<T | null>;
}

export function createSelfhostEventTargets(
  dataRoot: string,
  options: {
    readonly basisPoint?: () => number;
    /** Testable serving-authority seam; production reads the runtime pointer. */
    readonly activeDeployment?: (script: string) => Promise<WorkerdActiveDeployment | null>;
  } = {},
): SelfhostCronClaimTargets {
  const scriptStates = createSelfhostScriptStateStore({ root: selfhostScriptStateRoot(dataRoot) });
  const bindings = createSelfhostVersionBindingStore({
    root: selfhostVersionBindingsRoot(dataRoot),
  });
  const activeDeployment =
    options.activeDeployment ?? ((script: string) => readWorkerdActiveDeployment(dataRoot, script));
  return {
    async withCurrentCron(script, cron, claim) {
      const release = await acquireSelfhostWorkerMutation(
        selfhostScriptStateRoot(dataRoot),
        script,
      );
      try {
        const current = await scriptStates.read(script).catch(() => null);
        if (!current?.state.crons?.includes(cron)) return null;
        return await claim();
      } finally {
        release();
      }
    },
    async list() {
      const entries = await readdir(selfhostScriptStateRoot(dataRoot)).catch(() => []);
      const targets: SelfhostEventTarget[] = [];
      for (const entry of entries) {
        if (!entry.endsWith(".json")) continue;
        const script = entry.slice(0, -".json".length);
        if (!/^[a-z0-9][a-z0-9_-]{0,127}$/u.test(script)) continue;
        let state: SelfhostScriptState;
        try {
          state = (await scriptStates.read(script)).state;
        } catch {
          // A script whose durable state this Host cannot read is not one it
          // can deliver to. The next reconcile is what repairs it.
          continue;
        }
        const consumers = state.consumers ?? [];
        const crons = state.crons ?? [];
        if (consumers.length === 0 && crons.length === 0) continue;
        let active: WorkerdActiveDeployment | null;
        try {
          active = await activeDeployment(script);
        } catch {
          // A missing, crossing, or malformed runtime pointer is not an event
          // target. Reconcile/restore establishes a new exact active graph.
          continue;
        }
        // A legacy scalar has no WorkerVersion UID, and a weighted graph with
        // no dispatcher cannot receive an attachment. Both remain servable;
        // event delivery waits for authoritative publication.
        if (!active?.events) continue;
        targets.push({
          script,
          consumers,
          crons,
        });
      }
      return targets;
    },
    async select(script) {
      let active: WorkerdActiveDeployment | null;
      try {
        active = await activeDeployment(script);
      } catch {
        return null;
      }
      if (!active?.events) return null;
      let selected: SelfhostWeightedVersion;
      try {
        selected = selectSelfhostWeightedVersion(
          active.versions,
          options.basisPoint?.() ?? randomSelfhostDeploymentBasisPoint(),
        );
      } catch {
        return null;
      }
      let stored: StoredSelfhostVersionBindings | null;
      try {
        stored = await bindings.read(script, selected.versionId);
      } catch {
        return null;
      }
      if (!stored?.eventToken || !stored.handlers) return null;
      return {
        versionId: selected.versionId,
        workerVersionUid: selected.workerVersionUid,
        eventToken: stored.eventToken,
        handlers: stored.handlers,
      };
    },
  };
}

export function createSelfhostDataPlaneAccess(dataRoot: string): SelfhostDataPlaneAccess {
  const bindings = createSelfhostVersionBindingStore({
    root: selfhostVersionBindingsRoot(dataRoot),
  });
  return {
    databasePath: (name) => selfhostDatabasePath(dataRoot, name),
    async grant(script, versionId) {
      let stored: StoredSelfhostVersionBindings | null;
      try {
        stored = await bindings.read(script, versionId);
      } catch {
        // A record this Host cannot read is not a grant it can honour. The
        // caller answers a presented token the same way it answers an unknown
        // one, so a corrupt file cannot be told apart from a wrong secret.
        return null;
      }
      const plane = stored?.dataPlane;
      if (!stored || !plane || !stored.planeToken) return null;
      // Null prototypes, because these are looked up by a name a tenant chose.
      // On an ordinary object `__proto__` and `constructor` are answers, and a
      // Worker binding under one of those names would resolve to a namespace no
      // record declared — the same one for every Version on the machine.
      const kv: Record<string, string> = Object.create(null) as Record<string, string>;
      const sql: Record<string, string> = Object.create(null) as Record<string, string>;
      const queue: Record<string, SelfhostGrantedQueue> = Object.create(null) as Record<
        string,
        SelfhostGrantedQueue
      >;
      const objects: Record<string, string> = Object.create(null) as Record<string, string>;
      const vectors: Record<string, VectorIndexScope> = Object.create(null) as Record<
        string,
        VectorIndexScope
      >;
      for (const binding of plane.bindings) {
        if (binding.kind === "edge.kv") kv[binding.name] = binding.target;
        else if (binding.kind === "edge.sql") sql[binding.name] = binding.target;
        else if (binding.kind === "edge.objects") objects[binding.name] = binding.target;
        else if (binding.kind === "edge.vector") vectors[binding.name] = { ...binding.scope };
        else if (binding.queue) {
          queue[binding.name] = {
            queueId: binding.target,
            messageRetentionSeconds: binding.queue.messageRetentionSeconds,
            deliveryDelaySeconds: binding.queue.deliveryDelaySeconds,
          };
        }
      }
      return {
        secret: stored.planeToken,
        kv,
        sql,
        queue,
        objects,
        ...(Object.keys(vectors).length > 0 ? { vectors } : {}),
      };
    },
  };
}

/** Whether a ticket says "try again", as opposed to "this cannot be served". */
function retryableTicket(ticket: ProviderTicket): boolean {
  return ticket.phase === "failed" && ticket.failure.retryable === true;
}

class SelfhostFailure extends Error {
  readonly ticket: ProviderTicket;
  constructor(ticket: ProviderTicket) {
    super("selfhost provider failure");
    this.ticket = ticket;
  }
}

// Shared by adapters using the same normalized data root in this process.
// This schedules commands; durable state and its compare-and-swap remain owned
// by the script store. It is not a cross-process lock or a recovery ledger.
const SELFHOST_WORKER_MUTATIONS = new Map<string, Promise<void>>();

async function acquireSelfhostWorkerMutation(
  scriptsRoot: string,
  script: string,
): Promise<() => void> {
  const key = `${resolve(scriptsRoot)}\0${script}`;
  const previous = SELFHOST_WORKER_MUTATIONS.get(key);
  let release!: () => void;
  const current = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  SELFHOST_WORKER_MUTATIONS.set(key, current);
  if (previous) await previous;
  return () => {
    release();
    if (SELFHOST_WORKER_MUTATIONS.get(key) === current) SELFHOST_WORKER_MUTATIONS.delete(key);
  };
}

export function createSelfhostProvider(options: SelfhostProviderOptions): Provider {
  const id = options.id ?? "local";
  const { runtime, artifacts, dataRoot } = options;
  const endpointSuffix = (options.workerEndpointSuffix ?? "localhost").toLowerCase();
  const endpointScheme = options.workerEndpointScheme ?? "https";
  const endpointPort = options.workerEndpointPort;
  const versionsRoot = join(dataRoot, "selfhost", "versions");
  const scriptsRoot = join(dataRoot, "selfhost", "scripts");
  const versionBindingsRoot = selfhostVersionBindingsRoot(dataRoot);
  const scriptStates = createSelfhostScriptStateStore({ root: scriptsRoot });
  const versionBindings = createSelfhostVersionBindingStore({ root: versionBindingsRoot });
  const runtimeInputs = options.runtimeInputs;
  const standardServices = createSelfhostStandardServices(options.standardServiceIntegrations);
  const containerLifecycle = options.container
    ? createSelfhostContainerLifecycle(options.container)
    : null;
  const containerEndpointLifecycle = options.containerEndpointIngress
    ? createSelfhostContainerEndpointLifecycle(options.containerEndpointIngress)
    : null;
  const versionMaterializer = createSelfhostVersionMaterializer({
    root: versionsRoot,
    artifacts,
  });
  const inspectVersion = async (script: string, versionId: string) => {
    try {
      return await versionMaterializer.inspect({ script, versionId });
    } catch (error) {
      if (error instanceof SelfhostVersionMaterializationError) {
        throw new SelfhostFailure(
          failed(error.code, materializationMessage(error), error.code === "unavailable"),
        );
      }
      throw error;
    }
  };
  const readVersionSnapshot = async (script: string, versionId: string) => {
    try {
      return await versionMaterializer.readSnapshot({ script, versionId });
    } catch (error) {
      if (error instanceof SelfhostVersionMaterializationError) {
        throw new SelfhostFailure(
          failed(error.code, materializationMessage(error), error.code === "unavailable"),
        );
      }
      throw error;
    }
  };
  const actorClassConfiguration = options.actorClassRuntime
    ? {
        providerInstallationRef: options.actorClassRuntime.providerInstallationRef,
        binding: structuredClone(options.actorClassRuntime.binding),
        contracts: structuredClone(options.actorClassRuntime.contracts),
        inspect: options.actorClassRuntime.inspect,
      }
    : undefined;
  if (
    actorClassConfiguration &&
    !isWellFormedSelfhostActorClassSelection(actorClassConfiguration)
  ) {
    throw new TypeError("self-host Actor class selection is malformed or mismatched");
  }
  const actorClassRuntime = actorClassConfiguration
    ? createSelfhostActorClassRuntime({
        providerInstallationRef: actorClassConfiguration.providerInstallationRef,
        contracts: actorClassConfiguration.contracts,
        async inspect(input) {
          try {
            const native = parseSelfhostNativeId("WorkerVersion", input.versionNativeId);
            if (!native?.script || !native.versionId) return "unavailable";
            const before = await readVersionSnapshot(native.script, native.versionId);
            if (before.state !== "present") return "unavailable";
            const expectedGraph = await selfhostActorExpectedGraph(
              before.prepared,
              input.bundle.manifestDigest,
            );
            if (!expectedGraph) return "unavailable";
            const verdict = await actorClassConfiguration.inspect(input, expectedGraph);
            if (verdict !== "valid" && verdict !== "invalid") return "unavailable";
            const after = await readVersionSnapshot(native.script, native.versionId);
            if (
              after.state !== "present" ||
              after.prepared.meta.manifestDigest !== input.bundle.manifestDigest ||
              after.prepared.meta.mainModule !== before.prepared.meta.mainModule ||
              !sameSelfhostVersionSnapshot(before.prepared, after.prepared)
            ) {
              return "unavailable";
            }
            return verdict;
          } catch {
            return "unavailable";
          }
        },
      })
    : undefined;
  const hasUnknownAssetRouting = (prepared: PreparedSelfhostVersionMaterialization): boolean =>
    Boolean(prepared.meta.assets && typeof prepared.meta.assets.runWorkerFirst !== "boolean");
  const hasUnknownAssetMedia = (prepared: PreparedSelfhostVersionMaterialization): boolean =>
    Boolean(prepared.meta.assets?.files.some((entry) => typeof entry.mediaType !== "string"));
  const hasUnknownAssetStorage = (prepared: PreparedSelfhostVersionMaterialization): boolean =>
    Boolean(
      prepared.meta.assets && prepared.meta.assets.storageLayout !== SELFHOST_ASSET_STORAGE_LAYOUT,
    );
  const unknownAssetRouting = (): ProviderTicket =>
    failed(
      "unavailable",
      "the Worker Version's asset routing order is unknown; create and apply a new Worker Version",
      true,
    );
  const unknownAssetMedia = (): ProviderTicket =>
    failed(
      "unavailable",
      "the Worker Version's asset media types are unknown; create and apply a new Worker Version",
      true,
    );
  const unknownAssetStorage = (): ProviderTicket =>
    failed(
      "unavailable",
      "the Worker Version's asset storage layout is unknown; create and apply a new Worker Version",
      true,
    );
  const assetContractFailure = (
    prepared: PreparedSelfhostVersionMaterialization,
  ): ProviderTicket | null => {
    if (hasUnknownAssetRouting(prepared)) return unknownAssetRouting();
    if (hasUnknownAssetMedia(prepared)) return unknownAssetMedia();
    if (hasUnknownAssetStorage(prepared)) return unknownAssetStorage();
    return null;
  };
  /** Refuses legacy ambiguity before a route, trigger, or deployment is recorded. */
  const preflightVersionAssetContract = async (
    script: string,
    versionId: string,
  ): Promise<void> => {
    const retained = await readVersionSnapshot(script, versionId);
    if (retained.state !== "present") return;
    const failure = assetContractFailure(retained.prepared);
    if (failure) throw new SelfhostFailure(failure);
  };

  const serves = (hostname: string): boolean => {
    const suffixes = options.suffixes ?? [];
    if (suffixes.length === 0) return true;
    return suffixes.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`));
  };

  // Derived from the address, so the same declaration always names the same
  // thing and a retry cannot make a second one. Legacy readable form for the
  // bucket namespace, hash form for everything DNS- or filename-shaped.
  const legacyName = (identity: ResourceIdentity): string =>
    `${identity.tenantRef}-${identity.space}-${identity.name}`.replace(/[^A-Za-z0-9_-]/gu, "_");

  const scriptOf = (
    tenantRef: string,
    resource: { readonly space: string; readonly name: string },
  ): Promise<string> =>
    derivedProviderResourceName("sw", {
      tenantRef,
      space: resource.space,
      name: resource.name,
    });

  /** Keep state preparation, commit, publication and refusal rollback together. */
  const acquireWorkerMutation = async (
    input: Pick<ApplyInput, "offering" | "identity" | "relations">,
  ): Promise<() => void> => {
    const kind = dispatchKind(input.offering);
    let worker: { readonly space: string; readonly name: string } | undefined;
    switch (kind) {
      case "ModuleWorker":
        worker = input.identity;
        break;
      case "WorkerVersion":
      case "WorkerDeployment":
      case "WorkerEndpoint":
      case "WorkerCustomDomain":
      case "WorkerCronTrigger":
      case "QueueConsumer":
        worker = relationResource(input.relations, "/worker", "ModuleWorker")?.metadata;
        break;
    }
    // Invalid declarations retain the owning handler's existing refusal.
    // Unrelated resource kinds never enter this per-Worker queue.
    if (!worker) return () => {};
    const script = await scriptOf(input.identity.tenantRef, worker);
    return await acquireSelfhostWorkerMutation(scriptsRoot, script);
  };

  const versionIdOf = (
    tenantRef: string,
    resource: { readonly space: string; readonly name: string },
  ): Promise<string> =>
    derivedProviderResourceName("v", {
      tenantRef,
      space: resource.space,
      name: resource.name,
    });

  // Keep the recorded output path stable for legacy relative data roots;
  // filesystem callers use the normalized sibling below.
  const recordedDataRoot = options.recordedDataRoot ?? dataRoot;
  const databasePath = (name: string): string => selfhostDatabasePath(recordedDataRoot, name);
  const databaseFilesystemPath = (name: string): string =>
    resolve(selfhostDatabasePath(dataRoot, name));

  /**
   * The native name of one current ObjectBucket incarnation.
   *
   * Keyed by the Resource UID as well as its address, exactly as a KV namespace
   * and a queue are and for exactly the same reason: this is a store rather
   * than a label, and a customer who destroyed a bucket and declared one with
   * the same name has asked for an empty bucket. Recomputing the address alone
   * would hand them the old bytes whenever a destroy did not finish.
   */
  const bucketIncarnationName = async (identity: ResourceIdentity): Promise<string | null> =>
    identity.uid
      ? await derivedProviderResourceIncarnationName("tsb", {
          tenantRef: identity.tenantRef,
          space: identity.space,
          name: identity.name,
          uid: identity.uid,
        })
      : null;

  const scriptStateOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof SelfhostScriptStateStoreError)) throw error;
      if (error.code === "conflict") {
        throw new SelfhostFailure(
          failed("conflict", "the Worker script state changed concurrently", true),
        );
      }
      if (error.code === "corrupt") {
        throw new SelfhostFailure(
          failed("provider_error", "the durable Worker script state is malformed"),
        );
      }
      throw new SelfhostFailure(
        failed("unavailable", "the durable Worker script state is unavailable", true),
      );
    }
  };

  // Runtime publication is an adapter boundary too. A write or reload that
  // throws is not evidence that the durable desired state was rejected, so
  // surface it as a retryable provider outcome and let the next reconcile
  // replay the publication from script state.
  const runtimeOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof SelfhostFailure) throw error;
      throw new SelfhostFailure(failed("unavailable", "the Worker runtime is unavailable", true));
    }
  };

  const bindingStoreOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof SelfhostVersionBindingStoreError)) throw error;
      if (error.code === "corrupt") {
        throw new SelfhostFailure(
          failed("provider_error", "the durable Worker Version bindings are malformed"),
        );
      }
      throw new SelfhostFailure(
        failed("unavailable", "the durable Worker Version bindings are unavailable", true),
      );
    }
  };

  const readVersionBindings = (
    script: string,
    versionId: string,
  ): Promise<StoredSelfhostVersionBindings | null> =>
    bindingStoreOperation(() => versionBindings.read(script, versionId));

  const readCanonicalWorkflowVersion = async (scope: {
    readonly tenantId: string;
    readonly workerVersionResourceUid: string;
  }) => {
    try {
      return (await options.workflowVersionAuthority?.readVersionDeployment(scope)) ?? null;
    } catch {
      throw new SelfhostFailure(
        failed("unavailable", "the canonical Workflow Version authority is unavailable", true),
      );
    }
  };

  const assertExistingWorkflowPin = async (
    tenantId: string,
    workerVersionResourceUid: string,
    script: string,
    versionId: string,
    recorded: StoredSelfhostVersionBindings | null,
  ): Promise<void> => {
    if (!recorded?.workflowBindings?.length) return;
    const canonical = await readCanonicalWorkflowVersion({ tenantId, workerVersionResourceUid });
    // An initial apply/recovery can precede the Host's first atomic Deployment
    // commit. Once it exists, a native retry cannot silently rotate its pin.
    if (!canonical) return;
    if (
      canonical.tenantId !== tenantId ||
      canonical.resourceUid !== workerVersionResourceUid ||
      canonical.state !== "active" ||
      canonical.providerPackRef !== id ||
      canonical.providerInstallationRef !== "local.primary" ||
      parseSelfhostNativeId("WorkerVersion", canonical.nativeId)?.script !== script ||
      parseSelfhostNativeId("WorkerVersion", canonical.nativeId)?.versionId !== versionId ||
      !canonical.nativeId.startsWith(`selfhost-version:${script}:${versionId}:`) ||
      canonical.observed.scriptName !== script ||
      canonical.observed.versionId !== versionId ||
      canonical.observed.workflowBindingsDigest !== recorded.digest
    ) {
      throw new SelfhostFailure(
        failed("conflict", "the Workflow Version has no exact canonical binding pin"),
      );
    }
  };

  // Runtime activation is identified by the complete desired route set, the
  // exact environment, and everything attached to the script, not merely by the
  // active version. An endpoint/domain write can stage a new manifest while
  // reload still serves the previous route table; a version whose bindings were
  // written after its first publish would otherwise report a stale environment
  // as serving; and an attachment is what puts the event gate in front of the
  // Worker, so a script whose gate was rendered and one whose republish failed
  // have to be different generations. A version that declares no binding and a
  // script with nothing attached contribute nothing, so their generation is
  // byte-for-byte what it was before either existed.
  const runtimeGeneration = async (script: string, state: SelfhostScriptState): Promise<string> => {
    if (state.deployment) {
      const versions = await Promise.all(
        state.deployment.versions.map(async (version) => {
          const [bindings, snapshot] = await Promise.all([
            readVersionBindings(script, version.versionId),
            readVersionSnapshot(script, version.versionId),
          ]);
          if (!bindings || snapshot.state !== "present") {
            throw new SelfhostFailure(
              failed(
                "provider_error",
                "a deployed Worker Version is not materialized on this machine",
              ),
            );
          }
          return {
            ...version,
            materializationDigest: snapshot.prepared.materializationDigest,
            bindingsDigest: bindings.digest,
          };
        }),
      );
      const consumers = state.consumers ?? [];
      const crons = state.crons ?? [];
      return JSON.stringify({
        deployment: { versions },
        endpointHostname: state.endpointHostname ?? null,
        domains: state.domains,
        ...(consumers.length > 0 ? { consumers } : {}),
        ...(crons.length > 0 ? { crons } : {}),
      });
    }
    const bindings = state.activeVersion
      ? await readVersionBindings(script, state.activeVersion)
      : null;
    const consumers = state.consumers ?? [];
    const crons = state.crons ?? [];
    return JSON.stringify({
      activeVersion: state.activeVersion ?? null,
      endpointHostname: state.endpointHostname ?? null,
      domains: state.domains,
      ...(bindings ? { bindingsDigest: bindings.digest } : {}),
      ...(consumers.length > 0 ? { consumers } : {}),
      ...(crons.length > 0 ? { crons } : {}),
    });
  };

  const readScriptState = (script: string): Promise<SelfhostScriptStateSnapshot> =>
    scriptStateOperation(() => scriptStates.read(script));

  const writeScriptState = (
    script: string,
    current: SelfhostScriptStateSnapshot,
    state: SelfhostScriptState,
  ): Promise<SelfhostScriptStateSnapshot> =>
    scriptStateOperation(() => scriptStates.write(script, current.revision, state));

  const removeScriptState = (script: string): Promise<boolean> =>
    scriptStateOperation(() => scriptStates.remove(script));

  /**
   * Whether the pair this Host just published actually loads what it declared.
   *
   * The wrapper validates the declared handlers when it first imports the
   * tenant module. Without this, that first import is a customer request, and a
   * Version declaring a handler its module does not export is published — the
   * attachment upstream is gated on the declaration, so the event is accepted
   * and dropped. So the publication asks, over the router this runtime serves,
   * and refuses on a definite bad answer.
   *
   * A runtime that does not answer AT ALL is not a bad answer. workerd may not
   * be running on a machine whose serving half is composed separately, and
   * turning "I could not ask" into "your Worker is broken" would refuse valid
   * publications. But a runtime that answers something else is a different
   * matter: the internal route is rendered for every publication that has a
   * generated entrypoint, so once anything has answered on that address, an
   * answer that is not this publication's readiness answer means the check did
   * not happen. Waiting out the deadline and returning would publish exactly
   * the Version this exists to refuse, so the deadline fails closed.
   *
   * What defeated it was another publication of the same script. A `tofu apply`
   * creates the endpoint, the queue consumer and the cron trigger at once, and
   * all three republish; interleaved, each reload replaced the configuration
   * the other had just asked about, so the endpoint's probe waited out a
   * five-second guess on an answer naming somebody else's publication and
   * refused a Version that was in fact serving. Publications of one script are
   * now serialized with their complete apply/delete command, including the
   * preceding state update. A probe asks about the configuration the runtime
   * was last given for this script.
   *
   * What is left to bound is a runtime that never gets there, and the bound is
   * derived from what the runtime is doing rather than guessed: the budget is
   * spent only while the answer stays the same. A runtime still working through
   * configurations is making progress and is given the budget again, under a
   * ceiling so it cannot hold an apply open forever.
   */
  const probeReadiness = async (script: string, publication: string): Promise<void> => {
    const probe = runtime.probe;
    if (!probe) return;
    const ceiling = Date.now() + READINESS_CEILING_MILLIS;
    let idleDeadline = Date.now() + READINESS_IDLE_DEADLINE_MILLIS;
    let alive = false;
    let observed: string | null = null;
    for (let attempt = 0; ; attempt += 1) {
      const response = await probe(script, SELFHOST_WORKER_READINESS_PATH, {
        method: "POST",
        headers: { [SELFHOST_WORKER_READINESS_HEADER]: SELFHOST_WORKER_READINESS_PROTOCOL },
      }).catch(() => null);
      if (response) {
        alive = true;
        const parsed = selfhostReadinessAnswer(response.body);
        if (parsed?.publication === publication) {
          if (response.status === 200) return;
          throw new SelfhostFailure(
            failed("invalid_spec", selfhostReadinessFailureMessage(parsed.failure)),
          );
        }
        if (parsed && parsed.publication !== observed) {
          // The runtime moved. It has not reached this publication, but it is
          // not stuck on one either, so the idle budget starts again.
          observed = parsed.publication;
          idleDeadline = Date.now() + READINESS_IDLE_DEADLINE_MILLIS;
        }
      }
      // Nothing has answered on that address and nothing ever did: this
      // deployment does not run the runtime in this process, so there is
      // nothing to ask and waiting would be waiting for nobody.
      if (!alive) return;
      if (Date.now() >= idleDeadline || Date.now() >= ceiling) {
        // Retryable: the runtime is up but has not reached this configuration,
        // which is a reconcile away rather than a defect in the declaration.
        throw new SelfhostFailure(
          failed(
            "unavailable",
            "the Worker runtime did not confirm this publication is the one it serves",
            true,
          ),
        );
      }
      await new Promise<void>((wake) => setTimeout(wake, attempt === 0 ? 25 : 100));
    }
  };

  /** Whether anything is attached to this script that delivers it an event. */
  const receivesEvents = (state: SelfhostScriptState): boolean =>
    (state.consumers ?? []).length > 0 || (state.crons ?? []).length > 0;

  const deployedVersionIds = (state: SelfhostScriptState): readonly string[] =>
    state.deployment?.versions.map((version) => version.versionId) ??
    (state.activeVersion ? [state.activeVersion] : []);

  const hasDeployment = (state: SelfhostScriptState): boolean =>
    state.deployment !== undefined || state.activeVersion !== undefined;

  const preflightDeploymentAssets = async (
    script: string,
    state: SelfhostScriptState,
  ): Promise<void> => {
    for (const versionId of deployedVersionIds(state)) {
      await preflightVersionAssetContract(script, versionId);
    }
  };

  /**
   * Whether an event attached to this script would actually reach it.
   *
   * The same three facts `createSelfhostEventTargets` reads before it hands a
   * script to the pump or the scheduler: this deployment runs them at all, the
   * script has an active Version, and that Version's record carries the handler
   * list and the event token the gate needs. Deriving `delivering` and
   * `scheduled` from anywhere else is how a ticket comes to claim delivery for
   * an attachment that can never fire.
   */
  const eventsDeliverable = async (
    script: string,
    state: SelfhostScriptState,
  ): Promise<boolean> => {
    if (!options.events || !state.deployment) return false;
    // A record this Host cannot read is not one it can deliver through, and an
    // observation is not the place to turn that into a failure.
    const stored = await Promise.all(
      state.deployment.versions.map((version) =>
        readVersionBindings(script, version.versionId).catch(() => null),
      ),
    );
    return stored.every((version) => Boolean(version?.eventToken && version.handlers));
  };

  interface PreparedRuntimeVersion {
    readonly site: WorkerdSite;
    readonly modules: ReadonlyMap<string, Uint8Array>;
    readonly assets?: ReadonlyMap<string, Uint8Array>;
    readonly hostModules: ReadonlyMap<string, Uint8Array>;
    readonly workerResourceUid?: string;
    readonly readinessPublication?: string;
  }

  /** Captures and verifies one immutable Version without mutating runtime state. */
  const prepareRuntimeVersion = async (
    script: string,
    versionId: string,
    state: SelfhostScriptState,
    generation: string,
    weighted: boolean,
  ): Promise<PreparedRuntimeVersion> => {
    const inspected = await readVersionSnapshot(script, versionId);
    if (inspected.state === "absent" || inspected.state === "corrupt") {
      throw new SelfhostFailure(
        failed("provider_error", "a deployed Worker Version is not materialized on this machine"),
      );
    }
    const meta = inspected.prepared.meta;
    const assetFailure = assetContractFailure(inspected.prepared);
    if (assetFailure) throw new SelfhostFailure(assetFailure);
    // Register the complete importable graph with its declared media. Auxiliary
    // evidence remains in the retained bundle, never in the runtime registry.
    const modules = new Map<string, Uint8Array>();
    const moduleMediaTypes: Record<string, WorkerdModuleMediaType> = Object.create(null);
    for (const entry of meta.modules) {
      const mediaType = entry.mediaType ?? "application/javascript+module";
      if (mediaType === "application/source-map+json") continue;
      if (
        mediaType !== "application/javascript+module" &&
        mediaType !== "text/plain" &&
        mediaType !== "application/octet-stream" &&
        mediaType !== "application/wasm"
      ) {
        throw new SelfhostFailure(failed("invalid_spec", "the Worker module media is unsupported"));
      }
      const bytes = inspected.prepared.modules.get(entry.path);
      if (!bytes) {
        throw new SelfhostFailure(
          failed("provider_error", "the Worker module snapshot is incomplete"),
        );
      }
      modules.set(entry.path, bytes);
      moduleMediaTypes[entry.path] = mediaType;
    }
    const assets = inspected.prepared.assets;
    if ((meta.assets === undefined) !== (assets === undefined)) {
      throw new SelfhostFailure(
        failed("provider_error", "the Worker asset snapshot is incomplete"),
      );
    }
    const assetMediaTypes: Record<string, string> = Object.create(null);
    for (const entry of meta.assets?.files ?? []) {
      // `assetContractFailure` above makes this narrowing authoritative. A
      // retained record without the fact is never published with an inferred
      // value from its filename.
      assetMediaTypes[entry.path] = entry.mediaType as string;
    }
    // Environment comes from the version's own durable record, not from the
    // materialized tree, so a republish projects exactly what its apply
    // recorded and nothing a later edit of the directory could introduce.
    const bindings = await readVersionBindings(script, versionId);
    if (!bindings?.handlers) {
      throw new SelfhostFailure(
        failed("unavailable", "the Worker Version requires authoritative reapply", true),
      );
    }
    if (bindings.workflowBindings?.length) {
      const selectedUid = state.deployment?.versions.find(
        (version) => version.versionId === versionId,
      )?.workerVersionUid;
      const canonicalVersion =
        selectedUid && options.workflowVersionAuthority
          ? await readCanonicalWorkflowVersion({
              tenantId: bindings.workflowBindings[0]?.tenantId as string,
              workerVersionResourceUid: selectedUid,
            })
          : null;
      const expected = canonicalVersion?.observed.workflowBindingsDigest;
      if (
        !options.workflowVersionAuthority ||
        !canonicalVersion ||
        canonicalVersion.tenantId !== bindings.workflowBindings[0]?.tenantId ||
        selectedUid !== bindings.workerVersionResourceUid ||
        canonicalVersion.resourceUid !== bindings.workerVersionResourceUid ||
        canonicalVersion.state !== "active" ||
        canonicalVersion.providerPackRef !== id ||
        canonicalVersion.providerInstallationRef !== "local.primary" ||
        parseSelfhostNativeId("WorkerVersion", canonicalVersion.nativeId)?.script !== script ||
        parseSelfhostNativeId("WorkerVersion", canonicalVersion.nativeId)?.versionId !==
          versionId ||
        !canonicalVersion.nativeId.startsWith(`selfhost-version:${script}:${versionId}:`) ||
        canonicalVersion.observed.scriptName !== script ||
        canonicalVersion.observed.versionId !== versionId ||
        typeof expected !== "string" ||
        expected !== bindings.digest
      ) {
        throw new SelfhostFailure(
          failed("conflict", "the Workflow Version has no exact canonical binding pin"),
        );
      }
    }
    const verificationFailure = await verifyPreparedWorkerModule(
      inspected.prepared,
      bindings.handlers,
    );
    if (verificationFailure) throw new SelfhostFailure(verificationFailure);
    const plane = bindings.dataPlane;
    if (plane && (!options.dataPlaneAddress || !bindings.planeToken)) {
      throw new SelfhostFailure(
        failed(
          "provider_error",
          "the Worker Version binds a data plane this deployment does not serve",
        ),
      );
    }
    const events = receivesEvents(state);
    if (events && !bindings.eventToken) {
      throw new SelfhostFailure(
        failed(
          "invalid_spec",
          "the active Worker Version predates event delivery on this Host; publish a new Version",
        ),
      );
    }
    const serviceBindings = bindings.serviceBindings ?? [];
    if (serviceBindings.length > 0 && !bindings.eventToken) {
      throw new SelfhostFailure(
        failed(
          "invalid_spec",
          "the active Worker Version predates service bindings on this Host; publish a new Version",
        ),
      );
    }
    // Publication identity and secret derivation belong to this Host, not to
    // the compiler. Preserve the existing scalar generation commitment and
    // weighted Version identity without asking other Hosts to invent either.
    const readinessPublication = weighted
      ? versionId
      : createHash("sha256").update(generation, "utf8").digest("hex");
    const resolvedServices = serviceBindings.map((binding) => ({
      publicName: binding.name,
      target: binding.target,
      targetResourceUid: binding.targetResourceUid,
      // Domain-separated from the event token; the target sees neither this
      // private marker nor the caller's event secret.
      unavailableToken: createHash("sha256")
        .update("takoserver.selfhost-service-unavailable@v1\u0000", "utf8")
        .update(bindings.eventToken as string, "utf8")
        .update("\u0000", "utf8")
        .update(binding.name, "utf8")
        .update("\u0000", "utf8")
        .update(binding.targetResourceUid, "utf8")
        .digest("hex"),
    }));
    const actorBindings = bindings.actorBindings ?? [];
    if (
      actorBindings.length > 0 &&
      (!bindings.eventToken || !bindings.workerVersionResourceUid || !options.actorNamespace)
    ) {
      throw new SelfhostFailure(
        failed("unavailable", "the Actor Version forwarding owner is unavailable", true),
      );
    }
    const actorForward = actorBindings.map((binding) => ({
      publicName: binding.name,
      tenantId: binding.tenantId,
      namespaceResourceUid: binding.namespaceResourceUid,
      ...(binding.runtimeClassRef === undefined
        ? {}
        : { runtimeClassRef: binding.runtimeClassRef }),
      token: deriveSelfhostActorForwardToken({
        eventToken: bindings.eventToken as string,
        workerVersionResourceUid: bindings.workerVersionResourceUid as string,
        binding,
      }),
    }));
    const workflowForward = (bindings.workflowBindings ?? []).map((binding) => ({
      publicName: binding.name,
      tenantId: binding.tenantId,
      workflowResourceUid: binding.workflowResourceUid,
      workflowFormRef: binding.workflowFormRef,
      bindingRef: binding.bindingRef,
      runtimeClassRef: binding.runtimeClassRef,
      token: deriveSelfhostWorkflowBindingToken({
        eventToken: bindings.eventToken as string,
        workerVersionResourceUid: bindings.workerVersionResourceUid as string,
        binding,
      }),
    }));
    try {
      const graph = compileWorkerdVersionGraph({
        directory: script,
        mainModule: meta.mainModule,
        modules,
        moduleMediaTypes,
        hostnames: weighted
          ? []
          : [...(state.endpointHostname ? [state.endpointHostname] : []), ...state.domains],
        generation,
        ...(bindings.workerResourceUid === undefined
          ? {}
          : { workerResourceUid: bindings.workerResourceUid }),
        declaredHandlers: bindings.handlers,
        readiness: { publication: readinessPublication, probeHostname: internalHostname(script) },
        serviceBindings: resolvedServices,
        ...(actorForward.length > 0 ? { actorForward } : {}),
        ...(workflowForward.length > 0
          ? {
              workflowForward: {
                snapshotDigest: bindings.digest,
                bindings: workflowForward,
              },
            }
          : {}),
        ...(meta.assets && assets
          ? {
              assets: {
                files: assets,
                notFoundHandling: meta.assets.notFoundHandling,
                runWorkerFirst: meta.assets.runWorkerFirst as boolean,
                mediaTypes: assetMediaTypes,
              },
            }
          : {}),
        environment: [
          ...bindings.vars.map((binding) => ({
            name: binding.name,
            value: binding.value,
            type: binding.kind === "json" ? ("json" as const) : ("plain_text" as const),
          })),
          ...bindings.sensitiveVars.map((binding) => ({
            name: binding.name,
            value: binding.value,
            type: "secret_text" as const,
          })),
          ...(bindings.externalServices ?? []).flatMap((slot) =>
            slot.binding
              ? [{ name: slot.name, value: slot.binding.value, type: "json" as const }]
              : [],
          ),
        ],
        ...(plane
          ? {
              dataPlane: {
                address: options.dataPlaneAddress as string,
                // Names the exact durable Version record; the compiler only
                // puts this opaque value on the Host-private facade service.
                token: `${script}.${versionId}.${bindings.planeToken}`,
                bindings: plane.bindings.map((binding) => ({
                  kind:
                    binding.kind === "edge.kv"
                      ? SELFHOST_WORKER_EDGE_KV_BINDING_KIND
                      : binding.kind === "edge.objects"
                        ? SELFHOST_WORKER_EDGE_OBJECTS_BINDING_KIND
                        : binding.kind === "edge.queue"
                          ? SELFHOST_WORKER_EDGE_QUEUE_BINDING_KIND
                          : binding.kind === "edge.vector"
                            ? SELFHOST_WORKER_EDGE_VECTOR_BINDING_KIND
                            : SELFHOST_WORKER_EDGE_SQL_BINDING_KIND,
                  publicName: binding.name,
                })),
              },
            }
          : {}),
        ...(events ? { eventToken: bindings.eventToken as string } : {}),
      });
      return {
        ...graph,
        ...(bindings.workerResourceUid === undefined
          ? {}
          : { workerResourceUid: bindings.workerResourceUid }),
        readinessPublication,
      };
    } catch {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version environment cannot be projected"),
      );
    }
  };

  /** Rewrites what workerd serves for one script from durable state alone. */
  const prepareWeightedRuntimePublication = async (
    script: string,
    state: SelfhostScriptState & {
      readonly deployment: NonNullable<SelfhostScriptState["deployment"]>;
    },
  ): Promise<WorkerdDeploymentPublication> => {
    if (!runtime.publish) {
      throw new SelfhostFailure(
        failed("unavailable", "the Worker runtime cannot publish weighted Deployments"),
      );
    }
    const generation = await runtimeGeneration(script, state);
    const prepared = await Promise.all(
      state.deployment.versions.map((version) =>
        prepareRuntimeVersion(script, version.versionId, state, generation, true),
      ),
    );
    const workerResourceUid = prepared[0]?.workerResourceUid;
    if (
      !workerResourceUid ||
      prepared.some((version) => version.workerResourceUid !== workerResourceUid)
    ) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the deployed Versions do not belong to one Worker"),
      );
    }
    const variants: WorkerdDeploymentVariant[] = state.deployment.versions.map(
      (identity, index) => {
        const version = prepared[index] as PreparedRuntimeVersion;
        return {
          ...identity,
          site: version.site,
          modules: version.modules,
          ...(version.assets === undefined ? {} : { assets: version.assets }),
          hostModules: version.hostModules,
        };
      },
    );
    return {
      generation,
      workerResourceUid,
      hostnames: [...(state.endpointHostname ? [state.endpointHostname] : []), ...state.domains],
      versions: variants,
    };
  };

  const preflightRuntimeDeployment = async (
    script: string,
    state: SelfhostScriptState & {
      readonly deployment: NonNullable<SelfhostScriptState["deployment"]>;
    },
  ): Promise<void> => {
    if (runtime.publish) {
      await prepareWeightedRuntimePublication(script, state);
      return;
    }
    if (state.deployment.versions.length !== 1) {
      throw new SelfhostFailure(
        failed("unavailable", "the Worker runtime cannot publish weighted Deployments"),
      );
    }
    await prepareRuntimeVersion(
      script,
      state.deployment.versions[0]?.versionId as string,
      state,
      await runtimeGeneration(script, state),
      false,
    );
  };

  /** Rewrites what workerd serves for one script from durable state alone. */
  const publishScript = async (script: string): Promise<void> => {
    const { state } = await readScriptState(script);
    if (state.deployment) {
      if (!runtime.publish) {
        if (state.deployment.versions.length !== 1) {
          throw new SelfhostFailure(
            failed("unavailable", "the Worker runtime cannot publish weighted Deployments"),
          );
        }
        const identity = state.deployment.versions[0] as SelfhostWeightedVersion;
        const generation = await runtimeGeneration(script, state);
        const prepared = await prepareRuntimeVersion(
          script,
          identity.versionId,
          state,
          generation,
          false,
        );
        await runtimeOperation(() =>
          runtime.write(
            script,
            prepared.site,
            prepared.modules,
            prepared.assets,
            prepared.hostModules,
          ),
        );
        await runtimeOperation(() => runtime.reload());
        if (prepared.readinessPublication) {
          await probeReadiness(script, prepared.readinessPublication);
        }
        return;
      }
      // Every Version is captured and module-inspected before the single
      // runtime call. A bad later variant cannot activate an earlier one.
      const publication = await prepareWeightedRuntimePublication(script, {
        ...state,
        deployment: state.deployment,
      });
      await runtimeOperation(() =>
        (runtime.publish as NonNullable<WorkerdRuntime["publish"]>)(script, publication),
      );
      await probeReadiness(
        script,
        createHash("sha256").update(publication.generation, "utf8").digest("hex"),
      );
      return;
    }
    if (!state.activeVersion) {
      if (runtime.publish) {
        await runtimeOperation(() =>
          (runtime.publish as NonNullable<WorkerdRuntime["publish"]>)(script, null),
        );
      } else {
        await runtimeOperation(() => runtime.remove(script));
        await runtimeOperation(() => runtime.reload());
      }
      return;
    }
    // Retained scalar state has no authoritative WorkerVersion UID. It stays
    // servable through the legacy reader, but it cannot be promoted into a
    // fabricated weighted identity; a later exact reapply does that.
    const generation = await runtimeGeneration(script, state);
    const prepared = await prepareRuntimeVersion(
      script,
      state.activeVersion,
      state,
      generation,
      false,
    );
    await runtimeOperation(() =>
      runtime.write(script, prepared.site, prepared.modules, prepared.assets, prepared.hostModules),
    );
    await runtimeOperation(() => runtime.reload());
    if (prepared.readinessPublication) {
      await probeReadiness(script, prepared.readinessPublication);
    }
  };

  const endpointAddress = (
    input: ApplyInput,
  ): { hostname: string; url: string; assignmentDigest: `sha256:${string}` } => {
    const assignment = input.workerEndpointOriginAssignment;
    const origin = assignment?.canonicalPublicOrigin;
    if (!assignment || !origin || origin.length > 2_048) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Host-assigned Worker endpoint origin is unavailable"),
      );
    }
    try {
      const url = new URL(origin);
      if (
        url.protocol !== `${endpointScheme}:` ||
        url.username !== "" ||
        url.password !== "" ||
        url.pathname !== "/" ||
        url.search !== "" ||
        url.hash !== "" ||
        url.origin !== origin ||
        !serves(url.hostname)
      ) {
        throw new TypeError();
      }
      return {
        hostname: url.hostname,
        url: `${origin}/`,
        assignmentDigest: assignment.assignmentDigest,
      };
    } catch {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Host-assigned Worker endpoint origin is invalid"),
      );
    }
  };

  /** The one relation a pointer names, held to the expected target kind. */
  const relationResource = (
    relations: readonly ProviderRelation[] | undefined,
    pointer: string,
    kind: string,
  ): ProviderRelation["resource"] | null => {
    const relation = relations?.find((candidate) => candidate.pointer === pointer);
    return relation?.resource.kind === kind ? relation.resource : null;
  };

  /** A create mints a fresh native identity; an update keeps the recorded one. */
  const nativeId = (input: ApplyInput, base: string): string =>
    input.previous?.nativeId ?? `${base}:${input.operationId}`;

  /**
   * Whether this machine can actually take a sensitive declaration.
   *
   * Every part has to be there: a lease port, the operation key both halves of
   * the handoff are addressed by, a way to revoke one whose values never
   * landed, the Resource UID the claim is fenced to, and the exact logical
   * target. Missing any of them is `denied` before a file exists, not a failure
   * after one does.
   */
  const leasesAvailable = (input: ApplyInput, target: ProviderRuntimeInputTarget | null): boolean =>
    Boolean(runtimeInputs?.abandon && input.operationKey && input.identity.uid && target);

  /**
   * The same question for the apply path, plus the one thing only a claim
   * needs: the exact executing request. Without it the authority cannot
   * recompute the commitment the preparation was made against, so this Host
   * refuses before a file exists rather than spending a handoff unfenced.
   */
  const claimAvailable = (input: ApplyInput, target: ProviderRuntimeInputTarget | null): boolean =>
    leasesAvailable(input, target) && Boolean(input.publicApply);

  /** The exact logical Worker this version's sensitive values belong to. */
  const sensitiveTarget = (input: ApplyInput): ProviderRuntimeInputTarget | null => {
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    const bundle = relationResource(input.relations, "/bundle", "WorkerBundle");
    if (!worker || !bundle) return null;
    return {
      space: input.identity.space,
      workerName: worker.metadata.name,
      workerResourceUid: worker.metadata.uid,
      bundleName: bundle.metadata.name,
    };
  };

  const runtimeInputMarkerIdentity = (
    input: ApplyInput,
    target: ProviderRuntimeInputTarget,
  ): SelfhostRuntimeInputMarkerIdentity => ({
    tenantId: input.identity.tenantRef,
    operationId: input.operationId,
    operationKey: input.operationKey as string,
    resourceUid: input.identity.uid as string,
    workerResourceUid: target.workerResourceUid,
    space: target.space,
    workerName: target.workerName,
    bundleName: target.bundleName,
  });

  /**
   * The Worker Version's own non-secret environment.
   *
   * A string becomes a `text` binding and anything else a `json` one, which is
   * exactly the split the managed backend makes, so the same declaration means
   * the same thing on both. Names are held to the Form's own grammar rather
   * than rewritten: a mangled variable is one the module cannot find.
   */
  const declaredVars = (spec: JsonObject): readonly SelfhostVersionBinding[] => {
    const declared = spec.vars;
    if (declared === undefined) return [];
    if (typeof declared !== "object" || declared === null || Array.isArray(declared)) {
      throw new SelfhostFailure(failed("invalid_spec", "the Worker Version vars are invalid"));
    }
    const entries = Object.entries(declared as JsonObject);
    if (entries.length > MAX_WORKER_VERSION_VARS) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version declares too many vars"),
      );
    }
    return entries
      .map(([name, value]) => {
        if (!WORKER_VERSION_VAR_NAME.test(name) || value === undefined) {
          throw new SelfhostFailure(failed("invalid_spec", "the Worker Version vars are invalid"));
        }
        return typeof value === "string"
          ? { name, value, kind: "text" as const }
          : { name, value: JSON.stringify(value), kind: "json" as const };
      })
      .sort((left, right) => (left.name < right.name ? -1 : 1));
  };

  /** Only the exact unpublished V10 can opt into the private factual seam. */
  const assertSupportedClassBindings = (
    spec: JsonObject,
    offering: ProviderOffering,
    operationId?: string,
  ): void => {
    // Keep workflow first: its refusal predates the actor guard and remains the
    // result when a malformed or unsupported Version declares both fields.
    for (const [field, label] of [
      ["workflowBindings", "workflow"],
      ["actorBindings", "actor"],
    ] as const) {
      const declared = spec[field];
      if (declared === undefined || (Array.isArray(declared) && declared.length === 0)) continue;
      if (field === "actorBindings" && options.actorNamespace && Array.isArray(declared)) continue;
      if (
        field === "workflowBindings" &&
        options.workflowVersionAuthority &&
        Array.isArray(declared) &&
        sameSelfhostFormRef(offering.form, SELFHOST_WORKFLOW_VERSION_FORM_REF) &&
        offering.bindingRefs.some(
          (ref) => canonicalJson(ref) === canonicalJson(SELFHOST_WORKFLOW_BINDING_REF),
        )
      )
        continue;
      const code = Array.isArray(declared) ? "denied" : "invalid_spec";
      const message = Array.isArray(declared)
        ? `the Worker Version ${label} bindings are not supported by this provider`
        : `the Worker Version ${label} bindings are invalid`;
      // Only this invocation is known to be mutation-free. The driver retains
      // an older indeterminate operation when this refusal is returned in recovery.
      throw new SelfhostFailure(
        operationId === undefined
          ? failed(code, message)
          : failedWithoutProviderMutation(operationId, code, message),
      );
    }
  };

  type WorkerVersionDeclarationInput = Pick<ApplyInput, "identity" | "spec" | "relations">;

  const declaredWorkflowBindings = async (
    input: WorkerVersionDeclarationInput & Pick<ApplyInput, "offering">,
    callerScript: string,
    reserved: ReadonlySet<string>,
  ): Promise<readonly SelfhostVersionWorkflowBinding[]> => {
    const raw = input.spec.workflowBindings;
    if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) return [];
    const invalid = (): never => {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version Workflow bindings are invalid"),
      );
    };
    const workflowAuthority = options.workflowVersionAuthority;
    if (
      !Array.isArray(raw) ||
      raw.length > 64 ||
      !workflowAuthority ||
      !sameSelfhostFormRef(input.offering.form, SELFHOST_WORKFLOW_VERSION_FORM_REF) ||
      !input.identity.uid ||
      !RESOURCE_UID.test(input.identity.uid)
    )
      invalid();
    const declaredBindings = raw as readonly JsonValue[];
    const authority = workflowAuthority as NonNullable<typeof workflowAuthority>;
    const workerRelation = input.relations?.find((entry) => entry.pointer === "/worker");
    const worker = workerRelation?.resource;
    const workerDeployment = workerRelation?.deployment;
    // No WorkerDeployment is required here: a Version can precede its first publication.
    if (
      !workerRelation ||
      !worker ||
      worker.kind !== "ModuleWorker" ||
      !sameSelfhostFormRef(worker.form.formRef, SELFHOST_WORKFLOW_WORKER_FORM_REF) ||
      worker.metadata.space !== input.identity.space ||
      workerRelation.targetUid !== worker.metadata.uid ||
      workerDeployment?.tenantId !== input.identity.tenantRef ||
      workerDeployment.resourceUid !== worker.metadata.uid ||
      workerDeployment.state !== "active" ||
      workerDeployment.providerPackRef !== id ||
      workerDeployment.providerInstallationRef !== "local.primary" ||
      parseSelfhostNativeId("ModuleWorker", workerDeployment.nativeId)?.script !== callerScript ||
      workerDeployment.outputs.scriptName !== callerScript
    )
      invalid();
    const names = new Set(reserved);
    const result: SelfhostVersionWorkflowBinding[] = [];
    for (let index = 0; index < declaredBindings.length; index += 1) {
      const declared = isJsonObject(declaredBindings[index])
        ? (declaredBindings[index] as JsonObject)
        : null;
      const resource = isJsonObject(declared?.resource) ? declared.resource : null;
      const name = typeof declared?.name === "string" ? declared.name : null;
      const matches =
        input.relations?.filter(
          (entry) => entry.pointer === `/workflowBindings/${index}/resource`,
        ) ?? [];
      const relation = matches.length === 1 ? matches[0] : undefined;
      if (
        !name ||
        name.length > 64 ||
        !DATA_BINDING_NAME.test(name) ||
        name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX) ||
        names.has(name) ||
        !resource ||
        !relation ||
        relation.relation !== "/workflowBindings/*/resource" ||
        canonicalJson(relation.bindingRef) !== canonicalJson(SELFHOST_WORKFLOW_BINDING_REF) ||
        relation.resource.kind !== "DurableWorkflow" ||
        !sameSelfhostFormRef(relation.resource.form.formRef, SELFHOST_WORKFLOW_FORM_REF) ||
        relation.resource.metadata.space !== input.identity.space ||
        relation.targetUid !== relation.resource.metadata.uid ||
        !RESOURCE_UID.test(relation.targetUid) ||
        resource.apiVersion !== relation.resource.apiVersion ||
        resource.kind !== relation.resource.kind ||
        resource.name !== relation.resource.metadata.name ||
        relation.deployment !== undefined
      )
        invalid();
      const target = relation as NonNullable<typeof relation>;
      const caller = worker as NonNullable<typeof worker>;
      const publicName = name as string;
      let graph: WorkflowResourceGraph | null;
      try {
        graph = await authority.readCurrentGraph(
          {
            tenantId: input.identity.tenantRef,
            workflowResourceUid: target.targetUid,
          },
          AbortSignal.timeout(30_000),
        );
      } catch {
        throw new SelfhostFailure(
          failed("unavailable", "the Workflow graph authority is unavailable", true),
        );
      }
      if (
        !graph ||
        graph.tenantId !== input.identity.tenantRef ||
        graph.workflow.uid !== target.targetUid ||
        graph.workflow.address.space !== input.identity.space ||
        graph.workflow.address.apiVersion !== target.resource.apiVersion ||
        graph.workflow.address.kind !== target.resource.kind ||
        graph.workflow.address.name !== target.resource.metadata.name ||
        !sameSelfhostFormRef(graph.workflow.formRef, SELFHOST_WORKFLOW_FORM_REF) ||
        graph.workflow.className !== target.resource.spec.className ||
        graph.worker.uid !== caller.metadata.uid ||
        graph.worker.address.space !== caller.metadata.space ||
        graph.worker.address.apiVersion !== caller.apiVersion ||
        graph.worker.address.kind !== caller.kind ||
        graph.worker.address.name !== caller.metadata.name ||
        !sameSelfhostFormRef(graph.worker.formRef, SELFHOST_WORKFLOW_WORKER_FORM_REF) ||
        graph.runtimeClassRef === undefined ||
        canonicalJson(graph.runtimeClassRef) !== canonicalJson(SELFHOST_WORKFLOW_RUNTIME_REF)
      )
        invalid();
      names.add(publicName);
      result.push({
        name: publicName,
        tenantId: input.identity.tenantRef,
        workflowResourceUid: target.targetUid,
        workflowFormRef: SELFHOST_WORKFLOW_FORM_REF,
        bindingRef: SELFHOST_WORKFLOW_BINDING_REF,
        runtimeClassRef: SELFHOST_WORKFLOW_RUNTIME_REF,
      });
    }
    try {
      return normalizeWorkflowBindings(result) ?? [];
    } catch {
      return invalid();
    }
  };

  /**
   * The Worker Version's KV, queue, and SQLite bindings, resolved to what they
   * address.
   *
   * Every declaration has to line up with a relation this Host itself
   * provisioned: the related Resource's kind, the native id this provider
   * minted for it, and the output it published all have to name the same
   * namespace or database. A relation another provider deployed produces a
   * native id this parser does not recognize and is refused rather than
   * guessed at, because "which store is `env.DB`" is not a question to answer
   * approximately.
   */
  const declaredDataBindings = (
    input: WorkerVersionDeclarationInput,
    reserved: ReadonlySet<string>,
  ): readonly SelfhostVersionDataBinding[] => {
    const bindings: SelfhostVersionDataBinding[] = [];
    const names = new Set<string>(reserved);
    const invalid = (): never => {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version data bindings are invalid"),
      );
    };
    for (const [field, kind, resourceKind, prefix] of [
      ["kvBindings", "edge.kv", "EdgeKVNamespace", "selfhost-kv"],
      ["queueProducerBindings", "edge.queue", "AtLeastOnceQueue", "selfhost-queue"],
      ["sqliteBindings", "edge.sql", "SQLiteDatabase", "selfhost-sqlite"],
    ] as const) {
      const raw = input.spec[field];
      if (raw === undefined) continue;
      if (!Array.isArray(raw)) invalid();
      const declared = raw as readonly JsonValue[];
      if (declared.length > MAX_WORKER_VERSION_DATA_BINDINGS) invalid();
      for (let index = 0; index < declared.length; index += 1) {
        const declaration = isJsonObject(declared[index]) ? (declared[index] as JsonObject) : null;
        const name = typeof declaration?.name === "string" ? declaration.name : null;
        const relation = input.relations?.find(
          (candidate) => candidate.pointer === `/${field}/${index}/resource`,
        );
        const target = selfhostNamespaceTarget(relation, prefix, resourceKind, databasePath);
        if (
          !name ||
          name.length > 64 ||
          !DATA_BINDING_NAME.test(name) ||
          name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX) ||
          names.has(name) ||
          !target
        ) {
          invalid();
        }
        names.add(name as string);
        // A queue's own promise about its messages travels with the binding,
        // because the plane applies it at the moment one is accepted.
        const settings = kind === "edge.queue" ? queueSettings(relation) : undefined;
        if ((settings === undefined) !== (kind !== "edge.queue")) invalid();
        bindings.push({
          kind,
          name: name as string,
          target: target as string,
          ...(settings ? { queue: settings } : {}),
        });
      }
    }
    return bindings;
  };

  /**
   * The Worker Version's `bucketBindings`, validated against what the Provider
   * Pack materialized rather than against what the spec claims.
   *
   * A bucket is different in kind from a KV namespace here: the pack has
   * already turned the relation into an opaque capability before this adapter
   * runs, so the declaration is held against that result. The checks are the
   * ones ADR 0007 states, in the same order the ordinary-workers backend makes
   * them: one runtime Binding per declaration in the same order, the exact
   * `module-worker.object-bucket@1.1.0` identity with its exact schema digest,
   * a relation at `/bucketBindings/<index>/resource` whose `targetUid` equals
   * the Binding's, a declaration `name` equal to the Binding's name, a name
   * shared with no other binding of any type on the same Version, an active
   * target Deployment in the same provider installation, and a material naming
   * a bucket this provider derived. Any mismatch is a refusal before a byte
   * moves.
   */
  const declaredBucketBindings = (
    input: ApplyInput,
    reserved: ReadonlySet<string>,
  ): readonly SelfhostVersionDataBinding[] => {
    const invalid = (): never => {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version bucket bindings are invalid"),
      );
    };
    const raw = input.spec.bucketBindings;
    if (raw !== undefined && !Array.isArray(raw)) invalid();
    const declared = Array.isArray(raw) ? (raw as readonly JsonValue[]) : [];
    const materialized = input.runtimeBindings ?? [];
    if (declared.length !== materialized.length) invalid();
    if (declared.length === 0) return [];
    if (declared.length > MAX_WORKER_VERSION_DATA_BINDINGS) invalid();
    // A Worker Version inherits its placement from the ModuleWorker it revises,
    // and a bucket realized under another installation is another machine's.
    const installationRef = input.relations?.find((candidate) => candidate.pointer === "/worker")
      ?.deployment?.providerInstallationRef;
    if (!installationRef) invalid();
    const names = new Set<string>(reserved);
    const bindings: SelfhostVersionDataBinding[] = [];
    for (let index = 0; index < materialized.length; index += 1) {
      const service = materialized[index] as ProviderRuntimeBinding | undefined;
      const declaration = isJsonObject(declared[index]) ? (declared[index] as JsonObject) : null;
      const relation = input.relations?.find(
        (candidate) => candidate.pointer === `/bucketBindings/${index}/resource`,
      );
      const material = selfhostEdgeObjectsMaterial(service?.material);
      const name = typeof service?.name === "string" ? service.name : null;
      if (
        !service ||
        service.bindingRef.apiVersion !== SELFHOST_EDGE_OBJECTS_BINDING_REF.apiVersion ||
        service.bindingRef.name !== SELFHOST_EDGE_OBJECTS_BINDING_REF.name ||
        service.bindingRef.version !== SELFHOST_EDGE_OBJECTS_BINDING_REF.version ||
        service.bindingRef.schemaDigest !== SELFHOST_EDGE_OBJECTS_BINDING_REF.schemaDigest ||
        !name ||
        name.length > 64 ||
        !DATA_BINDING_NAME.test(name) ||
        name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX) ||
        names.has(name) ||
        typeof declaration?.name !== "string" ||
        declaration.name !== name ||
        !relation ||
        relation.resource.kind !== "ObjectBucket" ||
        relation.targetUid !== service.targetUid ||
        relation.deployment?.state !== "active" ||
        relation.deployment.providerInstallationRef !== installationRef ||
        !material
      ) {
        invalid();
      }
      names.add(name as string);
      bindings.push({
        kind: "edge.objects",
        name: name as string,
        target: (material as { readonly bucketId: string }).bucketId,
      });
    }
    return bindings;
  };

  /**
   * The forward candidate's Vector bindings are projected from one exact
   * relation, never from a provider-native material object. The relation is
   * already Host-resolved, but this is still the last trusted projection
   * barrier: every identity, placement, Form, Interface, and Binding reference
   * must agree before a scope reaches the immutable Version record.
   */
  const declaredVectorBindings = (
    input: WorkerVersionDeclarationInput & Pick<ApplyInput, "offering">,
    reserved: ReadonlySet<string>,
  ): readonly SelfhostVersionDataBinding[] => {
    const invalid = (): never => {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version vector bindings are invalid"),
      );
    };
    const rawValue = input.spec.vectorBindings;
    if (rawValue === undefined) return [];
    if (Array.isArray(rawValue) && rawValue.length === 0) return [];
    if (
      !Array.isArray(rawValue) ||
      rawValue.length > MAX_WORKER_VERSION_DATA_BINDINGS ||
      input.offering.bindingRefs.filter(isExactSelfhostVectorBindingRef).length !== 1 ||
      !options.vectorIndexStore
    ) {
      invalid();
    }
    const raw = rawValue as readonly JsonValue[];
    const workerRelation = input.relations?.find((candidate) => candidate.pointer === "/worker");
    if (!workerRelation) invalid();
    const resolvedWorkerRelation = workerRelation as NonNullable<typeof workerRelation>;
    const workerDeployment = resolvedWorkerRelation.deployment;
    if (
      resolvedWorkerRelation.resource.kind !== "ModuleWorker" ||
      resolvedWorkerRelation.targetUid !== resolvedWorkerRelation.resource.metadata.uid ||
      resolvedWorkerRelation.resource.metadata.space !== input.identity.space ||
      !workerDeployment ||
      workerDeployment.state !== "active" ||
      workerDeployment.tenantId !== input.identity.tenantRef ||
      workerDeployment.resourceUid !== resolvedWorkerRelation.targetUid
    ) {
      invalid();
    }
    const resolvedWorkerDeployment = workerDeployment as NonNullable<typeof workerDeployment>;
    const names = new Set(reserved);
    const bindings: SelfhostVersionDataBinding[] = [];
    for (let index = 0; index < raw.length; index += 1) {
      const declaration = isJsonObject(raw[index]) ? (raw[index] as JsonObject) : null;
      const resource = isJsonObject(declaration?.resource) ? declaration.resource : null;
      const name = typeof declaration?.name === "string" ? declaration.name : null;
      const relations =
        input.relations?.filter(
          (candidate) => candidate.pointer === `/vectorBindings/${index}/resource`,
        ) ?? [];
      const relation = relations.length === 1 ? relations[0] : undefined;
      const deployment = relation?.deployment;
      const configured = deployment
        ? options.offerings.find((candidate) => candidate.id === deployment.offeringId)
        : undefined;
      const scope =
        relation && deployment
          ? { tenantId: deployment.tenantId, resourceUid: relation.targetUid }
          : null;
      if (
        !name ||
        name.length > 64 ||
        !DATA_BINDING_NAME.test(name) ||
        name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX) ||
        names.has(name) ||
        !resource ||
        !relation ||
        relation.relation !== "/vectorBindings/*/resource" ||
        relation.resource.kind !== "VectorIndex" ||
        relation.resource.metadata.space !== input.identity.space ||
        relation.targetUid !== relation.resource.metadata.uid ||
        !RESOURCE_UID.test(relation.targetUid) ||
        resource.apiVersion !== relation.resource.apiVersion ||
        resource.kind !== relation.resource.kind ||
        resource.name !== relation.resource.metadata.name ||
        !deployment ||
        deployment.state !== "active" ||
        deployment.tenantId !== input.identity.tenantRef ||
        !boundedSelfhostVectorString(deployment.tenantId, 1, 255) ||
        deployment.tenantId.includes("\u0000") ||
        deployment.resourceUid !== relation.targetUid ||
        deployment.providerPackRef !== resolvedWorkerDeployment.providerPackRef ||
        deployment.providerInstallationRef !== resolvedWorkerDeployment.providerInstallationRef ||
        !scope ||
        deployment.nativeId !== selfhostVectorNativeId(scope) ||
        !configured ||
        configured.form.kind !== "VectorIndex" ||
        !sameSelfhostFormRef(configured.form, relation.resource.form.formRef) ||
        configured.providedInterfaces.length !== 1 ||
        !configured.providedInterfaces.every(isExactSelfhostVectorInterfaceRef) ||
        !isExactSelfhostVectorBindingRef(relation.bindingRef)
      ) {
        invalid();
      }
      names.add(name as string);
      bindings.push({
        kind: "edge.vector",
        name: name as string,
        scope: scope as VectorIndexScope,
      });
    }
    return bindings;
  };

  /**
   * Recovery must not resolve a Vector target against today's relation or
   * Offering state. The v6 record is the immutable authority created by the
   * original apply; only the portable declaration's names are checked here.
   */
  const persistedVectorBindings = (
    input: WorkerVersionDeclarationInput & Pick<ApplyInput, "offering">,
    reserved: ReadonlySet<string>,
    recorded: StoredSelfhostVersionBindings | null,
  ): readonly SelfhostVersionDataBinding[] => {
    const rawValue = input.spec.vectorBindings;
    if (rawValue === undefined) return [];
    if (Array.isArray(rawValue) && rawValue.length === 0) return [];
    if (
      !Array.isArray(rawValue) ||
      rawValue.length > MAX_WORKER_VERSION_DATA_BINDINGS ||
      input.offering.bindingRefs.filter(isExactSelfhostVectorBindingRef).length !== 1
    ) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version vector bindings are invalid"),
      );
    }
    const raw = rawValue as readonly JsonValue[];
    const names = new Set(reserved);
    const declarations: { readonly name: string; readonly resource: JsonObject }[] = [];
    for (const value of raw) {
      const declaration = isJsonObject(value) ? (value as JsonObject) : null;
      const resource = isJsonObject(declaration?.resource)
        ? (declaration.resource as JsonObject)
        : null;
      const name = typeof declaration?.name === "string" ? declaration.name : null;
      if (
        !name ||
        name.length > 64 ||
        !DATA_BINDING_NAME.test(name) ||
        name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX) ||
        names.has(name) ||
        !resource ||
        resource.kind !== "VectorIndex" ||
        typeof resource.name !== "string"
      ) {
        throw new SelfhostFailure(
          failed("invalid_spec", "the Worker Version vector bindings are invalid"),
        );
      }
      names.add(name);
      declarations.push({ name, resource });
    }
    const persisted = (recorded?.dataPlane?.bindings ?? []).filter(
      (binding): binding is Extract<SelfhostVersionDataBinding, { readonly kind: "edge.vector" }> =>
        binding.kind === "edge.vector",
    );
    if (persisted.length !== raw.length) {
      // A missing record is handled by recoverWorkerVersionApply's existing
      // one-shot lease-abandon path. A present record with a different vector
      // slot count is a durable declaration mismatch and must never be treated
      // as an empty projection.
      if (recorded === null) return [];
      throw new SelfhostFailure(
        failed("not_found", "the Worker Version vector bindings were not recorded"),
      );
    }
    const byName = new Map(persisted.map((binding) => [binding.name, binding]));
    const bindings: SelfhostVersionDataBinding[] = [];
    for (const { name } of declarations) {
      const stored = name ? byName.get(name) : undefined;
      if (!stored) {
        throw new SelfhostFailure(
          failed("invalid_spec", "the Worker Version vector bindings are invalid"),
        );
      }
      bindings.push(stored);
    }
    return bindings;
  };

  /**
   * What a queue promises about the messages put into it, read from the exact
   * Resource the relation names.
   *
   * Both fields come from the queue's own desired state, which is the only
   * place they exist: `messageRetentionSeconds` is required by the Form and
   * `deliveryDelaySeconds` defaults to none.
   */
  const queueSettings = (
    relation: ProviderRelation | undefined,
  ): SelfhostVersionQueueSettings | undefined => {
    const spec = relation?.resource.spec;
    const retention = spec?.messageRetentionSeconds;
    const delay = spec?.deliveryDelaySeconds ?? 0;
    if (
      typeof retention !== "number" ||
      !Number.isSafeInteger(retention) ||
      retention < 60 ||
      retention > 1_209_600 ||
      typeof delay !== "number" ||
      !Number.isSafeInteger(delay) ||
      delay < 0 ||
      delay > 43_200
    ) {
      return undefined;
    }
    return { messageRetentionSeconds: retention, deliveryDelaySeconds: delay };
  };

  /**
   * Every binding one Version projects, in one place.
   *
   * Namespaces first and buckets after, so a name declared twice is refused by
   * whichever declaration came second rather than by whichever list happened to
   * be walked first. Both halves are purely declarative: they must be able to
   * refuse before a one-shot runtime-input lease is spent.
   */
  const declaredVersionBindings = (
    input: ApplyInput,
    vars: readonly SelfhostVersionBinding[],
    requiredSensitive: readonly string[],
    recorded?: StoredSelfhostVersionBindings | null,
  ): readonly SelfhostVersionDataBinding[] => {
    const reserved = new Set([...vars.map((binding) => binding.name), ...requiredSensitive]);
    const namespaces = declaredDataBindings(input, reserved);
    const buckets = declaredBucketBindings(
      input,
      new Set([...reserved, ...namespaces.map((binding) => binding.name)]),
    );
    const vectorReserved = new Set([
      ...reserved,
      ...namespaces.map((binding) => binding.name),
      ...buckets.map((binding) => binding.name),
    ]);
    const vectors =
      recorded === undefined
        ? declaredVectorBindings(input, vectorReserved)
        : persistedVectorBindings(input, vectorReserved, recorded);
    return [...namespaces, ...buckets, ...vectors];
  };

  /**
   * Fetch-only bindings to another realized ModuleWorker.
   *
   * The Host has already resolved the declaration to a pinned relation, but
   * this is the provider's mutation boundary: the source Worker and target
   * Worker must both be active realizations in this exact tenant, space,
   * Provider Pack, and installation. The persisted target is the provider's
   * stable script plus the pinned Resource UID, never a public endpoint. A
   * WorkerDeployment is intentionally not required here; traffic activation is
   * mutable and is resolved by workerd when an invocation is made.
   */
  const declaredServiceBindings = async (
    input: WorkerVersionDeclarationInput,
    callerScript: string,
    reserved: ReadonlySet<string>,
  ): Promise<readonly SelfhostVersionServiceBinding[]> => {
    const invalid = (): never => {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version service bindings are invalid"),
      );
    };
    const raw = input.spec.serviceBindings;
    if (raw !== undefined && !Array.isArray(raw)) invalid();
    const declared = Array.isArray(raw) ? (raw as readonly JsonValue[]) : [];
    if (declared.length === 0) return [];
    if (declared.length > MAX_WORKER_VERSION_DATA_BINDINGS) invalid();

    const caller = input.relations?.find((candidate) => candidate.pointer === "/worker");
    const callerDeployment = caller?.deployment;
    if (
      !caller ||
      !callerDeployment ||
      caller.resource.kind !== "ModuleWorker" ||
      caller.targetUid !== caller.resource.metadata.uid ||
      caller.resource.metadata.space !== input.identity.space ||
      !RESOURCE_UID.test(caller.resource.metadata.uid) ||
      callerDeployment.state !== "active" ||
      callerDeployment.tenantId !== input.identity.tenantRef ||
      callerDeployment.resourceUid !== caller.targetUid ||
      parseSelfhostNativeId("ModuleWorker", callerDeployment.nativeId)?.script !== callerScript ||
      callerDeployment.outputs.scriptName !== callerScript
    ) {
      return invalid();
    }

    const names = new Set(reserved);
    const bindings: SelfhostVersionServiceBinding[] = [];
    for (let index = 0; index < declared.length; index += 1) {
      const declaration = isJsonObject(declared[index]) ? (declared[index] as JsonObject) : null;
      const resource = isJsonObject(declaration?.resource)
        ? (declaration?.resource as JsonObject)
        : null;
      const relation = input.relations?.find(
        (candidate) => candidate.pointer === `/serviceBindings/${index}/resource`,
      );
      const deployment = relation?.deployment;
      const bindingRef = relation?.bindingRef;
      const name = typeof declaration?.name === "string" ? declaration.name : null;
      if (!name || !resource || !relation || !deployment) return invalid();
      if (
        name.length > 64 ||
        !DATA_BINDING_NAME.test(name) ||
        name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX) ||
        names.has(name) ||
        resource.apiVersion !== relation.resource.apiVersion ||
        resource.kind !== "ModuleWorker" ||
        resource.name !== relation?.resource.metadata.name ||
        relation.relation !== "/serviceBindings/*/resource" ||
        relation.resource.kind !== "ModuleWorker" ||
        relation.resource.metadata.space !== input.identity.space ||
        relation.targetUid !== relation.resource.metadata.uid ||
        !RESOURCE_UID.test(relation.targetUid) ||
        relation.targetUid === caller.targetUid ||
        bindingRef?.apiVersion !== SELFHOST_SERVICE_BINDING_REF.apiVersion ||
        bindingRef.name !== SELFHOST_SERVICE_BINDING_REF.name ||
        bindingRef.version !== SELFHOST_SERVICE_BINDING_REF.version ||
        bindingRef.schemaDigest !== SELFHOST_SERVICE_BINDING_REF.schemaDigest ||
        deployment.state !== "active" ||
        deployment.tenantId !== input.identity.tenantRef ||
        deployment.resourceUid !== relation.targetUid ||
        deployment.providerPackRef !== callerDeployment.providerPackRef ||
        deployment.providerInstallationRef !== callerDeployment.providerInstallationRef
      ) {
        return invalid();
      }
      const target = await scriptOf(input.identity.tenantRef, relation.resource.metadata);
      if (
        parseSelfhostNativeId("ModuleWorker", deployment.nativeId)?.script !== target ||
        deployment.outputs.scriptName !== target
      ) {
        return invalid();
      }
      names.add(name);
      bindings.push({ name, target, targetResourceUid: relation.targetUid });
    }
    return bindings;
  };

  const declaredActorBindings = async (
    input: WorkerVersionDeclarationInput & Pick<ApplyInput, "offering">,
    callerScript: string,
    reserved: ReadonlySet<string>,
  ): Promise<readonly SelfhostVersionActorBinding[]> => {
    const invalid = (): never => {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version Actor bindings are invalid"),
      );
    };
    const raw = input.spec.actorBindings;
    if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) return [];
    const actorNamespace = options.actorNamespace;
    const actorBindingRef =
      actorClassConfiguration?.binding.bindingRef ?? SELFHOST_ACTOR_BINDING_REF;
    const selectedForwardVersionForm = actorClassConfiguration?.binding.versionFormRef ?? null;
    if (
      !Array.isArray(raw) ||
      raw.length > 64 ||
      !actorNamespace ||
      (actorClassConfiguration &&
        (!selectedForwardVersionForm ||
          canonicalJson(input.offering.form) !== canonicalJson(selectedForwardVersionForm))) ||
      input.offering.bindingRefs.filter(
        (ref) => canonicalJson(ref) === canonicalJson(actorBindingRef),
      ).length !== 1
    )
      invalid();
    const declaredBindings = raw as readonly JsonValue[];
    const namespaceRuntime = actorNamespace as NonNullable<typeof actorNamespace>;
    const selectedForwardWorkerForm = actorClassConfiguration?.binding.workerFormRef ?? null;
    const caller = input.relations?.find((candidate) => candidate.pointer === "/worker");
    const callerDeployment = caller?.deployment;
    const callerOffering = callerDeployment
      ? options.offerings.find((candidate) => candidate.id === callerDeployment.offeringId)
      : undefined;
    if (
      !caller ||
      !callerDeployment ||
      caller.resource.kind !== "ModuleWorker" ||
      caller.targetUid !== caller.resource.metadata.uid ||
      caller.resource.metadata.space !== input.identity.space ||
      callerDeployment.state !== "active" ||
      callerDeployment.tenantId !== input.identity.tenantRef ||
      callerDeployment.resourceUid !== caller.targetUid ||
      callerDeployment.providerPackRef !== id ||
      callerDeployment.providerInstallationRef !== "local.primary" ||
      (actorClassConfiguration &&
        (!selectedForwardWorkerForm ||
          !callerOffering ||
          !sameSelfhostFormRef(caller.resource.form.formRef, selectedForwardWorkerForm) ||
          !sameSelfhostFormRef(callerOffering.form, selectedForwardWorkerForm) ||
          !sameSelfhostFormRef(callerOffering.form, caller.resource.form.formRef))) ||
      parseSelfhostNativeId("ModuleWorker", callerDeployment.nativeId)?.script !== callerScript ||
      callerDeployment.outputs.scriptName !== callerScript
    )
      invalid();
    const activeCaller = callerDeployment as NonNullable<typeof callerDeployment>;
    const names = new Set(reserved);
    const bindings: SelfhostVersionActorBinding[] = [];
    for (let index = 0; index < declaredBindings.length; index += 1) {
      const declared = isJsonObject(declaredBindings[index])
        ? (declaredBindings[index] as JsonObject)
        : null;
      const resource = isJsonObject(declared?.resource) ? declared.resource : null;
      const name = typeof declared?.name === "string" ? declared.name : null;
      const relations =
        input.relations?.filter(
          (candidate) => candidate.pointer === `/actorBindings/${index}/resource`,
        ) ?? [];
      const relation = relations.length === 1 ? relations[0] : undefined;
      const deployment = relation?.deployment;
      const offering = deployment
        ? options.offerings.find((candidate) => candidate.id === deployment.offeringId)
        : undefined;
      const selectedForwardActorForm = actorClassConfiguration?.binding.contract.formRef ?? null;
      if (
        !name ||
        name.length > 64 ||
        !DATA_BINDING_NAME.test(name) ||
        name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX) ||
        names.has(name) ||
        !resource ||
        !relation ||
        relation.relation !== "/actorBindings/*/resource" ||
        canonicalJson(relation.bindingRef) !== canonicalJson(actorBindingRef) ||
        relation.resource.kind !== "ActorNamespace" ||
        relation.resource.apiVersion !== "edge.forms.takoform.com" ||
        relation.resource.metadata.space !== input.identity.space ||
        relation.targetUid !== relation.resource.metadata.uid ||
        !RESOURCE_UID.test(relation.targetUid) ||
        resource.apiVersion !== relation.resource.apiVersion ||
        resource.kind !== relation.resource.kind ||
        resource.name !== relation.resource.metadata.name ||
        canonicalJson(relation.resource.form.formRef) !== canonicalJson(offering?.form) ||
        (actorClassConfiguration &&
          (!selectedForwardActorForm ||
            canonicalJson(offering?.form) !== canonicalJson(selectedForwardActorForm))) ||
        !deployment ||
        deployment.state !== "active" ||
        deployment.tenantId !== input.identity.tenantRef ||
        deployment.resourceUid !== relation.targetUid ||
        deployment.providerPackRef !== activeCaller.providerPackRef ||
        deployment.providerInstallationRef !== activeCaller.providerInstallationRef ||
        deployment.nativeId !== `selfhost-actor:${relation.targetUid}` ||
        !offering ||
        offering.form.kind !== "ActorNamespace" ||
        !sameSelfhostFormRef(offering.form, relation.resource.form.formRef) ||
        offering.providedInterfaces.length !== 1
      )
        invalid();
      const target = relation as NonNullable<typeof relation>;
      const publicName = name as string;
      const scope = {
        tenantId: input.identity.tenantRef,
        namespaceResourceUid: target.targetUid,
      };
      let graph: ActorResourceGraph | null;
      let registered: boolean;
      try {
        graph = await namespaceRuntime.readCurrentGraph(scope, AbortSignal.timeout(30_000));
        registered = await namespaceRuntime.hasNamespace(scope);
      } catch {
        throw new SelfhostFailure(
          failed("unavailable", "the Actor namespace authority is unavailable", true),
        );
      }
      if (
        !registered ||
        !graph ||
        graph.tenantId !== scope.tenantId ||
        graph.namespace.uid !== target.targetUid ||
        graph.namespace.address.space !== input.identity.space ||
        graph.namespace.address.name !== target.resource.metadata.name ||
        !offering ||
        !sameSelfhostFormRef(graph.namespace.formRef, offering.form) ||
        graph.namespace.className !== target.resource.spec.className ||
        !DATA_BINDING_NAME.test(graph.namespace.className) ||
        graph.worker.address.space !== input.identity.space ||
        graph.worker.address.apiVersion !==
          (target.resource.spec.worker as JsonObject | undefined)?.apiVersion ||
        graph.worker.address.kind !==
          (target.resource.spec.worker as JsonObject | undefined)?.kind ||
        graph.worker.address.name !== (target.resource.spec.worker as JsonObject | undefined)?.name
      )
        invalid();
      const currentGraph = graph as ActorResourceGraph;
      if (
        actorClassConfiguration &&
        (!selectedForwardWorkerForm ||
          !sameSelfhostFormRef(currentGraph.worker.formRef, selectedForwardWorkerForm))
      ) {
        invalid();
      }
      const graphRef = currentGraph.runtimeClassRef;
      const graphAbi = graphRef === undefined ? null : parseActorAbiRef(graphRef);
      const offeredRef = offering?.providedInterfaces[0];
      const expectedRuntimeClassRef =
        actorClassConfiguration?.binding.contract.runtimeClassRef ?? SELFHOST_ACTOR_INTERFACE_REF;
      if (
        offeredRef === undefined ||
        (actorClassConfiguration
          ? graphAbi?.kind !== "v2" ||
            canonicalJson(graphAbi.ref) !== canonicalJson(expectedRuntimeClassRef)
          : graphRef !== undefined && graphAbi?.kind !== "legacy") ||
        canonicalJson(offeredRef) !== canonicalJson(expectedRuntimeClassRef) ||
        (graphRef !== undefined &&
          canonicalJson(graphRef) !== canonicalJson(expectedRuntimeClassRef))
      )
        invalid();
      names.add(publicName);
      bindings.push({
        name: publicName,
        tenantId: scope.tenantId,
        namespaceResourceUid: scope.namespaceResourceUid,
        workerResourceUid: currentGraph.worker.uid,
        className: currentGraph.namespace.className,
        ...(graphAbi === null ? {} : { runtimeClassRef: graphAbi.ref }),
      });
    }
    return bindings;
  };

  /**
   * The events the version says its module answers.
   *
   * Recorded for every Version now, because a Cron Trigger or a Queue Consumer
   * is attached long after the Version was published and the wrapper that
   * receives the event has to re-export exactly these.
   */
  const declaredHandlers = (spec: JsonObject): readonly SelfhostWorkerHandlerName[] => {
    const declared = spec.handlers;
    if (!Array.isArray(declared) || declared.length < 1) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version declares no event handlers"),
      );
    }
    const handlers = declared.filter(
      (handler): handler is SelfhostWorkerHandlerName =>
        typeof handler === "string" &&
        (SELFHOST_WORKER_HANDLER_NAMES as readonly string[]).includes(handler),
    );
    if (handlers.length !== declared.length || new Set(handlers).size !== handlers.length) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version event handlers are invalid"),
      );
    }
    return [...handlers].sort();
  };

  /** Artifact identities shared by apply, recovery, and adoption; no artifact or secret reads. */
  const declaredVersionArtifacts = (
    input: Pick<ApplyInput, "spec" | "relations">,
  ): Pick<SelfhostVersionMaterializationRequest, "manifestDigest" | "assets"> => {
    const bundle = relationResource(input.relations, "/bundle", "WorkerBundle");
    const manifestDigest =
      typeof bundle?.spec.manifestDigest === "string" ? bundle.spec.manifestDigest : null;
    if (!manifestDigest) {
      throw new SelfhostFailure(failed("invalid_spec", "the Worker Version is incomplete"));
    }
    const assetsSpec =
      typeof input.spec.assets === "object" && input.spec.assets !== null
        ? (input.spec.assets as JsonObject)
        : null;
    if (!assetsSpec) return { manifestDigest };
    if (
      (assetsSpec.notFoundHandling !== "none" &&
        assetsSpec.notFoundHandling !== "single_page_application") ||
      typeof assetsSpec.runWorkerFirst !== "boolean"
    ) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Version asset routing declaration is invalid"),
      );
    }
    const assetBundle = relationResource(input.relations, "/assets/bundle", "StaticAssetBundle");
    const assetsDigest =
      typeof assetBundle?.spec.manifestDigest === "string" ? assetBundle.spec.manifestDigest : null;
    if (!assetsDigest) {
      throw new SelfhostFailure(failed("invalid_spec", "the Static Asset Bundle is unavailable"));
    }
    return {
      manifestDigest,
      assets: {
        manifestDigest: assetsDigest,
        notFoundHandling:
          assetsSpec.notFoundHandling === "single_page_application"
            ? "single-page-application"
            : "none",
        runWorkerFirst: assetsSpec.runWorkerFirst,
      },
    };
  };

  /**
   * Records the environment and the declared handlers for one immutable
   * version.
   *
   * Written for every version, including one that declares nothing: the
   * handlers and the event token are facts about the Version that a Consumer or
   * a Trigger attached later has no other way to learn. It changes no rendered
   * byte — a version with no binding and no attachment still publishes the
   * exact configuration it published before this Host could project any.
   */
  const writeVersionBindings = async (
    script: string,
    versionId: string,
    set: SelfhostVersionBindingSet,
    marker?: SelfhostRuntimeInputMarker,
  ): Promise<void> => {
    await bindingStoreOperation(() => versionBindings.write(script, versionId, set, marker));
  };

  const applyModuleWorker = async (input: ApplyInput): Promise<ProviderTicket> => {
    const script = await scriptOf(input.identity.tenantRef, {
      space: input.identity.space,
      name: input.identity.name,
    });
    return succeeded({
      nativeId: nativeId(input, `selfhost-worker:${script}`),
      observed: { scriptName: script, allocated: true },
      outputs: { scriptName: script },
    });
  };

  /** No environment, authority, or artifact resolver crosses this runtime seam. */
  const verifyPreparedWorkerModule = async (
    prepared: PreparedSelfhostVersionMaterialization,
    handlers: readonly SelfhostWorkerHandlerName[],
  ): Promise<ProviderTicket | null> => {
    if (typeof options.runtime.inspectModule !== "function") {
      return failed("unavailable", "the Worker module verifier is unavailable", true);
    }
    try {
      const modules = await Promise.all(
        prepared.meta.modules.map(async (entry) => {
          const bytes = prepared.modules.get(entry.path);
          if (!bytes || bytes.byteLength !== entry.size) {
            throw new Error("prepared_worker_module_missing");
          }
          return {
            name: entry.path,
            // prepare already checked the artifact's declared digest. This
            // snapshot uses exact byte identity even for retained pre-canonical
            // local manifests; their resource identity is not rewritten.
            digest: await bytesDigest(bytes),
            mediaType: entry.mediaType ?? "application/javascript+module",
            bytes,
          };
        }),
      );
      const result = await options.runtime.inspectModule({
        mainModule: prepared.meta.mainModule,
        modules,
        declaredHandlers: handlers,
      });
      if (result.outcome === "valid") return null;
      if (result.outcome === "invalid") {
        return failed(
          "invalid_spec",
          `the Worker module failed ${result.error}; declared handlers: ${handlers.join(", ") || "(none)"}`,
        );
      }
    } catch {
      // Neither an operational exception nor a missing verifier proves that
      // customer code is invalid. They also must never authorize publication.
    }
    return failed("unavailable", "the Worker module could not be verified", true);
  };

  const applyWorkerVersion = async (input: ApplyInput): Promise<ProviderTicket> => {
    if (input.previous) return failed("invalid_spec", "Worker Versions are immutable");
    const requiredSensitive = sensitiveBindingNames(input.spec.requiredSensitiveVars);
    if (!requiredSensitive) {
      return failed("invalid_spec", "the sensitive Worker binding declaration is invalid");
    }
    assertSupportedClassBindings(input.spec, input.offering, input.operationId);
    const runtimeInputTarget = sensitiveTarget(input);
    if (requiredSensitive.length > 0 && !claimAvailable(input, runtimeInputTarget)) {
      return failed("denied", "required sensitive Worker runtime inputs are unavailable");
    }
    const workerRelation = input.relations?.find((candidate) => candidate.pointer === "/worker");
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    if (
      !worker ||
      !workerRelation ||
      workerRelation.targetUid !== worker.metadata.uid ||
      worker.metadata.space !== input.identity.space ||
      !RESOURCE_UID.test(worker.metadata.uid)
    ) {
      return failed("invalid_spec", "the Worker Version is incomplete");
    }
    const artifacts = declaredVersionArtifacts(input);
    const script = await scriptOf(input.identity.tenantRef, worker.metadata);
    const versionId = await versionIdOf(input.identity.tenantRef, {
      space: input.identity.space,
      name: input.identity.name,
    });
    const vars = declaredVars(input.spec);
    // Resolved before the lease is acquired, because everything here is a
    // declarative refusal and a refusal after dispatch would strand the
    // operation key with its ciphertext already erased.
    const dataBindings = declaredVersionBindings(input, vars, requiredSensitive);
    const serviceBindings = await declaredServiceBindings(
      input,
      script,
      new Set([
        ...vars.map((binding) => binding.name),
        ...requiredSensitive,
        ...dataBindings.map((binding) => binding.name),
      ]),
    );
    const actorBindings = await declaredActorBindings(
      input,
      script,
      new Set([
        ...vars.map((binding) => binding.name),
        ...requiredSensitive,
        ...dataBindings.map((binding) => binding.name),
        ...serviceBindings.map((binding) => binding.name),
      ]),
    );
    const workflowBindings = await declaredWorkflowBindings(
      input,
      script,
      new Set([
        ...vars.map((binding) => binding.name),
        ...requiredSensitive,
        ...dataBindings.map((binding) => binding.name),
        ...serviceBindings.map((binding) => binding.name),
        ...actorBindings.map((binding) => binding.name),
      ]),
    );
    if (
      actorBindings.length > 0 &&
      (!input.identity.uid || !RESOURCE_UID.test(input.identity.uid))
    ) {
      return failed("invalid_spec", "the Worker Version has no exact Resource UID");
    }
    if (actorBindings.length > 0 && (!runtime.publish || !runtime.publishActorDeployment)) {
      return failed(
        "unavailable",
        "the Actor Version needs a capacity-qualified weighted runtime",
        true,
      );
    }
    if (dataBindings.length > 0 && !options.dataPlaneAddress) {
      return failed(
        "denied",
        "this deployment serves no data plane, so the Worker Version's bindings cannot be projected",
      );
    }
    const handlers = declaredHandlers(input.spec);
    const dataPlane = dataBindings.length > 0 ? { bindings: dataBindings } : undefined;

    let prepared: PreparedSelfhostVersionMaterialization;
    try {
      prepared = await versionMaterializer.prepare({
        tenantRef: input.identity.tenantRef,
        script,
        versionId,
        ...artifacts,
      });
    } catch (error) {
      if (error instanceof SelfhostVersionMaterializationError) {
        return failed(error.code, materializationMessage(error), error.code === "unavailable");
      }
      throw error;
    }
    const retained = await readVersionSnapshot(script, versionId);
    if (retained.state === "present") {
      const failure = assetContractFailure(retained.prepared);
      if (failure) return failure;
    }
    if (hasUnknownAssetMedia(prepared)) {
      return failed("invalid_spec", "the static asset manifest has no media type for every file");
    }
    const verificationFailure = await verifyPreparedWorkerModule(prepared, handlers);
    if (verificationFailure) return verificationFailure;
    let externalServices: ReturnType<typeof standardServices.materialize>;
    try {
      externalServices = standardServices.materialize(
        input.spec,
        input.standardServices ?? [],
        new Set([
          ...vars.map(({ name }) => name),
          ...requiredSensitive,
          ...dataBindings.map(({ name }) => name),
          ...serviceBindings.map(({ name }) => name),
          ...actorBindings.map(({ name }) => name),
          ...workflowBindings.map(({ name }) => name),
        ]),
      );
    } catch (error) {
      if (error instanceof SelfhostStandardServiceError) return failed("denied", error.message);
      throw error;
    }
    if (serviceBindings.length > 0 || actorBindings.length > 0 || workflowBindings.length > 0) {
      const existing = await readVersionBindings(script, versionId);
      if (
        existing &&
        (existing.workerResourceUid === undefined ||
          existing.serviceBindings === undefined ||
          (actorBindings.length > 0 && !existing.actorBindings) ||
          (workflowBindings.length > 0 && !existing.workflowBindings))
      ) {
        return failed(
          "invalid_spec",
          "the Worker Version predates service bindings on this Host; publish a new Version",
        );
      }
    }
    if (requiredSensitive.length > 0 && (await readVersionBindings(script, versionId))) {
      return failed("conflict", "the Worker Version already has sensitive native bindings");
    }

    // The lease is claimed only after the credential-free module check, and
    // before anything is materialized, so a Worker Version
    // whose secrets this Host cannot obtain leaves nothing behind on disk.
    let lease: ProviderRuntimeInputLease | undefined;
    if (requiredSensitive.length > 0 && runtimeInputTarget) {
      try {
        lease = await (runtimeInputs as ProviderRuntimeInputLeasePort).acquire({
          organizationId: input.identity.tenantRef,
          operationId: input.operationId,
          resourceUid: input.identity.uid as string,
          reference: input.operationKey as string,
          target: runtimeInputTarget,
          bindingNames: requiredSensitive,
          publicApply: input.publicApply as ProviderRuntimeInputPublicApply,
        });
      } catch (error) {
        return runtimeInputFailure(error, "acquire");
      }
      if (!exactRuntimeInputBindings(lease.bindings, requiredSensitive)) {
        const aborted = await abortRuntimeLease(lease);
        return (
          aborted ?? failed("denied", "required sensitive Worker runtime inputs are unavailable")
        );
      }
    }

    const sensitiveVars: readonly SelfhostVersionBinding[] = lease
      ? requiredSensitive.map((name) => ({
          name,
          value: lease.bindings[name] as string,
          kind: "text" as const,
        }))
      : [];
    // Everything the environment can be refused for without touching a disk —
    // shape, grammar, ordering, and a `vars` name colliding with a sensitive one
    // — is decided here, while the lease can still be aborted. A declarative
    // refusal after dispatch would strand the operation key: the ciphertext is
    // gone, the handoff is not replaceable, and the same plan-derived key comes
    // back on every retry.
    let bindingSet: SelfhostVersionBindingSet;
    try {
      bindingSet = normalizeSelfhostVersionBindingSet({
        workerResourceUid: worker.metadata.uid,
        handlers,
        vars,
        sensitiveVars,
        ...(lease ? { runtimeInputGeneration: lease.preparation.generation } : {}),
        serviceBindings,
        ...(actorBindings.length > 0
          ? { workerVersionResourceUid: input.identity.uid, actorBindings }
          : {}),
        ...(workflowBindings.length > 0
          ? { workerVersionResourceUid: input.identity.uid, workflowBindings }
          : {}),
        ...(externalServices.length > 0 ? { externalServices } : {}),
        ...(dataPlane ? { dataPlane } : {}),
      });
    } catch (error) {
      if (!(error instanceof SelfhostVersionBindingStoreError)) throw error;
      const aborted = lease ? await abortRuntimeLease(lease) : null;
      return aborted ?? failed("invalid_spec", "the Worker Version environment is invalid");
    }

    const runtimeInputMarker: SelfhostRuntimeInputMarker | undefined =
      lease && runtimeInputTarget
        ? {
            ...runtimeInputMarkerIdentity(input, runtimeInputTarget),
            generation: lease.preparation.generation,
          }
        : undefined;
    let materialized: Awaited<ReturnType<typeof versionMaterializer.materialize>>;
    try {
      materialized = await versionMaterializer.materialize(
        {
          tenantRef: input.identity.tenantRef,
          script,
          versionId,
          ...artifacts,
        },
        prepared,
      );
    } catch (error) {
      const aborted = lease ? await abortRuntimeLease(lease) : null;
      if (aborted) return aborted;
      if (error instanceof SelfhostVersionMaterializationError) {
        return failed(error.code, materializationMessage(error), error.code === "unavailable");
      }
      throw error;
    }

    if (runtimeInputMarker) {
      try {
        await bindingStoreOperation(() =>
          versionBindings.pinRuntimeInput(script, versionId, runtimeInputMarker),
        );
      } catch (error) {
        const aborted = await abortRuntimeLease(lease as ProviderRuntimeInputLease);
        if (aborted) return aborted;
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      }
    }

    // On this Host the "provider request" is the write itself: the values reach
    // a durable file and nothing else. Dispatch therefore happens immediately
    // before that write and after everything that could still refuse.
    let dispatched: ProviderRuntimeInputDispatchedLease | undefined;
    if (lease) {
      try {
        dispatched = await lease.dispatch();
      } catch (error) {
        return runtimeInputFailure(error, "dispatch");
      }
    }
    try {
      await writeVersionBindings(script, versionId, bindingSet, runtimeInputMarker);
    } catch (error) {
      if (dispatched && error instanceof SelfhostFailure) {
        return failed("unavailable", "the Worker Version environment did not settle", true);
      }
      throw error;
    }

    // Authoritative readback: what this machine will actually serve, re-read
    // from disk rather than assumed from what was just written.
    const recorded = await readVersionBindings(script, versionId);
    const inspected = await inspectVersion(script, versionId);
    if (
      inspected.state !== "present" ||
      inspected.digest !== materialized.materializationDigest ||
      !sameVersionDeclaration(
        recorded,
        worker.metadata.uid,
        input.identity.uid,
        handlers,
        vars,
        requiredSensitive,
        dataBindings,
        serviceBindings,
        actorBindings,
        workflowBindings,
        input.spec,
      ) ||
      (lease && recorded?.runtimeInputGeneration !== lease.preparation.generation)
    ) {
      return failed("unavailable", "the Worker Version did not settle on this machine", true);
    }
    if (workflowBindings.length > 0) {
      await assertExistingWorkflowPin(
        input.identity.tenantRef,
        input.identity.uid as string,
        script,
        versionId,
        recorded,
      );
    }
    if (dispatched && runtimeInputMarker) {
      try {
        await dispatched.settle(
          await versionRuntimeInputReceiptDigest({
            script,
            versionId,
            materializationDigest: inspected.digest,
            bindingsDigest: recorded?.digest ?? null,
            bindingNames: requiredSensitive,
            generation: runtimeInputMarker.generation,
          }),
        );
      } catch (error) {
        return runtimeInputFailure(error, "settle");
      }
    }

    return succeeded({
      nativeId: nativeId(input, `selfhost-version:${script}:${versionId}`),
      observed: {
        scriptName: script,
        versionId,
        materializationDigest: materialized.materializationDigest,
        // Names only, and only when there are any: an environment is not
        // identity, and an empty declaration must observe as it always did.
        ...(vars.length > 0 ? { varNames: vars.map((binding) => binding.name) } : {}),
        ...(requiredSensitive.length > 0 ? { sensitiveVarNames: requiredSensitive } : {}),
        ...(dataBindings.length > 0
          ? { dataBindingNames: dataBindings.map((binding) => binding.name) }
          : {}),
        ...(serviceBindings.length > 0
          ? { serviceBindingNames: serviceBindings.map((binding) => binding.name) }
          : {}),
        ...(workflowBindings.length > 0
          ? { workflowBindingsDigest: recorded?.digest as string }
          : {}),
      },
      outputs: {
        scriptName: script,
        versionId,
        materializationDigest: materialized.materializationDigest,
      },
    });
  };

  /**
   * Apply acknowledgement recovery is read-only. Re-resolve the exact
   * artifact closure to derive its expected digest, then inspect the local
   * directory; never route an uncertain recovery back through `apply`.
   */
  const recoverWorkerVersionApply = async (input: ApplyInput): Promise<ProviderTicket> => {
    if (input.previous) return failed("invalid_spec", "Worker Versions are immutable");
    const requiredSensitive = sensitiveBindingNames(input.spec.requiredSensitiveVars);
    if (!requiredSensitive) {
      return failed("invalid_spec", "the sensitive Worker binding declaration is invalid");
    }
    assertSupportedClassBindings(input.spec, input.offering, input.operationId);
    const runtimeInputTarget = sensitiveTarget(input);
    if (requiredSensitive.length > 0 && !leasesAvailable(input, runtimeInputTarget)) {
      return failed("denied", "required sensitive Worker runtime inputs are unavailable");
    }
    const workerRelation = input.relations?.find((candidate) => candidate.pointer === "/worker");
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    if (
      !worker ||
      !workerRelation ||
      workerRelation.targetUid !== worker.metadata.uid ||
      worker.metadata.space !== input.identity.space ||
      !RESOURCE_UID.test(worker.metadata.uid)
    ) {
      return failed("invalid_spec", "the Worker Version is incomplete");
    }
    const artifacts = declaredVersionArtifacts(input);
    const script = await scriptOf(input.identity.tenantRef, worker.metadata);
    const versionId = await versionIdOf(input.identity.tenantRef, {
      space: input.identity.space,
      name: input.identity.name,
    });
    const vars = declaredVars(input.spec);
    const recorded = await readVersionBindings(script, versionId);
    // Resolved before the lease is acquired, because everything here is a
    // declarative refusal and a refusal after dispatch would strand the
    // operation key with its ciphertext already erased.
    const dataBindings = declaredVersionBindings(input, vars, requiredSensitive, recorded);
    const serviceBindings = await declaredServiceBindings(
      input,
      script,
      new Set([
        ...vars.map((binding) => binding.name),
        ...requiredSensitive,
        ...dataBindings.map((binding) => binding.name),
      ]),
    );
    const actorBindings = await declaredActorBindings(
      input,
      script,
      new Set([
        ...vars.map((binding) => binding.name),
        ...requiredSensitive,
        ...dataBindings.map((binding) => binding.name),
        ...serviceBindings.map((binding) => binding.name),
      ]),
    );
    const workflowBindings = await declaredWorkflowBindings(
      input,
      script,
      new Set([
        ...vars.map((binding) => binding.name),
        ...requiredSensitive,
        ...dataBindings.map((binding) => binding.name),
        ...serviceBindings.map((binding) => binding.name),
        ...actorBindings.map((binding) => binding.name),
      ]),
    );
    if (dataBindings.length > 0 && !options.dataPlaneAddress) {
      return failed(
        "denied",
        "this deployment serves no data plane, so the Worker Version's bindings cannot be projected",
      );
    }
    const handlers = declaredHandlers(input.spec);
    let expected: Awaited<ReturnType<typeof versionMaterializer.prepare>>;
    try {
      expected = await versionMaterializer.prepare({
        tenantRef: input.identity.tenantRef,
        script,
        versionId,
        ...artifacts,
      });
    } catch (error) {
      if (error instanceof SelfhostVersionMaterializationError) {
        return failed(error.code, materializationMessage(error), error.code === "unavailable");
      }
      throw error;
    }
    const materialized = await readVersionSnapshot(script, versionId);
    if (materialized.state === "present") {
      const failure = assetContractFailure(materialized.prepared);
      if (failure) return failure;
    }
    let originalMarker: SelfhostRuntimeInputMarker | undefined;
    if (requiredSensitive.length > 0 && runtimeInputTarget) {
      try {
        const identity = runtimeInputMarkerIdentity(input, runtimeInputTarget);
        const retained = await bindingStoreOperation(() =>
          versionBindings.readRuntimeInput(script, versionId, identity),
        );
        if (!retained || (recorded && retained.state === "closed")) {
          return failed("conflict", "the Worker Version runtime-input generation is ambiguous");
        }
        originalMarker = { ...identity, generation: retained.generation };
        if (recorded && recorded.runtimeInputGeneration !== retained.generation) {
          return failed("conflict", "the Worker Version runtime-input generation is mismatched");
        }
        if (!recorded) {
          const closed = await bindingStoreOperation(() =>
            versionBindings.closeAbsentRuntimeInput(
              script,
              versionId,
              originalMarker as SelfhostRuntimeInputMarker,
            ),
          );
          if (!closed) {
            return failed(
              "unavailable",
              "the Worker Version environment outcome is indeterminate",
              true,
            );
          }
        }
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      }
    }
    // Readback-only from here down. Recovery never materializes, never writes a
    // binding, and never asks for the values again: a dispatched handoff has
    // already erased its ciphertext, and a second dispatch is not a thing this
    // seam can do.
    if (!recorded && originalMarker && runtimeInputTarget) {
      // The local closure was committed under the same cross-process lock as
      // the native binding writer. Abandon accepts both claimed and dispatched
      // original generations; recover would refuse a crash before dispatch.
      try {
        await (runtimeInputs as ProviderRuntimeInputLeasePort).abandon?.({
          organizationId: input.identity.tenantRef,
          operationId: input.operationId,
          resourceUid: input.identity.uid as string,
          reference: input.operationKey as string,
          target: runtimeInputTarget,
          bindingNames: requiredSensitive,
          expectedGeneration: originalMarker.generation,
        });
      } catch (error) {
        return runtimeInputFailure(error, "abort");
      }
    }
    let recoveryLease: ProviderRuntimeInputRecoveryLease | undefined;
    if (recorded && requiredSensitive.length > 0 && runtimeInputTarget) {
      try {
        recoveryLease = await (runtimeInputs as ProviderRuntimeInputLeasePort).recover({
          organizationId: input.identity.tenantRef,
          operationId: input.operationId,
          resourceUid: input.identity.uid as string,
          reference: input.operationKey as string,
          target: runtimeInputTarget,
          bindingNames: requiredSensitive,
          expectedGeneration: (originalMarker as SelfhostRuntimeInputMarker).generation,
        });
      } catch (error) {
        return runtimeInputFailure(error, "recover");
      }
      if (
        !sameStrings(recoveryLease.bindingNames, requiredSensitive) ||
        recoveryLease.preparation.generation !== originalMarker?.generation
      ) {
        return failed("denied", "required sensitive Worker runtime inputs are unavailable");
      }
    }
    // Proven absence, and the only shape of it this Host can prove: no file on
    // this machine holds these values. The binding record is the only place they
    // ever land here — the version directory is materialized before dispatch and
    // never carries a value — so its absence is the proof, whether or not that
    // directory exists. Requiring both is what used to strand a handoff whose
    // write failed after dispatch: the directory was there, `abandon` was
    // skipped, and the plan-derived operation key could never be prepared again.
    // Revoking the handoff is what lets the ordinary retry re-prepare it.
    if (materialized.state === "absent") {
      return failed("not_found", "the Worker Version is not materialized");
    }
    if (materialized.state === "corrupt") {
      return failed("provider_error", "the Worker Version materialization is corrupt");
    }
    if (!sameSelfhostVersionSnapshot(materialized.prepared, expected)) {
      return failed(
        "conflict",
        "the committed Worker Version materialization conflicts with this recovery",
      );
    }
    if (
      dataBindings.some((binding) => binding.kind === "edge.vector") &&
      !options.vectorIndexStore
    ) {
      return failed("unavailable", "the VectorIndex data plane is unavailable", true);
    }
    if (
      !sameVersionDeclaration(
        recorded,
        worker.metadata.uid,
        input.identity.uid,
        handlers,
        vars,
        requiredSensitive,
        dataBindings,
        serviceBindings,
        actorBindings,
        workflowBindings,
        input.spec,
      ) ||
      (recoveryLease && recorded?.runtimeInputGeneration !== recoveryLease.preparation.generation)
    ) {
      return failed("not_found", "the Worker Version environment was not recorded");
    }
    if (workflowBindings.length > 0) {
      await assertExistingWorkflowPin(
        input.identity.tenantRef,
        input.identity.uid as string,
        script,
        versionId,
        recorded,
      );
    }
    const verificationFailure = await verifyPreparedWorkerModule(materialized.prepared, handlers);
    if (verificationFailure) return verificationFailure;
    if (recoveryLease) {
      try {
        await recoveryLease.settle(
          await versionRuntimeInputReceiptDigest({
            script,
            versionId,
            materializationDigest: materialized.prepared.materializationDigest,
            bindingsDigest: recorded?.digest ?? null,
            bindingNames: requiredSensitive,
            generation: recoveryLease.preparation.generation,
          }),
        );
      } catch (error) {
        return runtimeInputFailure(error, "settle");
      }
    }
    return succeeded({
      nativeId: nativeId(input, `selfhost-version:${script}:${versionId}`),
      observed: {
        scriptName: script,
        versionId,
        materialized: true,
        materializationDigest: materialized.prepared.materializationDigest,
        ...(vars.length > 0 ? { varNames: vars.map((binding) => binding.name) } : {}),
        ...(requiredSensitive.length > 0 ? { sensitiveVarNames: requiredSensitive } : {}),
        ...(dataBindings.length > 0
          ? { dataBindingNames: dataBindings.map((binding) => binding.name) }
          : {}),
        ...(serviceBindings.length > 0
          ? { serviceBindingNames: serviceBindings.map((binding) => binding.name) }
          : {}),
        ...(workflowBindings.length > 0
          ? { workflowBindingsDigest: recorded?.digest as string }
          : {}),
      },
      outputs: {
        scriptName: script,
        versionId,
        materializationDigest: materialized.prepared.materializationDigest,
      },
    });
  };

  const declaredWorkerDeployment = async (
    input: Pick<ApplyInput, "identity" | "spec" | "relations">,
  ): Promise<{
    readonly script: string;
    readonly workerResourceUid: string;
    readonly versions: readonly SelfhostWeightedVersion[];
  }> => {
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    const workerRelation = input.relations?.find((candidate) => candidate.pointer === "/worker");
    const declared = Array.isArray(input.spec.versions) ? input.spec.versions : [];
    if (
      !worker ||
      !workerRelation ||
      workerRelation.targetUid !== worker.metadata.uid ||
      worker.metadata.space !== input.identity.space ||
      !RESOURCE_UID.test(worker.metadata.uid) ||
      declared.length < 1 ||
      declared.length > 8
    ) {
      throw new SelfhostFailure(failed("invalid_spec", "the Worker Deployment is incomplete"));
    }
    const script = await scriptOf(input.identity.tenantRef, worker.metadata);
    const weighted: SelfhostWeightedVersion[] = [];
    for (let index = 0; index < declared.length; index += 1) {
      const pointer = `/versions/${index}/workerVersion`;
      const version = relationResource(input.relations, pointer, "WorkerVersion");
      const relation = input.relations?.find((candidate) => candidate.pointer === pointer);
      const entry =
        typeof declared[index] === "object" &&
        declared[index] !== null &&
        !Array.isArray(declared[index])
          ? (declared[index] as JsonObject)
          : null;
      const weight = entry?.weight;
      if (
        !version ||
        !relation ||
        relation.targetUid !== version.metadata.uid ||
        version.metadata.space !== input.identity.space ||
        !RESOURCE_UID.test(version.metadata.uid) ||
        typeof weight !== "number" ||
        !Number.isSafeInteger(weight)
      ) {
        throw new SelfhostFailure(
          failed("invalid_spec", "a deployed version does not belong to this Worker"),
        );
      }
      weighted.push({
        versionId: await versionIdOf(input.identity.tenantRef, version.metadata),
        workerVersionUid: version.metadata.uid,
        weight,
      });
    }
    let versions: readonly SelfhostWeightedVersion[];
    try {
      versions = canonicalSelfhostWeightedVersions(weighted);
    } catch {
      throw new SelfhostFailure(
        failed("invalid_spec", "the Worker Deployment weights and Versions are invalid"),
      );
    }
    return { script, workerResourceUid: worker.metadata.uid, versions };
  };

  const applyWorkerDeployment = async (input: ApplyInput): Promise<ProviderTicket> => {
    const desired = await declaredWorkerDeployment(input);
    if (!runtime.publish && desired.versions.length > 1) {
      return failed("unavailable", "the Worker runtime cannot publish weighted Deployments");
    }
    for (const version of desired.versions) {
      await preflightVersionAssetContract(desired.script, version.versionId);
    }
    const script = desired.script;
    const current = await readScriptState(script);
    const { activeVersion: _legacyActiveVersion, ...retained } = current.state;
    const next: SelfhostScriptState & {
      readonly deployment: NonNullable<SelfhostScriptState["deployment"]>;
    } = {
      ...retained,
      deployment: { versions: desired.versions },
    };
    // Full materialization, bindings, module inspection, event gates, and
    // service UID fencing are prepared before durable activation state moves.
    const preparedPublication = runtime.publish
      ? await prepareWeightedRuntimePublication(script, next)
      : null;
    const preparedWorkerResourceUid = preparedPublication
      ? preparedPublication.workerResourceUid
      : (
          await prepareRuntimeVersion(
            script,
            desired.versions[0]?.versionId as string,
            next,
            await runtimeGeneration(script, next),
            false,
          )
        ).workerResourceUid;
    if (preparedWorkerResourceUid !== desired.workerResourceUid) {
      return failed("invalid_spec", "the deployed Versions do not belong to this Worker");
    }
    const actorDeployment =
      preparedPublication?.versions.some((version) => version.site.actorForward !== undefined) ??
      false;
    const publishActorDeployment = runtime.publishActorDeployment?.bind(runtime);
    if (actorDeployment && (!publishActorDeployment || !preparedPublication)) {
      return failed("unavailable", "the Actor deployment capacity owner is unavailable", true);
    }
    try {
      if (actorDeployment && preparedPublication && publishActorDeployment) {
        // The runtime owns one activation queue from complete-graph reservation
        // through this Provider-owned CAS and pointer publication. Capacity
        // refusal happens before any desired-state write; later reload failure
        // retains the ordinary recoverable desired-state semantics.
        await runtimeOperation(() =>
          publishActorDeployment(script, preparedPublication, async () => {
            await writeScriptState(script, current, next);
          }),
        );
        await probeReadiness(
          script,
          createHash("sha256").update(preparedPublication.generation, "utf8").digest("hex"),
        );
      } else {
        await writeScriptState(script, current, next);
        await publishScript(script);
      }
    } catch (error) {
      if (error instanceof SelfhostFailure) return error.ticket;
      throw error;
    }
    return succeeded({
      nativeId: nativeId(input, `selfhost-deployment:${script}`),
      observed: {
        scriptName: script,
        ...(desired.versions.length === 1
          ? { activeVersionId: desired.versions[0]?.versionId as string }
          : {}),
        versions: desired.versions.map(({ versionId, weight }) => ({ versionId, weight })),
      },
      outputs: {},
    });
  };

  const applyWorkerEndpoint = async (input: ApplyInput): Promise<ProviderTicket> => {
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    if (!worker) return failed("invalid_spec", "the Worker Endpoint is incomplete");
    const script = await scriptOf(input.identity.tenantRef, worker.metadata);
    const address = endpointAddress(input);
    const current = await readScriptState(script);
    await preflightDeploymentAssets(script, current.state);
    if (current.state.endpointHostname !== address.hostname) {
      const next = {
        ...current.state,
        endpointHostname: address.hostname,
      };
      if (next.deployment) {
        await preflightRuntimeDeployment(script, {
          ...next,
          deployment: next.deployment,
        });
      }
      await writeScriptState(script, current, next);
    }
    // Desired state may already contain this endpoint after a process died
    // during the previous republish. Reconcile runtime truth on every retry;
    // checking only the durable value would turn a failed reload into a false
    // success response.
    if (hasDeployment(current.state)) {
      try {
        await publishScript(script);
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      }
    }
    return succeeded({
      nativeId: nativeId(input, `selfhost-endpoint:${script}:${address.hostname}`),
      observed: {
        enabled: true,
        scriptName: script,
        assignmentDigest: address.assignmentDigest,
      },
      outputs: { hostname: address.hostname, url: address.url },
    });
  };

  const applyWorkerCustomDomain = async (input: ApplyInput): Promise<ProviderTicket> => {
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    const hostname =
      typeof input.spec.hostname === "string"
        ? input.spec.hostname.toLowerCase().replace(/\.$/u, "")
        : null;
    if (!worker || !hostname) return failed("invalid_spec", "the custom domain is incomplete");
    if (!serves(hostname)) {
      return failed(
        "invalid_spec",
        `this deployment does not serve ${hostname}; it answers only for the suffixes it was configured with`,
      );
    }
    const script = await scriptOf(input.identity.tenantRef, worker.metadata);
    const current = await readScriptState(script);
    await preflightDeploymentAssets(script, current.state);
    if (!current.state.domains.includes(hostname)) {
      const next = {
        ...current.state,
        domains: [...current.state.domains, hostname],
      };
      if (next.deployment) {
        await preflightRuntimeDeployment(script, {
          ...next,
          deployment: next.deployment,
        });
      }
      await writeScriptState(script, current, next);
    }
    // As with endpoint attachment, a committed domain is not proof that the
    // runtime accepted the corresponding route. Always retry publication while
    // a version is active, even when the desired domain list is unchanged.
    if (hasDeployment(current.state)) {
      try {
        await publishScript(script);
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      }
    }
    return succeeded({
      nativeId: nativeId(input, `selfhost-domain:${hostname}`),
      observed: { hostname, scriptName: script },
      outputs: {},
    });
  };

  /**
   * The exact queue one relation names, as this provider deployed it.
   *
   * Resolved through the Deployment rather than derived from the declaration:
   * the native id this provider minted and the output it published both have to
   * name the same queue, so a relation another provider deployed is refused
   * rather than guessed at.
   */
  const attachedQueue = (
    input: { readonly relations?: readonly ProviderRelation[] },
    pointer: string,
  ): (SelfhostQueueTarget & { readonly queueName: string }) | null => {
    const relation = input.relations?.find((candidate) => candidate.pointer === pointer);
    const queue = selfhostNamespaceTarget(
      relation,
      "selfhost-queue",
      "AtLeastOnceQueue",
      databasePath,
    );
    const settings = queueSettings(relation);
    const queueName = relation?.resource.metadata.name;
    return queue && settings && isSelfhostPortableQueueName(queueName)
      ? { queue, queueName, ...settings }
      : null;
  };

  /** One required integer limit of a Queue Consumer, inside its Form's range. */
  const consumerLimit = (spec: JsonObject, field: string, low: number, high: number): number => {
    const value = spec[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < low || value > high) {
      throw new SelfhostFailure(failed("invalid_spec", "the Queue Consumer limits are invalid"));
    }
    return value;
  };

  /** Rewrites one script's attachments and republishes what workerd serves. */
  const rewriteAttachments = async (
    script: string,
    change: (state: SelfhostScriptState) => SelfhostScriptState | Promise<SelfhostScriptState>,
  ): Promise<SelfhostScriptState> => {
    const current = await readScriptState(script);
    const next = await change(current.state);
    await preflightDeploymentAssets(script, next);
    // Read the active Version's record BEFORE anything durable moves. A Version
    // published before this Host recorded handlers has neither a handler list
    // nor an event token, so nothing would ever be delivered to it — and
    // committing the attachment first meant that discovery happened inside
    // publication, with the attachment already written and every later
    // republish of the script failing on it.
    if (receivesEvents(next) && !next.deployment) {
      throw new SelfhostFailure(
        failed(
          "invalid_spec",
          "the active Worker Deployment requires authoritative reapply for event delivery",
        ),
      );
    }
    if (receivesEvents(next) && next.deployment) {
      const bindings = await Promise.all(
        next.deployment.versions.map((version) => readVersionBindings(script, version.versionId)),
      );
      if (bindings.some((version) => !version?.handlers || !version.eventToken)) {
        throw new SelfhostFailure(
          failed(
            "invalid_spec",
            "a deployed Worker Version predates event delivery on this Host; publish a new Version",
          ),
        );
      }
      // Gate source and all Version-specific tokens are prepared before the
      // attachment state is committed.
      await preflightRuntimeDeployment(script, {
        ...next,
        deployment: next.deployment,
      });
    }
    const moved = JSON.stringify(next) !== JSON.stringify(current.state);
    const written = moved ? await writeScriptState(script, current, next) : current;
    if (!hasDeployment(next)) return next;
    try {
      // Always, even when the desired state was already this: a committed
      // attachment is not proof that the runtime accepted the gate it needs,
      // and the publication is what puts that gate in front of the Worker.
      await publishScript(script);
      return next;
    } catch (error) {
      // A definite refusal means this declaration cannot be served at all, so
      // the attachment must not stay behind refusing every later republish of
      // the script. A retryable failure is the opposite: the desired state is
      // right and the next reconcile is what makes it true, so it stays.
      if (moved && error instanceof SelfhostFailure && !retryableTicket(error.ticket)) {
        await writeScriptState(script, written, current.state).catch(() => undefined);
      }
      throw error;
    }
  };

  const applyWorkerCronTrigger = async (input: ApplyInput): Promise<ProviderTicket> => {
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    const cron = typeof input.spec.cron === "string" ? input.spec.cron : null;
    const resourceUid = input.identity.uid;
    if (!worker || !cron || !resourceUid || !RESOURCE_UID.test(resourceUid)) {
      return failed("invalid_spec", "the cron trigger is incomplete");
    }
    if (!isReleasedSelfhostCronForm(input.offering.form)) {
      return failed("denied", "this self-host provider does not own this Cron Form");
    }
    // Parsed here rather than at the first tick, because a schedule this Host
    // cannot read is a trigger that would be recorded and never fire.
    if (!parseWorkerCron(cron)) {
      return failed(
        "invalid_spec",
        "the cron expression is not five UTC fields this Host can read",
      );
    }
    const script = await scriptOf(input.identity.tenantRef, worker.metadata);
    if (
      input.previous !== undefined &&
      (parseSelfhostNativeId("WorkerCronTrigger", input.previous.nativeId, input.previous.spec)
        ?.script !== script ||
        typeof input.previous.spec.cron !== "string")
    ) {
      return failed("invalid_spec", "the Cron Trigger cannot change its Worker binding");
    }
    let retiredCron: string | undefined;
    const next = await rewriteAttachments(script, async (state) => {
      const owners = await cronOwnersForMutation(state, input, worker);
      const previousOwner = owners.find((owner) => owner.resourceUid === resourceUid);
      if (input.previous !== undefined) {
        if (previousOwner?.cron === cron) return state;
        if (!previousOwner || previousOwner.cron !== input.previous.spec.cron) {
          throw new SelfhostFailure(failed("conflict", "the Cron Trigger owner state changed"));
        }
        retiredCron = previousOwner.cron;
      } else if (previousOwner) {
        if (previousOwner.cron === cron) return state;
        throw new SelfhostFailure(
          failed("conflict", "the Cron Trigger Resource is already attached"),
        );
      }
      const nextOwners = [
        ...owners.filter((owner) => owner.resourceUid !== resourceUid),
        { resourceUid, cron },
      ].sort((left, right) => (left.resourceUid < right.resourceUid ? -1 : 1));
      if (nextOwners.length > MAX_SELFHOST_CRON_OWNERS) {
        throw new SelfhostFailure(failed("quota", "the Worker has reached its Cron Trigger limit"));
      }
      // A previous last-owner delete may have committed the owner removal but
      // failed to delete the scheduler row. A new first owner must start at its
      // own next future match, not inherit that old row's pending minute.
      // This runs before the new owner is persisted, under the Worker mutation
      // lock; a cleanup failure therefore leaves the new apply uncommitted.
      if (!owners.some((owner) => owner.cron === cron)) {
        await options.events?.forgetSchedules(script, cron);
      }
      return { ...state, cronOwners: nextOwners, crons: cronExpressions(nextOwners) };
    });
    if (retiredCron && retiredCron !== cron && !next.crons?.includes(retiredCron)) {
      await options.events?.forgetSchedules(script, retiredCron);
    }
    return succeeded({
      nativeId: nativeId(input, `selfhost-cron:${script}`),
      observed: {
        cron,
        scriptName: script,
        scheduled: await eventsDeliverable(script, next),
      },
      outputs: {},
    });
  };

  const cronOwnersForMutation = async (
    state: SelfhostScriptState,
    input: { readonly identity: ResourceIdentity; readonly offering: ProviderOffering },
    worker: NonNullable<ReturnType<typeof relationResource>>,
  ): Promise<readonly SelfhostCronOwner[]> => {
    if (state.cronOwners !== undefined) return state.cronOwners;
    const listCronOwners = options.listCronOwners;
    if (!listCronOwners || !RESOURCE_UID.test(worker.metadata.uid)) {
      throw new SelfhostFailure(
        failed("unavailable", "canonical Cron ownership is unavailable", true),
      );
    }
    let projection: Awaited<ReturnType<NonNullable<typeof listCronOwners>>>;
    try {
      projection = await listCronOwners({
        tenantRef: input.identity.tenantRef,
        space: input.identity.space,
        workerResourceUid: worker.metadata.uid,
        form: input.offering.form,
        limit: MAX_SELFHOST_CRON_OWNERS + 1,
      });
    } catch {
      throw new SelfhostFailure(
        failed("unavailable", "canonical Cron ownership is unavailable", true),
      );
    }
    if (
      projection?.complete !== true ||
      Object.keys(projection).sort().join(",") !== "complete,owners" ||
      !Array.isArray(projection.owners) ||
      projection.owners.length > MAX_SELFHOST_CRON_OWNERS
    ) {
      throw new SelfhostFailure(
        failed("unavailable", "canonical Cron ownership is incomplete", true),
      );
    }
    const owners: SelfhostCronOwner[] = [];
    const seen = new Set<string>();
    for (const owner of projection.owners) {
      if (
        !isJsonObject(owner) ||
        Object.keys(owner).some((key) => key !== "resourceUid" && key !== "cron") ||
        typeof owner.resourceUid !== "string" ||
        !RESOURCE_UID.test(owner.resourceUid) ||
        typeof owner.cron !== "string" ||
        !parseWorkerCron(owner.cron) ||
        seen.has(owner.resourceUid)
      ) {
        throw new SelfhostFailure(
          failed("unavailable", "canonical Cron ownership is unusable", true),
        );
      }
      seen.add(owner.resourceUid);
      owners.push({ resourceUid: owner.resourceUid, cron: owner.cron });
    }
    owners.sort((left, right) => (left.resourceUid < right.resourceUid ? -1 : 1));
    const canonicalCrons = cronExpressions(owners);
    if (JSON.stringify(canonicalCrons) !== JSON.stringify(state.crons ?? [])) {
      throw new SelfhostFailure(
        failed("conflict", "legacy Cron schedules do not match canonical owners"),
      );
    }
    return owners;
  };

  const applyQueueConsumer = async (input: ApplyInput): Promise<ProviderTicket> => {
    const worker = relationResource(input.relations, "/worker", "ModuleWorker");
    const queue = attachedQueue(input, "/queue");
    if (!worker || !queue) return failed("invalid_spec", "the Queue Consumer is incomplete");
    const script = await scriptOf(input.identity.tenantRef, worker.metadata);
    if (input.previous !== undefined) {
      if (!isJsonObject(input.previous) || typeof input.previous.nativeId !== "string") {
        return failed("invalid_spec", "the previous Queue Consumer native identity is malformed");
      }
      const previousSpec = isJsonObject(input.previous.spec) ? input.previous.spec : undefined;
      const previousNative = parseSelfhostNativeId(
        "QueueConsumer",
        input.previous.nativeId,
        previousSpec,
      );
      const previousWorker = isJsonObject(previousSpec?.worker) ? previousSpec.worker : null;
      const previousQueue = isJsonObject(previousSpec?.queue) ? previousSpec.queue : null;
      const desiredWorker = isJsonObject(input.spec.worker) ? input.spec.worker : null;
      const desiredQueue = isJsonObject(input.spec.queue) ? input.spec.queue : null;
      if (
        !previousNative ||
        !previousWorker ||
        !previousQueue ||
        !desiredWorker ||
        !desiredQueue ||
        previousNative.script === undefined ||
        previousNative.data.queueName === undefined
      ) {
        return failed("invalid_spec", "the previous Queue Consumer identity is unusable");
      }
      if (
        canonicalJson(previousWorker) !== canonicalJson(desiredWorker) ||
        canonicalJson(previousQueue) !== canonicalJson(desiredQueue) ||
        previousNative.script !== script ||
        previousNative.data.queueName !== queue.queue
      ) {
        return failed(
          "invalid_spec",
          "the Queue Consumer's Worker and queue targets are immutable; replace the attachment",
        );
      }
    }
    const declaredDeadLetter = input.spec.deadLetterQueue !== undefined;
    const deadLetterQueue = declaredDeadLetter ? attachedQueue(input, "/deadLetterQueue") : null;
    if (declaredDeadLetter && !deadLetterQueue) {
      return failed("invalid_spec", "the Queue Consumer's dead-letter queue is unavailable");
    }
    const attachment: SelfhostQueueConsumerAttachment = {
      queue: queue.queue,
      queueName: queue.queueName,
      maxBatchSize: consumerLimit(input.spec, "maxBatchSize", 1, 100),
      maxBatchTimeoutSeconds: consumerLimit(input.spec, "maxBatchTimeoutSeconds", 0, 60),
      maxConcurrency: consumerLimit(input.spec, "maxConcurrency", 1, 250),
      maxRetries: consumerLimit(input.spec, "maxRetries", 0, 100),
      retryDelaySeconds: consumerLimit(input.spec, "retryDelaySeconds", 0, 43_200),
      ...(deadLetterQueue ? { deadLetterQueue } : {}),
    };
    await rewriteAttachments(script, (state) => ({
      ...state,
      consumers: [
        ...(state.consumers ?? []).filter((entry) => entry.queue !== attachment.queue),
        attachment,
      ].sort((left, right) => (left.queue < right.queue ? -1 : 1)),
    }));
    const { state } = await readScriptState(script);
    return succeeded({
      nativeId: nativeId(input, `selfhost-consumer:${queue.queue}:${script}`),
      observed: {
        queueName: queue.queue,
        scriptName: script,
        delivering: await eventsDeliverable(script, state),
      },
      outputs: {},
    });
  };

  const namespaceResult = async (
    kind: string,
    input: { identity: ResourceIdentity },
    /**
     * The native id this Resource already has, when it has one.
     *
     * A namespace's stored rows are keyed by the name inside it, so the name of
     * an existing namespace is read back rather than recomputed: recomputing is
     * how an observation of a namespace made by an earlier build would report a
     * different id than the one its rows are under.
     */
    existingNativeId?: string,
  ): Promise<{ base: string; observed: JsonObject; outputs: JsonObject }> => {
    switch (kind) {
      case "ObjectBucket":
      case "object_bucket": {
        const name = legacyName(input.identity);
        return {
          base: `local-bucket:${name}`,
          observed: { name },
          outputs: { protocol: "s3", bucketName: name },
        };
      }
      case "EdgeKVNamespace": {
        // Keyed by the Resource UID as well as its name, because this is now a
        // store rather than an allocated label: a customer who deletes a
        // namespace and declares one with the same name has asked for an empty
        // namespace, and on Cloudflare that is what they get. Without the uid
        // the derived id is the same one and the old rows come back.
        const name =
          selfhostNamespaceName("selfhost-kv", existingNativeId) ??
          (input.identity.uid
            ? await derivedProviderResourceIncarnationName("tskv", {
                tenantRef: input.identity.tenantRef,
                space: input.identity.space,
                name: input.identity.name,
                uid: input.identity.uid,
              })
            : null);
        if (!name) {
          throw new SelfhostFailure(
            failed("invalid_spec", "the KV namespace declaration carries no Resource identity"),
          );
        }
        return {
          base: `selfhost-kv:${name}`,
          observed: { name },
          outputs: { namespaceId: name },
        };
      }
      case "AtLeastOnceQueue": {
        // Keyed by the Resource UID as well as its name, for the same reason a
        // KV namespace is: this is a store now rather than a label, and a
        // customer who deletes a queue and declares one with the same name has
        // asked for an empty queue. Without the uid the derived id is the same
        // one and the old messages come back — to a new consumer, from a
        // Deployment that never accepted them.
        const name =
          selfhostNamespaceName("selfhost-queue", existingNativeId) ??
          (input.identity.uid
            ? await derivedProviderResourceIncarnationName("tsq", {
                tenantRef: input.identity.tenantRef,
                space: input.identity.space,
                name: input.identity.name,
                uid: input.identity.uid,
              })
            : null);
        if (!name) {
          throw new SelfhostFailure(
            failed("invalid_spec", "the queue declaration carries no Resource identity"),
          );
        }
        return {
          base: `selfhost-queue:${name}`,
          observed: { queueName: name },
          outputs: { queueId: name, queueName: name },
        };
      }
      case "SQLiteDatabase":
      case "sql_database": {
        // A new database is a store, not an address label: include the
        // Resource UID so same-name recreation gets a different file. An
        // existing native id wins for updates/observation, which preserves
        // recorded legacy address-derived databases without remapping their
        // bytes. The Host driver fences delete to the active Deployment's
        // native id and UID before this provider is called.
        const name =
          selfhostNamespaceName("selfhost-sqlite", existingNativeId) ??
          (input.identity.uid
            ? await derivedProviderResourceIncarnationName("tsdb", {
                tenantRef: input.identity.tenantRef,
                space: input.identity.space,
                name: input.identity.name,
                uid: input.identity.uid,
              })
            : null);
        if (!name) {
          throw new SelfhostFailure(
            failed("invalid_spec", "the SQLite database declaration carries no Resource identity"),
          );
        }
        return {
          base: `selfhost-sqlite:${name}`,
          // Nothing is created eagerly: the file appears when something
          // writes to it, and reporting a path that does not exist yet would
          // be reporting a thing that is not there.
          observed: { name },
          outputs: { engine: "sqlite", path: databasePath(name) },
        };
      }
      default:
        throw new SelfhostFailure(
          failed("invalid_spec", `${kind} needs a runtime this deployment does not have`),
        );
    }
  };

  const dispatchKind = (offering: ProviderOffering): string => {
    if (
      offering.kind.startsWith("takoform.") &&
      (offering.form.apiVersion === "edge.forms.takoform.com/v1beta1" ||
        offering.form.apiVersion === "edge.forms.takoform.com")
    ) {
      return offering.form.kind;
    }
    return offering.kind;
  };

  const actorScope = (
    input: Pick<ApplyInput, "identity" | "spec" | "relations">,
  ): {
    readonly tenantId: string;
    readonly namespaceResourceUid: string;
    readonly className: string;
  } | null => {
    const uid = input.identity.uid;
    const className = input.spec.className;
    const declaredWorker = input.spec.worker;
    const workerRelations = input.relations?.filter((entry) => entry.pointer === "/worker") ?? [];
    const relation = workerRelations.length === 1 ? workerRelations[0] : undefined;
    const deployment = relation?.deployment;
    if (
      !options.actorNamespace ||
      !uid ||
      !RESOURCE_UID.test(uid) ||
      typeof className !== "string" ||
      !DATA_BINDING_NAME.test(className) ||
      typeof declaredWorker !== "object" ||
      declaredWorker === null ||
      Array.isArray(declaredWorker) ||
      !relation ||
      relation.relation !== "/worker" ||
      relation.resource.kind !== "ModuleWorker" ||
      relation.resource.apiVersion !== "edge.forms.takoform.com" ||
      relation.resource.form.formRef.kind !== "ModuleWorker" ||
      relation.resource.form.formRef.apiVersion !== relation.resource.apiVersion ||
      relation.resource.metadata.space !== input.identity.space ||
      relation.targetUid !== relation.resource.metadata.uid ||
      !RESOURCE_UID.test(relation.targetUid) ||
      !deployment ||
      deployment.state !== "active" ||
      deployment.tenantId !== input.identity.tenantRef ||
      deployment.resourceUid !== relation.targetUid ||
      deployment.providerPackRef !== id ||
      deployment.providerInstallationRef !== "local.primary" ||
      deployment.nativeId.split(":").length !== 3 ||
      parseSelfhostNativeId("ModuleWorker", deployment.nativeId)?.script !==
        deployment.outputs.scriptName ||
      (declaredWorker as JsonObject).apiVersion !== relation.resource.apiVersion ||
      (declaredWorker as JsonObject).kind !== relation.resource.kind ||
      (declaredWorker as JsonObject).name !== relation.resource.metadata.name
    )
      return null;
    return { tenantId: input.identity.tenantRef, namespaceResourceUid: uid, className };
  };

  const applyActorNamespace = async (input: ApplyInput): Promise<ProviderTicket> => {
    if (
      !options.offerings.some(
        (candidate) =>
          candidate.id === input.offering.id &&
          sameSelfhostFormRef(candidate.form, input.offering.form) &&
          candidate.form.kind === "ActorNamespace",
      )
    ) {
      return failedWithoutProviderMutation(
        input.operationId,
        "denied",
        "the Actor namespace Offering is not installed",
      );
    }
    const scope = actorScope(input);
    if (!scope)
      return failedWithoutProviderMutation(
        input.operationId,
        "denied",
        "the Actor namespace runtime or exact Worker relation is unavailable",
      );
    const native = `selfhost-actor:${scope.namespaceResourceUid}`;
    if (input.previous && input.previous.nativeId !== native) {
      return failedWithoutProviderMutation(
        input.operationId,
        "conflict",
        "the Actor namespace UID changed",
      );
    }
    try {
      await options.actorNamespace?.registerNamespace({
        tenantId: scope.tenantId,
        namespaceResourceUid: scope.namespaceResourceUid,
      });
    } catch {
      return failed("unavailable", "the Actor namespace registration did not settle", true);
    }
    return succeeded({
      nativeId: native,
      observed: { className: scope.className, ready: false },
      outputs: {},
    });
  };

  const isConfiguredContainerOffering = (offering: ProviderOffering): boolean =>
    containerLifecycle !== null &&
    offering.form.apiVersion === "edge.forms.takoform.com" &&
    offering.form.kind === "ContainerService" &&
    options.offerings.some(
      (candidate) =>
        candidate.id === offering.id &&
        candidate.form.kind === "ContainerService" &&
        canonicalJson(candidate.form) === canonicalJson(offering.form),
    );

  const isConfiguredContainerEndpointOffering = (offering: ProviderOffering): boolean =>
    containerEndpointLifecycle !== null &&
    offering.form.apiVersion === LOCAL_CONTAINER_ENDPOINT_FORM.apiVersion &&
    offering.form.kind === LOCAL_CONTAINER_ENDPOINT_FORM.kind &&
    offering.form.definitionVersion === LOCAL_CONTAINER_ENDPOINT_FORM.definitionVersion &&
    offering.form.schemaDigest === LOCAL_CONTAINER_ENDPOINT_FORM.schemaDigest &&
    options.offerings.some(
      (candidate) =>
        candidate.id === offering.id &&
        canonicalJson(candidate.form) === canonicalJson(offering.form),
    );

  /**
   * VectorIndex is intentionally opt-in on self-host.  The offering must be a
   * member of this provider's explicitly composed offering set and the
   * host-private SQL service must be present; a caller cannot turn on a
   * candidate Form merely by spelling its kind in an operation.
   */
  const isConfiguredVectorIndexOffering = (offering: ProviderOffering): boolean =>
    options.vectorIndexStore !== undefined &&
    offering.form.kind === "VectorIndex" &&
    options.offerings.some(
      (candidate) =>
        candidate.id === offering.id &&
        candidate.form.kind === "VectorIndex" &&
        canonicalJson(candidate.form) === canonicalJson(offering.form),
    );

  const vectorIndexKind = (offering: ProviderOffering): string =>
    isConfiguredVectorIndexOffering(offering) ? "VectorIndex" : dispatchKind(offering);

  const vectorIndexFailure = (error: unknown): ProviderTicket => selfhostVectorStoreFailure(error);

  const vectorApply = async (input: ApplyInput): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) {
      return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    }
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.previous && input.previous.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    let config: VectorIndexConfig;
    try {
      config = parseVectorIndexConfig(input.spec);
    } catch (error) {
      return vectorIndexFailure(error);
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      await store.ensureIndex({ ...scope, config });
      const index = await store.readIndex(scope);
      if (!index) {
        return failed("unavailable", "the VectorIndex index is not durable", true);
      }
      if (!sameSelfhostVectorConfig(index.config, config)) {
        return failed("conflict", "the VectorIndex configuration is immutable");
      }
      const count = await store.readCount(scope);
      return selfhostVectorSucceeded(expectedNativeId, index, count);
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorObserve = async (input: {
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
    readonly spec: JsonObject;
  }): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    let config: VectorIndexConfig;
    try {
      config = parseVectorIndexConfig(input.spec);
    } catch (error) {
      return vectorIndexFailure(error);
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      const index = await store.readIndex(scope);
      if (!index) return failed("not_found", "the VectorIndex index is absent");
      if (!sameSelfhostVectorConfig(index.config, config)) {
        return failed("conflict", "the VectorIndex configuration is immutable");
      }
      const count = await store.readCount(scope);
      return selfhostVectorSucceeded(expectedNativeId, index, count);
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorDelete = async (input: {
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
  }): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      await store.deleteIndex(scope);
      // The lifecycle acknowledgement is not the SQL DELETE itself: prove the
      // application-visible absence before telling the Host the Resource is
      // gone.  This also makes an unknown/idempotent delete safe.
      const remaining = await store.readIndex(scope);
      if (remaining) {
        return failed("unavailable", "the VectorIndex delete is not yet visible", true);
      }
      return succeeded({
        nativeId: input.nativeId,
        observed: { deleted: true },
        outputs: {},
        disposition: "deleted",
      });
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorRecoverApply = async (input: ApplyInput): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.previous && input.previous.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    let config: VectorIndexConfig;
    try {
      config = parseVectorIndexConfig(input.spec);
    } catch (error) {
      return vectorIndexFailure(error);
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      const index = await store.readIndex(scope);
      if (!index) {
        return failed("unavailable", "the VectorIndex apply outcome is indeterminate", true);
      }
      if (!sameSelfhostVectorConfig(index.config, config)) {
        return failed("conflict", "the VectorIndex configuration is immutable");
      }
      const count = await store.readCount(scope);
      return selfhostVectorSucceeded(expectedNativeId, index, count);
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorRecoverDelete = async (input: {
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
  }): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      const remaining = await store.readIndex(scope);
      if (remaining) {
        return failed("unavailable", "the local VectorIndex delete outcome is not proven", true);
      }
      return succeeded({ nativeId: input.nativeId, observed: { deleted: true }, outputs: {} });
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  /**
   * The current ObjectBucket Form, as opposed to the retained v1beta1 drain.
   *
   * They are two Forms with one kind, and only one of them is a store: the
   * retained beta identity keeps the address-derived `local-bucket:` name its
   * already-recorded Deployments were written under and stays observe/delete
   * only, while the current one is an incarnation this machine actually holds
   * bytes for.
   */
  const currentObjectBucket = (offering: ProviderOffering): boolean =>
    offering.form.kind === "ObjectBucket" && offering.form.apiVersion === "edge.forms.takoform.com";

  /**
   * The bucket this Host would derive for one Resource address, and the name
   * its Deployment must already carry.
   */
  const objectBucketIdentity = async (
    input: { readonly identity: ResourceIdentity },
    existingNativeId?: string,
  ): Promise<string> => {
    const recorded = selfhostNamespaceName("selfhost-bucket", existingNativeId);
    const name = recorded ?? (await bucketIncarnationName(input.identity));
    if (!name || !SELFHOST_OBJECT_BUCKET_ID.test(name)) {
      throw new SelfhostFailure(
        failed("invalid_spec", "the bucket declaration carries no Resource identity"),
      );
    }
    return name;
  };

  const objectBucketResult = (name: string): ProviderTicket =>
    succeeded({
      nativeId: selfhostObjectBucketNativeId(name),
      // No endpoint, no region, no credential, and no supply document: a
      // Worker reaches this bucket through the Binding and nothing else.
      observed: { name, allocated: true },
      outputs: { bucketName: name },
    });

  /**
   * Creating a bucket is agreeing that an incarnation exists.
   *
   * Nothing is written eagerly — the directory appears when an object does —
   * and a retry of the same create is the same agreement rather than a second
   * bucket, because the derived name is a pure function of the Resource
   * incarnation. That is also why there is no "already exists" refusal here
   * where Cloudflare has one: an R2 name is account-global and could belong to
   * something else, while this one can only ever be this Resource's.
   */
  const applyObjectBucket = async (input: ApplyInput): Promise<ProviderTicket> => {
    const name = await objectBucketIdentity(input, input.previous?.nativeId);
    return objectBucketResult(name);
  };

  /**
   * Destroying one is refusing to destroy a customer's objects for them.
   *
   * The Form declares no field that could ask for it — its desired state is
   * empty — so a bucket that still holds an object is a named, non-retryable
   * refusal proven by one readback, exactly as R2 refuses. A machine that
   * serves no object plane has nothing to read and nothing to hold, so its
   * delete is the declaration transition alone.
   *
   * An unfinished multipart upload is not one of those objects and does not
   * refuse the delete. It is bytes the customer began writing and never
   * finished, no operation the Binding declares can list one, and the upload id
   * that could abort it lived in an isolate that is gone — so refusing on it
   * would make a lost id a permanent lifecycle deadlock on the customer's own
   * bucket. The destroy drops those rows and their part files with everything
   * else, and the maintenance tick reclaims abandoned uploads on buckets nobody
   * is destroying.
   */
  const deleteObjectBucket = async (input: {
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
  }): Promise<ProviderTicket> => {
    const name = selfhostNamespaceName("selfhost-bucket", input.nativeId);
    const done = (): ProviderTicket =>
      succeeded({ nativeId: input.nativeId, observed: { deleted: true }, outputs: {} });
    if (!name || !options.dataPlaneMaintenance) return done();
    const occupancy = await options.dataPlaneMaintenance.objectBucketOccupancy(name);
    if (occupancy.objects > 0) {
      // `occupied`, not `conflict`. A conflict renders as the automatically
      // retryable `resource_busy`, whose repair line tells the operator to
      // wait and re-run — and waiting never empties a bucket. This renders as
      // `dependency_in_use`: outside the released provider's retry table, and
      // asking for exactly what has to happen.
      return failed(
        "occupied",
        "the bucket still holds objects, and this Host does not empty a bucket for you; " +
          "delete its contents and destroy again",
      );
    }
    await options.dataPlaneMaintenance.deleteObjectBucket(name);
    return done();
  };

  return {
    id,
    offerings: structuredClone(options.offerings) as ProviderOffering[],
    ...(options.recoveryOfferings
      ? { recoveryOfferings: structuredClone(options.recoveryOfferings) as ProviderOffering[] }
      : {}),
    ...(actorClassRuntime ? { workerClassRuntime: actorClassRuntime } : {}),
    standardServiceProtocols: standardServices.protocols,
    ...(options.nativeReadbackAuthorities
      ? { nativeReadbackAuthorities: structuredClone(options.nativeReadbackAuthorities) }
      : {}),
    // Derived from the lease port's presence, never from a config flag. A
    // machine that advertised a non-zero ceiling without somewhere to seal a
    // value would turn a clean 422 at admission into a failure at apply.
    ...(runtimeInputs
      ? {
          runtimeInputCapabilities: {
            maximumBindings: MAX_PROVIDER_RUNTIME_INPUT_BINDINGS,
            forms: options.offerings
              .filter((offering) => dispatchKind(offering) === "WorkerVersion")
              .map((offering) => offering.form),
          },
        }
      : {}),
    workerEndpointOriginReservations: {
      // What the socket serves, told to the ledger that has to accept the
      // address derived from it. Without this the reservation authority held
      // every derived origin to `https` and a certificate-less self-host could
      // create no WorkerEndpoint at all.
      publishedScheme: endpointScheme,
      derive: async ({ requestedSubdomain }) => {
        const canonicalPublicOrigin = canonicalWorkerEndpointOrigin(
          requestedSubdomain,
          endpointSuffix,
          endpointScheme,
          endpointPort,
        );
        return canonicalPublicOrigin ? { canonicalPublicOrigin } : null;
      },
      // The script name, which is the same label `applyWorkerEndpoint` writes
      // as the script's `endpointHostname` and the router already answers on.
      // Deriving it from anywhere else would hand a Worker an address this
      // machine does not route to.
      hostMintedSubdomain: async ({ tenantRef, space, workerName }) =>
        await scriptOf(tenantRef, { space, name: workerName }),
    },

    /** Capture a pure, redacted descriptor for post-delete readback. */
    createNativeReadbackDescriptor(
      input: ProviderNativeReadbackInput,
    ): ProviderNativeReadbackDescriptor {
      if (dispatchKind(input.offering) === "ActorNamespace") {
        const uid = input.identity.uid;
        if (
          !options.actorNamespace ||
          !uid ||
          !RESOURCE_UID.test(uid) ||
          input.nativeId !== `selfhost-actor:${uid}`
        ) {
          throw new ProviderReadbackDescriptorError();
        }
        return {
          apiVersion: PROVIDER_READBACK_API_VERSION,
          provider: id,
          kind: "ActorNamespace",
          nativeId: input.nativeId,
          data: { resourceUid: uid },
        };
      }
      if (isConfiguredContainerEndpointOffering(input.offering)) {
        const native = parseSelfhostContainerEndpointNativeId(input.nativeId);
        if (
          !native ||
          native.uid !== input.identity.uid ||
          !input.identity.incarnationId ||
          !input.identity.generation
        )
          throw new ProviderReadbackDescriptorError();
        return {
          apiVersion: PROVIDER_READBACK_API_VERSION,
          provider: id,
          kind: "ContainerEndpoint",
          nativeId: input.nativeId,
          data: {
            resourceUid: native.uid,
            incarnationId: input.identity.incarnationId,
            generation: input.identity.generation,
            hostname: native.hostname,
          },
        };
      }
      if (containerLifecycle && isConfiguredContainerOffering(input.offering)) {
        const native = selfhostContainerNativeIdentity(input.nativeId);
        if (
          !native ||
          native.resourceUid !== input.identity.uid ||
          native.incarnationId !== input.identity.incarnationId ||
          !input.identity.generation
        )
          throw new ProviderReadbackDescriptorError();
        return {
          apiVersion: PROVIDER_READBACK_API_VERSION,
          provider: id,
          kind: "ContainerService",
          nativeId: input.nativeId,
          data: {
            resourceUid: native.resourceUid,
            incarnationId: native.incarnationId,
            generation: input.identity.generation,
          },
        };
      }
      const kind = vectorIndexKind(input.offering);
      if (kind === "VectorIndex") {
        const scope = selfhostVectorScope(input.identity);
        if (!scope || !options.vectorIndexStore) throw new ProviderReadbackDescriptorError();
        const expectedNativeId = selfhostVectorNativeId(scope);
        if (input.nativeId !== expectedNativeId) throw new ProviderReadbackDescriptorError();
        const indexName = expectedNativeId.slice(`${VECTOR_NATIVE_PREFIX}:`.length);
        return {
          apiVersion: PROVIDER_READBACK_API_VERSION,
          provider: id,
          kind,
          nativeId: input.nativeId,
          data: {
            indexName,
            tenantId: scope.tenantId,
            resourceUid: scope.resourceUid,
          },
        };
      }
      const parsed = parseSelfhostNativeId(kind, input.nativeId, input.spec, input.relations);
      if (!parsed) throw new ProviderReadbackDescriptorError();
      const resourceUid = input.identity.uid;
      if (kind === "WorkerCronTrigger") {
        if (
          !isReleasedSelfhostCronForm(input.offering.form) ||
          !resourceUid ||
          !RESOURCE_UID.test(resourceUid)
        ) {
          throw new ProviderReadbackDescriptorError();
        }
      }
      const data =
        kind === "WorkerEndpoint" && parsed.script && parsed.hostname
          ? { ...parsed.data, hostname: parsed.hostname }
          : kind === "WorkerCronTrigger"
            ? { ...parsed.data, resourceUid: resourceUid ?? "" }
            : parsed.data;
      return {
        apiVersion: PROVIDER_READBACK_API_VERSION,
        provider: id,
        kind,
        nativeId: input.nativeId,
        data,
      };
    },

    /**
     * Read only local durable/runtime descriptors. This method deliberately
     * avoids `scriptStates.read` and `runtime.has`: both may clean stale
     * activation files. Worker absence additionally requires a read-only
     * challenge of this incarnation's exact serving graph.
     */
    async verifyNativeAbsence(input: {
      offering: ProviderOffering;
      descriptor: ProviderNativeReadbackDescriptor;
      target?: ProviderReadAuthorityTarget;
    }): Promise<ProviderNativeAbsence> {
      if (dispatchKind(input.offering) === "ActorNamespace") {
        const target = input.target;
        const descriptor = input.descriptor;
        if (
          !options.actorNamespace ||
          !target ||
          !RESOURCE_UID.test(target.resourceUid) ||
          descriptor.apiVersion !== PROVIDER_READBACK_API_VERSION ||
          descriptor.provider !== id ||
          descriptor.kind !== "ActorNamespace" ||
          descriptor.nativeId !== `selfhost-actor:${target.resourceUid}` ||
          Object.keys(descriptor.data).sort().join(",") !== "resourceUid" ||
          descriptor.data.resourceUid !== target.resourceUid
        )
          return selfhostUnknown("malformed", false);
        try {
          const absent = await options.actorNamespace.namespaceAbsent({
            tenantId: target.tenantId,
            namespaceResourceUid: target.resourceUid,
          });
          return selfhostAbsence(absent ? "absent" : "present", descriptor, "ActorNamespace", id);
        } catch {
          return selfhostUnknown("transport", true);
        }
      }
      if (isConfiguredContainerEndpointOffering(input.offering)) {
        const native = parseSelfhostContainerEndpointNativeId(input.descriptor.nativeId);
        const { descriptor, target } = input;
        if (
          !native ||
          !target ||
          descriptor.apiVersion !== PROVIDER_READBACK_API_VERSION ||
          descriptor.provider !== id ||
          descriptor.kind !== "ContainerEndpoint" ||
          descriptor.data.resourceUid !== native.uid ||
          descriptor.data.hostname !== native.hostname ||
          descriptor.data.incarnationId !== target.incarnationId ||
          descriptor.data.generation !== target.generation ||
          target.resourceUid !== native.uid
        )
          return selfhostUnknown("malformed", false);
        // No provider-native route is allocated. Host commit/tombstone state alone
        // admits or revokes the data plane; this proves only provider-native absence.
        return selfhostAbsence("absent", descriptor, "ContainerEndpoint", id);
      }
      if (containerLifecycle && isConfiguredContainerOffering(input.offering)) {
        const descriptor = input.descriptor;
        const native = selfhostContainerNativeIdentity(descriptor.nativeId);
        const target = input.target;
        if (
          !native ||
          descriptor.apiVersion !== PROVIDER_READBACK_API_VERSION ||
          descriptor.provider !== id ||
          descriptor.kind !== "ContainerService" ||
          descriptor.data.resourceUid !== native.resourceUid ||
          descriptor.data.incarnationId !== native.incarnationId ||
          !target ||
          target.resourceUid !== native.resourceUid ||
          target.incarnationId !== native.incarnationId ||
          descriptor.data.generation !== target.generation
        )
          return selfhostUnknown("malformed", false);
        const outcome = await containerLifecycle.absence(native);
        return outcome === "unknown"
          ? selfhostUnknown("transport", true)
          : { outcome, evidence: { provider: id, kind: "ContainerService", state: outcome } };
      }
      const kind = vectorIndexKind(input.offering);
      const parsed = validateSelfhostReadbackDescriptor(id, kind, input.descriptor);
      if (!parsed) return selfhostUnknown("malformed", false);
      const confirmWorkerAbsence = async (
        script: string,
        local: ProviderNativeAbsence,
        subject?: Parameters<NonNullable<WorkerdRuntime["observePublication"]>>[1],
      ): Promise<ProviderNativeAbsence> => {
        if (local.outcome !== "absent") return local;
        const observePublication = runtime.observePublication;
        if (!observePublication) return selfhostUnknown("transport", true);
        const observed = await observePublication(script, subject);
        if (observed === "unknown") return selfhostUnknown("transport", true);
        return selfhostAbsence(observed, input.descriptor, kind, id, parsed.data);
      };
      try {
        switch (kind) {
          case "VectorIndex": {
            const target = input.target;
            const store = options.vectorIndexStore;
            if (!store || !target || !parsed.indexName || !parsed.tenantId || !parsed.resourceUid) {
              return selfhostUnknown("authority_unavailable", true);
            }
            if (
              parsed.tenantId !== target.tenantId ||
              parsed.resourceUid !== target.resourceUid ||
              input.descriptor.nativeId !==
                selfhostVectorNativeId({
                  tenantId: target.tenantId,
                  resourceUid: target.resourceUid,
                })
            ) {
              return selfhostUnknown("malformed", false);
            }
            const index = await store.readIndex({
              tenantId: target.tenantId,
              resourceUid: target.resourceUid,
            });
            return selfhostAbsence(
              index ? "present" : "absent",
              input.descriptor,
              kind,
              id,
              parsed.data,
            );
          }
          case "ModuleWorker":
            if (!parsed.script) return selfhostUnknown("malformed", false);
            return await confirmWorkerAbsence(
              parsed.script,
              await verifySelfhostWorkerAbsence(
                dataRoot,
                scriptsRoot,
                versionsRoot,
                parsed.script,
                input.descriptor,
                kind,
              ),
            );
          case "WorkerVersion":
            if (!parsed.script || !parsed.versionId) return selfhostUnknown("malformed", false);
            {
              const state = await readSelfhostState(scriptsRoot, parsed.script);
              if (
                state.activeVersion === parsed.versionId ||
                state.deployment?.versions.some((version) => version.versionId === parsed.versionId)
              ) {
                return selfhostAbsence("present", input.descriptor, kind, id, parsed.data);
              }
            }
            return await confirmWorkerAbsence(
              parsed.script,
              await verifySelfhostVersionAbsence(
                versionMaterializer,
                parsed.script,
                parsed.versionId,
                input.descriptor,
                kind,
              ),
              { kind: "version", versionId: parsed.versionId },
            );
          case "WorkerDeployment":
            if (!parsed.script) return selfhostUnknown("malformed", false);
            return await confirmWorkerAbsence(
              parsed.script,
              await verifySelfhostDeploymentAbsence(
                dataRoot,
                parsed.script,
                input.descriptor,
                kind,
              ),
            );
          case "WorkerEndpoint":
          case "WorkerCustomDomain":
            if (!parsed.script) return selfhostUnknown("malformed", false);
            return await confirmWorkerAbsence(
              parsed.script,
              await verifySelfhostRouteAbsence(
                dataRoot,
                parsed.script,
                parsed.hostname,
                input.descriptor,
                kind,
              ),
              parsed.hostname ? { kind: "hostname", hostname: parsed.hostname } : undefined,
            );
          // An attachment is durable state now rather than a bare declaration,
          // so its absence is something this Host can read rather than assert.
          case "WorkerCronTrigger": {
            if (!isReleasedSelfhostCronForm(input.offering.form)) {
              return selfhostUnknown("authority_unavailable", false);
            }
            if (!parsed.script) return selfhostUnknown("malformed", false);
            const cron = optionalSafeString(parsed.data.cron);
            const resourceUid = optionalSafeString(parsed.data.resourceUid);
            if (
              !cron ||
              !resourceUid ||
              !RESOURCE_UID.test(resourceUid) ||
              input.target?.resourceUid !== resourceUid
            ) {
              return selfhostUnknown("malformed", false);
            }
            const state = await readSelfhostState(selfhostScriptStateRoot(dataRoot), parsed.script);
            if (!state.cronOwners) return selfhostUnknown("authority_unavailable", true);
            return selfhostAbsence(
              state.cronOwners.some((owner) => owner.resourceUid === resourceUid)
                ? "present"
                : "absent",
              input.descriptor,
              kind,
              id,
              parsed.data,
            );
          }
          case "QueueConsumer": {
            if (!parsed.script) return selfhostUnknown("malformed", false);
            const queueName = optionalSafeString(parsed.data.queueName);
            if (!queueName) return selfhostUnknown("malformed", false);
            const state = await readSelfhostState(selfhostScriptStateRoot(dataRoot), parsed.script);
            return selfhostAbsence(
              state.consumers.includes(queueName) ? "present" : "absent",
              input.descriptor,
              kind,
              id,
              parsed.data,
            );
          }
          case "SQLiteDatabase":
          case "sql_database":
            return selfhostSqliteAbsence(
              "SQLiteDatabase",
              databaseFilesystemPath(parsed.databaseName ?? ""),
              input.descriptor,
              id,
            );
          // The current ObjectBucket is the one namespace here with durable
          // bytes behind it, so its absence is something this Host reads rather
          // than asserts: a bucket still holding an object or an unfinished
          // upload is present, because both are state a destroy would have
          // removed. That is no longer the same condition the delete refuses
          // on — the delete refuses on objects and drops uploads — and the two
          // questions are different ones: "must this Host keep the customer's
          // bytes" and "is the native bucket gone". The retained v1beta1 drain
          // never held anything locally.
          case "ObjectBucket":
          case "object_bucket": {
            const bucketName = optionalSafeString(parsed.data.bucketName);
            const maintenance = options.dataPlaneMaintenance;
            if (
              !currentObjectBucket(input.offering) ||
              !maintenance ||
              !bucketName ||
              !SELFHOST_OBJECT_BUCKET_ID.test(bucketName)
            ) {
              return selfhostAbsence("absent", input.descriptor, kind, id, parsed.data);
            }
            const occupancy = await maintenance.objectBucketOccupancy(bucketName);
            return selfhostAbsence(
              occupancy.objects > 0 || occupancy.uploads > 0 ? "present" : "absent",
              input.descriptor,
              kind,
              id,
              parsed.data,
            );
          }
          // These declarations have no separate provider-native object on a
          // self-hosted machine. Their descriptor is still captured so the
          // Host can prove that no provider readback is required.
          case "EdgeKVNamespace":
          case "AtLeastOnceQueue":
            return selfhostAbsence("absent", input.descriptor, kind, id, parsed.data);
          default:
            return selfhostUnknown("unsupported", false);
        }
      } catch (error) {
        // Filesystem errors are bounded to the closed provider vocabulary; no
        // path, credential, or raw diagnostic crosses the provider seam.
        if (error instanceof SelfhostReadbackMalformed) {
          return selfhostUnknown("malformed", false);
        }
        return selfhostUnknown("transport", true);
      }
    },

    async recoverApply(input): Promise<ProviderTicket> {
      if (containerEndpointLifecycle && isConfiguredContainerEndpointOffering(input.offering))
        return await containerEndpointLifecycle.apply(input);
      if (isConfiguredVectorIndexOffering(input.offering)) {
        return await vectorRecoverApply(input);
      }
      if (dispatchKind(input.offering) === "WorkerEndpoint") {
        try {
          const worker = relationResource(input.relations, "/worker", "ModuleWorker");
          if (!worker) return failed("invalid_spec", "the Worker Endpoint is incomplete");
          const address = endpointAddress(input);
          const script = await scriptOf(input.identity.tenantRef, worker.metadata);
          const { state } = await readScriptState(script);
          if (state.endpointHostname !== address.hostname || !hasDeployment(state)) {
            return failed(
              "unavailable",
              "the Worker Endpoint apply outcome is indeterminate",
              true,
            );
          }
          if (
            !(await runtimeOperation(async () =>
              runtime.has(script, await runtimeGeneration(script, state)),
            ))
          ) {
            return failed("unavailable", "the Worker runtime is not serving the endpoint", true);
          }
          return succeeded({
            nativeId: nativeId(input, `selfhost-endpoint:${script}:${address.hostname}`),
            observed: {
              enabled: true,
              scriptName: script,
              assignmentDigest: address.assignmentDigest,
            },
            outputs: { hostname: address.hostname, url: address.url },
          });
        } catch (error) {
          if (error instanceof SelfhostFailure) return error.ticket;
          throw error;
        }
      }
      if (dispatchKind(input.offering) !== "WorkerVersion") {
        return failed(
          "unavailable",
          "self-host apply recovery is supported only for Worker Version or Endpoint materialization",
          true,
        );
      }
      try {
        return await recoverWorkerVersionApply(input);
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      }
    },

    async convergeApply(input, context): Promise<ProviderTicket> {
      return await this.apply({ ...input, operationMode: "recovery" }, context);
    },

    async apply(input, context): Promise<ProviderTicket> {
      let release: (() => void) | undefined;
      try {
        release = await acquireWorkerMutation(input);
        // The current ObjectBucket before the switch, because the switch
        // dispatches on kind alone and the retained v1beta1 drain answers to
        // the same one with an address-derived name it must keep.
        if (currentObjectBucket(input.offering)) return await applyObjectBucket(input);
        if (isConfiguredVectorIndexOffering(input.offering)) return await vectorApply(input);
        if (dispatchKind(input.offering) === "ContainerService")
          return containerLifecycle && isConfiguredContainerOffering(input.offering)
            ? await containerLifecycle.apply(input, context)
            : failed("unavailable", "the local Container runtime is not installed");
        if (dispatchKind(input.offering) === "ContainerEndpoint")
          return containerEndpointLifecycle && isConfiguredContainerEndpointOffering(input.offering)
            ? await containerEndpointLifecycle.apply(input)
            : failed("unavailable", "the local Container endpoint ingress is not installed");
        switch (dispatchKind(input.offering)) {
          case "ActorNamespace":
            return await applyActorNamespace(input);
          case "ModuleWorker":
            return await applyModuleWorker(input);
          case "WorkerVersion":
            return input.operationMode === "recovery"
              ? await recoverWorkerVersionApply(input)
              : await applyWorkerVersion(input);
          case "WorkerDeployment":
            return await applyWorkerDeployment(input);
          case "WorkerEndpoint":
            return await applyWorkerEndpoint(input);
          case "WorkerCustomDomain":
            return await applyWorkerCustomDomain(input);
          case "WorkerCronTrigger":
            return await applyWorkerCronTrigger(input);
          case "QueueConsumer":
            return await applyQueueConsumer(input);
          default: {
            // Namespaces have nothing mutable in their backend, so an update
            // confirms rather than changes. Saying so beats pretending work
            // happened.
            const made = await namespaceResult(
              dispatchKind(input.offering),
              input,
              input.previous?.nativeId,
            );
            return succeeded({
              nativeId: nativeId(input, made.base),
              observed: made.observed,
              outputs: made.outputs,
            });
          }
        }
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      } finally {
        release?.();
      }
    },

    async observe(input): Promise<ProviderTicket> {
      try {
        if (dispatchKind(input.offering) === "ActorNamespace") {
          const scope = actorScope(input);
          if (!scope || input.nativeId !== `selfhost-actor:${scope.namespaceResourceUid}`) {
            return failed("not_found", "the Actor namespace identity is malformed");
          }
          try {
            if (
              !(await options.actorNamespace?.hasNamespace({
                tenantId: scope.tenantId,
                namespaceResourceUid: scope.namespaceResourceUid,
              }))
            ) {
              return failed("not_found", "the Actor namespace registration is absent");
            }
          } catch {
            return failed("unavailable", "the Actor namespace registration cannot be read", true);
          }
          return succeeded({
            nativeId: input.nativeId,
            observed: { className: scope.className, ready: false },
            outputs: {},
          });
        }
        if (isConfiguredVectorIndexOffering(input.offering)) return await vectorObserve(input);
        if (dispatchKind(input.offering) === "ContainerService")
          return containerLifecycle && isConfiguredContainerOffering(input.offering)
            ? await containerLifecycle.observe(input)
            : failed("unavailable", "the local Container runtime is not installed");
        if (dispatchKind(input.offering) === "ContainerEndpoint")
          return containerEndpointLifecycle && isConfiguredContainerEndpointOffering(input.offering)
            ? await containerEndpointLifecycle.observe(input)
            : failed("unavailable", "the local Container endpoint ingress is not installed");
        switch (dispatchKind(input.offering)) {
          case "ModuleWorker": {
            const script = await scriptOf(input.identity.tenantRef, {
              space: input.identity.space,
              name: input.identity.name,
            });
            return succeeded({
              nativeId: input.nativeId,
              observed: { scriptName: script, allocated: true },
              outputs: { scriptName: script },
            });
          }
          case "WorkerVersion": {
            assertSupportedClassBindings(input.spec, input.offering);
            const workerRelation = input.relations?.find(
              (candidate) => candidate.pointer === "/worker",
            );
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (
              !worker ||
              !workerRelation ||
              workerRelation.targetUid !== worker.metadata.uid ||
              worker.metadata.space !== input.identity.space ||
              !RESOURCE_UID.test(worker.metadata.uid)
            ) {
              return failed("not_found", "the Worker Version has no exact worker relation");
            }
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const versionId = await versionIdOf(input.identity.tenantRef, {
              space: input.identity.space,
              name: input.identity.name,
            });
            const materialized = await readVersionSnapshot(script, versionId);
            if (materialized.state === "absent") {
              return failed("not_found", "the Worker Version is not materialized");
            }
            if (materialized.state === "corrupt") {
              return failed("provider_error", "the Worker Version materialization is corrupt");
            }
            const assetFailure = assetContractFailure(materialized.prepared);
            if (assetFailure) return assetFailure;
            const bindings = await readVersionBindings(script, versionId);
            if (!bindings?.handlers) {
              return failed(
                "unavailable",
                "the Worker Version requires authoritative reapply",
                true,
              );
            }
            // Import and observe must prove the caller's declaration, not
            // merely find some valid retained version at the same address.
            const artifacts = declaredVersionArtifacts(input);
            const meta = materialized.prepared.meta;
            if (
              meta.manifestDigest !== artifacts.manifestDigest ||
              meta.assets?.manifestDigest !== artifacts.assets?.manifestDigest ||
              meta.assets?.notFoundHandling !== artifacts.assets?.notFoundHandling ||
              meta.assets?.runWorkerFirst !== artifacts.assets?.runWorkerFirst
            ) {
              return failed("conflict", "the retained Worker Version has different artifacts");
            }
            const handlers = declaredHandlers(input.spec);
            if (!sameStrings(bindings.handlers, handlers)) {
              return failed(
                "conflict",
                "the retained Worker Version has different declared handlers",
              );
            }
            // Observation has no opaque runtime Binding material, so it proves
            // only the immutable ownership edge added by worker.service here;
            // apply/recovery remain responsible for the full data projection.
            const serviceBindings = await declaredServiceBindings(input, script, new Set());
            const actorBindings = await declaredActorBindings(
              input,
              script,
              new Set(serviceBindings.map((binding) => binding.name)),
            );
            const workflowBindings = await declaredWorkflowBindings(
              input,
              script,
              new Set([
                ...serviceBindings.map((binding) => binding.name),
                ...actorBindings.map((binding) => binding.name),
              ]),
            );
            let pinnedWorkflowDigest: string | undefined;
            if (workflowBindings.length > 0) {
              const authority = options.workflowVersionAuthority;
              const canonical =
                authority && input.identity.uid
                  ? await readCanonicalWorkflowVersion({
                      tenantId: input.identity.tenantRef,
                      workerVersionResourceUid: input.identity.uid,
                    })
                  : null;
              if (
                !canonical ||
                canonical.tenantId !== input.identity.tenantRef ||
                canonical.resourceUid !== input.identity.uid ||
                canonical.state !== "active" ||
                canonical.providerPackRef !== id ||
                canonical.providerInstallationRef !== "local.primary" ||
                canonical.nativeId !== input.nativeId ||
                parseSelfhostNativeId("WorkerVersion", canonical.nativeId)?.script !== script ||
                parseSelfhostNativeId("WorkerVersion", canonical.nativeId)?.versionId !==
                  versionId ||
                !canonical.nativeId.startsWith(`selfhost-version:${script}:${versionId}:`) ||
                canonical.observed.scriptName !== script ||
                canonical.observed.versionId !== versionId ||
                canonical.observed.workflowBindingsDigest !== bindings.digest
              ) {
                return failed(
                  "conflict",
                  "the Workflow Version has no exact canonical binding pin",
                );
              }
              pinnedWorkflowDigest = bindings.digest;
            }
            if (
              !sameVersionAuthority(bindings, worker.metadata.uid, serviceBindings) ||
              !sameActorBindingAuthority(bindings, input.identity.uid, actorBindings) ||
              !sameWorkflowBindingAuthority(bindings, input.identity.uid, workflowBindings) ||
              !sameSelfhostStandardServiceDeclaration(input.spec, bindings.externalServices)
            ) {
              return failed(
                "conflict",
                "the retained Worker Version has different environment bindings",
              );
            }
            const verificationFailure = await verifyPreparedWorkerModule(
              materialized.prepared,
              handlers,
            );
            if (verificationFailure) return verificationFailure;
            return succeeded({
              nativeId: input.nativeId,
              observed: {
                scriptName: script,
                versionId,
                materialized: true,
                materializationDigest: materialized.prepared.materializationDigest,
                ...(pinnedWorkflowDigest ? { workflowBindingsDigest: pinnedWorkflowDigest } : {}),
              },
              outputs: {
                scriptName: script,
                versionId,
                materializationDigest: materialized.prepared.materializationDigest,
              },
            });
          }
          case "WorkerDeployment": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (!worker) return failed("not_found", "the Worker Deployment has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const { state } = await readScriptState(script);
            const desired = await declaredWorkerDeployment(input);
            if (!state.deployment) {
              return state.activeVersion
                ? failed(
                    "unavailable",
                    "the retained Worker Deployment requires authoritative reapply",
                    true,
                  )
                : failed("not_found", "the Worker Deployment is not durably active");
            }
            if (JSON.stringify(state.deployment.versions) !== JSON.stringify(desired.versions)) {
              return failed("conflict", "the retained Worker Deployment has different Versions");
            }
            const serving = await runtimeOperation(async () =>
              runtime.has(script, await runtimeGeneration(script, state)),
            );
            if (!serving) {
              return failed(
                "unavailable",
                "the Worker runtime is not serving the deployment",
                true,
              );
            }
            return succeeded({
              nativeId: input.nativeId,
              observed: {
                scriptName: script,
                ...(desired.versions.length === 1
                  ? { activeVersionId: desired.versions[0]?.versionId as string }
                  : {}),
                versions: desired.versions.map(({ versionId, weight }) => ({
                  versionId,
                  weight,
                })),
                serving,
              },
              outputs: {},
            });
          }
          case "WorkerEndpoint": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (!worker) return failed("not_found", "the Worker Endpoint has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const { state } = await readScriptState(script);
            if (!state.endpointHostname || !hasDeployment(state)) {
              return failed("not_found", "the Worker endpoint is not durably attached");
            }
            if (
              !(await runtimeOperation(async () =>
                runtime.has(script, await runtimeGeneration(script, state)),
              ))
            ) {
              return failed("unavailable", "the Worker runtime is not serving the endpoint", true);
            }
            return succeeded({
              nativeId: input.nativeId,
              observed: { enabled: true, scriptName: script, serving: true },
              outputs: {
                hostname: state.endpointHostname,
                url: `https://${state.endpointHostname}/`,
              },
            });
          }
          case "WorkerCustomDomain": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            const hostname =
              typeof input.spec.hostname === "string"
                ? input.spec.hostname.toLowerCase().replace(/\.$/u, "")
                : null;
            if (!hostname) return failed("not_found", "the custom domain records no hostname");
            if (!worker) return failed("not_found", "the custom domain has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const { state } = await readScriptState(script);
            if (!state.domains.includes(hostname) || !hasDeployment(state)) {
              return failed("not_found", "the custom domain is not durably attached");
            }
            if (
              !(await runtimeOperation(async () =>
                runtime.has(script, await runtimeGeneration(script, state)),
              ))
            ) {
              return failed(
                "unavailable",
                "the Worker runtime is not serving the custom domain",
                true,
              );
            }
            return succeeded({
              nativeId: input.nativeId,
              observed: { hostname, scriptName: script, serving: true },
              outputs: {},
            });
          }
          case "WorkerCronTrigger": {
            if (!isReleasedSelfhostCronForm(input.offering.form)) {
              return failed("denied", "this self-host provider does not own this Cron Form");
            }
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            const cron = typeof input.spec?.cron === "string" ? input.spec.cron : null;
            const resourceUid = input.identity.uid;
            if (!cron || !resourceUid || !RESOURCE_UID.test(resourceUid)) {
              return failed("not_found", "the cron trigger records no exact owner");
            }
            if (!worker) return failed("not_found", "the cron trigger has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            if (
              parseSelfhostNativeId(
                "WorkerCronTrigger",
                input.nativeId,
                input.spec,
                input.relations,
              )?.script !== script
            ) {
              return failed(
                "not_found",
                "the Cron Trigger native identity does not match its Worker",
              );
            }
            const { state } = await readScriptState(script);
            if (
              !state.cronOwners?.some(
                (owner) => owner.resourceUid === resourceUid && owner.cron === cron,
              )
            ) {
              return failed("not_found", "the cron trigger is not durably attached");
            }
            return succeeded({
              nativeId: input.nativeId,
              observed: {
                cron,
                scriptName: script,
                // Attached and, if anything on this machine would fire it, firing.
                scheduled: await eventsDeliverable(script, state),
              },
              outputs: {},
            });
          }
          case "QueueConsumer": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            const queue = attachedQueue(input, "/queue");
            const declaredDeadLetter = input.spec.deadLetterQueue !== undefined;
            const deadLetterQueue = declaredDeadLetter
              ? attachedQueue(input, "/deadLetterQueue")
              : null;
            if (!worker || !queue || (declaredDeadLetter && !deadLetterQueue)) {
              return failed("not_found", "the Queue Consumer has no attachment relations");
            }
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const { state } = await readScriptState(script);
            const attached = (state.consumers ?? []).find((entry) => entry.queue === queue.queue);
            if (!attached) {
              return failed("not_found", "the Queue Consumer is not durably attached");
            }
            if (
              attached.queueName !== queue.queueName ||
              (deadLetterQueue
                ? attached.deadLetterQueue?.queue !== deadLetterQueue.queue ||
                  attached.deadLetterQueue.queueName !== deadLetterQueue.queueName
                : attached.deadLetterQueue !== undefined)
            ) {
              return failed(
                "not_found",
                "the Queue Consumer must be reapplied to restore its portable queue identity",
              );
            }
            return succeeded({
              nativeId: input.nativeId,
              observed: {
                queueName: queue.queue,
                scriptName: script,
                delivering: await eventsDeliverable(script, state),
              },
              outputs: {},
            });
          }
          default: {
            const made = await namespaceResult(dispatchKind(input.offering), input, input.nativeId);
            return succeeded({
              nativeId: input.nativeId,
              observed: made.observed,
              outputs: made.outputs,
            });
          }
        }
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      }
    },

    async delete(input): Promise<ProviderTicket> {
      if (dispatchKind(input.offering) === "ActorNamespace") {
        if (input.operationMode === "recovery" || input.providerHandle) {
          return failed("unavailable", "Actor namespace deletion needs read-only recovery", true);
        }
        const uid = input.identity.uid;
        if (
          !uid ||
          !RESOURCE_UID.test(uid) ||
          input.nativeId !== `selfhost-actor:${uid}` ||
          !options.actorNamespace
        ) {
          return failed("not_found", "the Actor namespace identity is malformed");
        }
        const scope = { tenantId: input.identity.tenantRef, namespaceResourceUid: uid };
        try {
          await options.actorNamespace.forgetNamespace(scope);
          if (!(await options.actorNamespace.namespaceAbsent(scope))) {
            return failed("unavailable", "the Actor namespace delete did not settle", true);
          }
        } catch {
          return failed("unavailable", "the Actor namespace delete did not settle", true);
        }
        return succeeded({ nativeId: input.nativeId, observed: { deleted: true }, outputs: {} });
      }
      if (dispatchKind(input.offering) === "ContainerEndpoint")
        return containerEndpointLifecycle && isConfiguredContainerEndpointOffering(input.offering)
          ? await containerEndpointLifecycle.delete(input)
          : failed("unavailable", "the local Container endpoint ingress is not installed");
      if (dispatchKind(input.offering) === "ContainerService")
        return containerLifecycle && isConfiguredContainerOffering(input.offering)
          ? await containerLifecycle.delete(input)
          : failed("unavailable", "the local Container runtime is not installed");
      if (input.operationMode === "recovery" && !input.providerHandle) {
        return failed("unavailable", "provider mutation recovery requires an opaque handle", true);
      }
      if (input.providerHandle) {
        return failed("unavailable", "self-host delete recovery cannot poll this handle", true);
      }
      const done = (): ProviderTicket =>
        succeeded({ nativeId: input.nativeId, observed: { deleted: true }, outputs: {} });
      let release: (() => void) | undefined;
      try {
        release = await acquireWorkerMutation(input);
        // The current ObjectBucket holds bytes, so its delete is the one on this
        // Host that can refuse. The retained v1beta1 drain falls through to the
        // default below: it never held anything here.
        if (currentObjectBucket(input.offering)) return await deleteObjectBucket(input);
        if (isConfiguredVectorIndexOffering(input.offering)) return await vectorDelete(input);
        switch (dispatchKind(input.offering)) {
          case "ModuleWorker": {
            const script = await scriptOf(input.identity.tenantRef, {
              space: input.identity.space,
              name: input.identity.name,
            });
            if (runtime.publish) {
              await runtimeOperation(() =>
                (runtime.publish as NonNullable<WorkerdRuntime["publish"]>)(script, null),
              );
            } else {
              await runtimeOperation(() => runtime.remove(script));
              await runtimeOperation(() => runtime.reload());
            }
            await rm(join(versionsRoot, script), { recursive: true, force: true });
            await bindingStoreOperation(() => versionBindings.removeScript(script));
            await removeScriptState(script);
            // The next-fire state goes with the Worker. Leaving it would make a
            // Worker declared again under the same name inherit a schedule
            // nobody asked for.
            await options.events?.forgetSchedules(script);
            return done();
          }
          case "WorkerVersion": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (worker) {
              const script = await scriptOf(input.identity.tenantRef, worker.metadata);
              const versionId = await versionIdOf(input.identity.tenantRef, {
                space: input.identity.space,
                name: input.identity.name,
              });
              const current = await readScriptState(script);
              let active: WorkerdActiveDeployment | null = null;
              if (runtime.publish) {
                try {
                  active = await readWorkerdActiveDeployment(dataRoot, script);
                } catch {
                  return failed(
                    "unavailable",
                    "the active Worker Deployment cannot be read for Version deletion",
                    true,
                  );
                }
                if (current.state.deployment && active === null) {
                  return failed(
                    "unavailable",
                    "the active Worker Deployment is crossing generations",
                    true,
                  );
                }
              }
              if (
                current.state.deployment?.versions.some(
                  (version) => version.versionId === versionId,
                ) ||
                active?.versions.some((version) => version.versionId === versionId)
              ) {
                return failed("conflict", "the Worker Version is still in an active Deployment");
              }
              if (current.state.activeVersion === versionId) {
                await writeScriptState(script, current, {
                  domains: current.state.domains,
                  ...(current.state.endpointHostname
                    ? { endpointHostname: current.state.endpointHostname }
                    : {}),
                });
                await rm(join(versionsRoot, script, versionId), { recursive: true, force: true });
                await bindingStoreOperation(() => versionBindings.remove(script, versionId));
                await publishScript(script);
              } else {
                await rm(join(versionsRoot, script, versionId), { recursive: true, force: true });
                await bindingStoreOperation(() => versionBindings.remove(script, versionId));
              }
            }
            return done();
          }
          case "WorkerDeployment": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (worker) {
              const script = await scriptOf(input.identity.tenantRef, worker.metadata);
              const current = await readScriptState(script);
              const {
                activeVersion: _activeVersion,
                deployment: _deployment,
                ...retained
              } = current.state;
              await writeScriptState(script, current, retained);
              await publishScript(script);
            }
            return done();
          }
          case "WorkerEndpoint": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (worker) {
              const script = await scriptOf(input.identity.tenantRef, worker.metadata);
              const current = await readScriptState(script);
              const { endpointHostname: _endpointHostname, ...retained } = current.state;
              await writeScriptState(script, current, retained);
              if (hasDeployment(current.state)) await publishScript(script);
            }
            return done();
          }
          case "WorkerCustomDomain": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            const hostname =
              typeof input.spec?.hostname === "string"
                ? input.spec.hostname.toLowerCase().replace(/\.$/u, "")
                : null;
            if (worker && hostname) {
              const script = await scriptOf(input.identity.tenantRef, worker.metadata);
              const current = await readScriptState(script);
              await writeScriptState(script, current, {
                ...current.state,
                domains: current.state.domains.filter((entry) => entry !== hostname),
              });
              if (hasDeployment(current.state)) await publishScript(script);
            }
            return done();
          }
          case "WorkerCronTrigger": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            const cron = typeof input.spec?.cron === "string" ? input.spec.cron : null;
            const resourceUid = input.identity.uid;
            if (!worker || !cron || !resourceUid || !RESOURCE_UID.test(resourceUid)) {
              throw new SelfhostFailure(
                failed("invalid_spec", "the Cron Trigger identity is incomplete"),
              );
            }
            if (!isReleasedSelfhostCronForm(input.offering.form)) {
              throw new SelfhostFailure(
                failed("denied", "this self-host provider does not own this Cron Form"),
              );
            }
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            if (
              parseSelfhostNativeId(
                "WorkerCronTrigger",
                input.nativeId,
                input.spec,
                input.relations,
              )?.script !== script
            ) {
              throw new SelfhostFailure(
                failed("invalid_spec", "the Cron Trigger cannot change its Worker binding"),
              );
            }
            const next = await rewriteAttachments(script, async (state) => {
              const owners = await cronOwnersForMutation(state, input, worker);
              const owner = owners.find((entry) => entry.resourceUid === resourceUid);
              if (!owner) return state;
              if (owner.cron !== cron) {
                throw new SelfhostFailure(
                  failed("conflict", "the Cron Trigger owner state changed"),
                );
              }
              const nextOwners = owners.filter((entry) => entry.resourceUid !== resourceUid);
              return { ...state, cronOwners: nextOwners, crons: cronExpressions(nextOwners) };
            });
            // A previous attempt may have committed owner removal and then
            // failed to clear the scheduler row. Retrying the same delete may
            // clear that orphan, but never a row still shared by another owner.
            if (!next.crons?.includes(cron)) {
              await options.events?.forgetSchedules(script, cron);
            }
            return done();
          }
          case "QueueConsumer": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            const parsed = parseSelfhostNativeId(
              "QueueConsumer",
              input.nativeId,
              input.spec,
              input.relations,
            );
            const queueName =
              typeof parsed?.data.queueName === "string" ? parsed.data.queueName : null;
            if (worker && queueName) {
              const script = await scriptOf(input.identity.tenantRef, worker.metadata);
              // The messages stay: they belong to the queue, not to the
              // attachment that was draining it, and dropping durable bytes
              // inside an apply is not this seam's job.
              await rewriteAttachments(script, (state) => ({
                ...state,
                consumers: (state.consumers ?? []).filter((entry) => entry.queue !== queueName),
              }));
            }
            return done();
          }
          case "AtLeastOnceQueue": {
            // The messages go with the queue, for the same reason a namespace's
            // rows do: a customer who deleted a queue and declares one with the
            // same name has asked for an empty queue.
            const queueId = selfhostNamespaceName("selfhost-queue", input.nativeId);
            if (queueId && options.dataPlaneMaintenance) {
              await options.dataPlaneMaintenance.deleteQueue(queueId);
            }
            return done();
          }
          case "EdgeKVNamespace": {
            // The rows go with the namespace. Leaving them was defensible while
            // `EdgeKVNamespace` was a name with nothing behind it; now that it
            // is a store, leaving them means a customer who deleted a namespace
            // still has their data on this machine — and, before the id
            // included the Resource UID, still served from it.
            const namespaceId = selfhostNamespaceName("selfhost-kv", input.nativeId);
            if (namespaceId && options.dataPlaneMaintenance) {
              await options.dataPlaneMaintenance.deleteKvNamespace(namespaceId);
            }
            return done();
          }
          case "SQLiteDatabase":
          case "sql_database": {
            // The Resource's own delete removes its durable bytes. The data
            // plane closes the cached handle first, then unlinks only this
            // exact database file and SQLite sidecars.
            const name = selfhostNamespaceName("selfhost-sqlite", input.nativeId);
            if (!name) return failed("invalid_spec", "the SQLite database identity is malformed");
            if (!options.dataPlaneMaintenance) {
              return sqliteStorageState(databaseFilesystemPath(name)) === "absent"
                ? done()
                : failed("unavailable", "SQLite database storage is unavailable", true);
            }
            try {
              options.dataPlaneMaintenance.deleteDatabase(name);
            } catch {
              return failed("unavailable", "the SQLite database could not be deleted", true);
            }
            return done();
          }
          default:
            // Buckets and anything else with nothing durable behind it here:
            // the lifecycle delete removes the declaration and there is nothing
            // else on this machine that was the Resource.
            return done();
        }
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      } finally {
        release?.();
      }
    },

    /**
     * Read-only cancellation recovery for the local provider.
     *
     * A process can die after `delete` removed the files but before the Host
     * recorded its receipt. Replaying the local mutation would hide that
     * acknowledgement gap and could also remove a newer incarnation. The
     * recovery seam therefore checks only durable state plus runtime serving
     * truth; it never calls `remove`, rewrites desired state, or reloads.
     */
    async recoverDelete(input): Promise<ProviderTicket> {
      if (dispatchKind(input.offering) === "ActorNamespace") {
        const uid = input.identity.uid;
        if (
          !uid ||
          !RESOURCE_UID.test(uid) ||
          input.nativeId !== `selfhost-actor:${uid}` ||
          !options.actorNamespace
        ) {
          return failed("not_found", "the Actor namespace identity is malformed");
        }
        try {
          return (await options.actorNamespace.namespaceAbsent({
            tenantId: input.identity.tenantRef,
            namespaceResourceUid: uid,
          }))
            ? succeeded({ nativeId: input.nativeId, observed: { deleted: true }, outputs: {} })
            : failed("unavailable", "the Actor namespace delete outcome is not proven", true);
        } catch {
          return failed("unavailable", "the Actor namespace delete outcome is not proven", true);
        }
      }
      if (dispatchKind(input.offering) === "ContainerEndpoint")
        return containerEndpointLifecycle && isConfiguredContainerEndpointOffering(input.offering)
          ? await containerEndpointLifecycle.delete(input)
          : failed("unavailable", "the local Container endpoint ingress is not installed");
      if (input.providerHandle) {
        return failed("unavailable", "self-host delete recovery cannot poll this handle", true);
      }
      if (dispatchKind(input.offering) === "ContainerService")
        return containerLifecycle && isConfiguredContainerOffering(input.offering)
          ? await containerLifecycle.recoverDelete(input)
          : failed("unavailable", "the local Container runtime is not installed");
      const done = (): ProviderTicket =>
        succeeded({ nativeId: input.nativeId, observed: { deleted: true }, outputs: {} });
      const uncertain = (): ProviderTicket =>
        failed(
          "unavailable",
          "the local delete outcome is not proven; operator repair is required",
          true,
        );
      const publicationAbsent = async (
        script: string,
        subject?: Parameters<NonNullable<WorkerdRuntime["observePublication"]>>[1],
      ): Promise<boolean> => {
        const observePublication = runtime.observePublication;
        return observePublication
          ? (await runtimeOperation(() => observePublication(script, subject))) === "absent"
          : false;
      };
      try {
        if (isConfiguredVectorIndexOffering(input.offering))
          return await vectorRecoverDelete(input);
        // The current ObjectBucket is the one namespace with residual bytes, so
        // "is it gone" is a question this Host reads rather than asserts. A
        // completed destroy leaves no object and no upload receipt, so both
        // being zero is what proves the delete ran; an unfinished upload still
        // standing means it did not, even though the delete would not have
        // refused on one.
        if (currentObjectBucket(input.offering)) {
          const name = selfhostNamespaceName("selfhost-bucket", input.nativeId);
          if (!name) return failed("not_found", "the bucket identity is malformed");
          if (!options.dataPlaneMaintenance) return done();
          const occupancy = await options.dataPlaneMaintenance.objectBucketOccupancy(name);
          return occupancy.objects === 0 && occupancy.uploads === 0 ? done() : uncertain();
        }
        switch (dispatchKind(input.offering)) {
          case "ModuleWorker": {
            const script = await scriptOf(input.identity.tenantRef, {
              space: input.identity.space,
              name: input.identity.name,
            });
            const parsed = parseSelfhostNativeId("ModuleWorker", input.nativeId, input.spec);
            if (parsed?.script !== script) {
              return failed("not_found", "the Worker identity is malformed");
            }
            const current = await readScriptState(script);
            return current.revision === null && (await publicationAbsent(script))
              ? done()
              : uncertain();
          }
          case "WorkerVersion": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (!worker) return failed("not_found", "the Worker Version has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const versionId = await versionIdOf(input.identity.tenantRef, {
              space: input.identity.space,
              name: input.identity.name,
            });
            const current = await readScriptState(script);
            // The immutable local Version is gone only when its whole
            // materialization directory is absent and it is no longer the
            // durable active generation. A different active generation may
            // still serve, which is fine for this non-active Version.
            const materialized = existsSync(join(versionsRoot, script, versionId));
            if (
              materialized ||
              current.state.activeVersion === versionId ||
              current.state.deployment?.versions.some((version) => version.versionId === versionId)
            ) {
              return uncertain();
            }
            // Durable removal is not serving absence even when a different
            // Deployment is now desired: its publication may have failed and
            // the removed Version may still be in the old live graph.
            return (await publicationAbsent(script, { kind: "version", versionId }))
              ? done()
              : uncertain();
          }
          case "WorkerDeployment": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (!worker) return failed("not_found", "the Worker Deployment has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const parsed = parseSelfhostNativeId(
              "WorkerDeployment",
              input.nativeId,
              input.spec,
              input.relations,
            );
            if (parsed?.script !== script) {
              return failed("not_found", "the Worker Deployment identity is malformed");
            }
            const current = await readScriptState(script);
            return current.state.activeVersion === undefined &&
              current.state.deployment === undefined &&
              (await publicationAbsent(script))
              ? done()
              : uncertain();
          }
          case "WorkerEndpoint": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (!worker) return failed("not_found", "the Worker route has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const parsed = parseSelfhostNativeId(
              "WorkerEndpoint",
              input.nativeId,
              input.spec,
              input.relations,
            );
            if (!parsed?.hostname || parsed.script !== script) {
              return failed("not_found", "the Worker Endpoint identity is malformed");
            }
            const current = await readScriptState(script);
            return current.state.endpointHostname !== parsed.hostname &&
              (await publicationAbsent(script, { kind: "hostname", hostname: parsed.hostname }))
              ? done()
              : uncertain();
          }
          case "WorkerCustomDomain": {
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            if (!worker) return failed("not_found", "the Worker route has no worker relation");
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            const parsed = parseSelfhostNativeId(
              "WorkerCustomDomain",
              input.nativeId,
              { ...input.spec, scriptName: script },
              input.relations,
            );
            if (!parsed?.hostname || parsed.script !== script) {
              return failed("not_found", "the Worker CustomDomain identity is malformed");
            }
            const current = await readScriptState(script);
            return !current.state.domains.includes(parsed.hostname) &&
              (await publicationAbsent(script, { kind: "hostname", hostname: parsed.hostname }))
              ? done()
              : uncertain();
          }
          case "WorkerCronTrigger": {
            if (!isReleasedSelfhostCronForm(input.offering.form)) return uncertain();
            const worker = relationResource(input.relations, "/worker", "ModuleWorker");
            const resourceUid = input.identity.uid;
            const cron = typeof input.spec?.cron === "string" ? input.spec.cron : null;
            if (
              !worker ||
              !resourceUid ||
              !RESOURCE_UID.test(resourceUid) ||
              !cron ||
              !parseWorkerCron(cron)
            ) {
              return uncertain();
            }
            const script = await scriptOf(input.identity.tenantRef, worker.metadata);
            if (
              parseSelfhostNativeId(
                "WorkerCronTrigger",
                input.nativeId,
                input.spec,
                input.relations,
              )?.script !== script
            ) {
              return uncertain();
            }
            let state: ReadonlyScriptState;
            try {
              state = await readSelfhostState(selfhostScriptStateRoot(dataRoot), script);
            } catch {
              return uncertain();
            }
            if (!state.exists) return done();
            if (!state.cronOwners) return uncertain();
            return state.cronOwners.some((owner) => owner.resourceUid === resourceUid)
              ? uncertain()
              : done();
          }
          case "SQLiteDatabase":
          case "sql_database": {
            const name = selfhostNamespaceName("selfhost-sqlite", input.nativeId);
            if (!name) return failed("not_found", "the SQLite database identity is malformed");
            return sqliteStorageState(databaseFilesystemPath(name)) === "absent"
              ? done()
              : uncertain();
          }
          default:
            // Namespace resources have no mutable local object; their delete
            // is a durable declaration transition and has no residual bytes
            // for this provider to read back.
            return done();
        }
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        if (error instanceof SelfhostReadbackMalformed) return uncertain();
        throw error;
      }
    },

    /** Maintenance-lane convergence for a removed Worker publication or route. */
    async convergeDelete(input): Promise<ProviderTicket> {
      const recoverDelete = this.recoverDelete;
      if (!recoverDelete) throw new Error("self-host delete recovery is unavailable");
      if (input.providerHandle) {
        return failed("unavailable", "self-host delete recovery cannot poll this handle", true);
      }
      const kind = dispatchKind(input.offering);
      if (kind === "ContainerService")
        return containerLifecycle && isConfiguredContainerOffering(input.offering)
          ? await containerLifecycle.delete(input)
          : failed("unavailable", "the local Container runtime is not installed");
      if (
        kind === "ModuleWorker" ||
        kind === "WorkerDeployment" ||
        kind === "WorkerEndpoint" ||
        kind === "WorkerCustomDomain"
      ) {
        let release: (() => void) | undefined;
        try {
          release = await acquireWorkerMutation(input);
          const worker =
            kind === "ModuleWorker"
              ? input.identity
              : relationResource(input.relations, "/worker", "ModuleWorker")?.metadata;
          if (!worker) return failed("not_found", "the Worker route has no worker relation");
          const script = await scriptOf(input.identity.tenantRef, worker);
          const parsed = parseSelfhostNativeId(
            kind,
            input.nativeId,
            kind === "WorkerCustomDomain" ? { ...input.spec, scriptName: script } : input.spec,
            input.relations,
          );
          if (parsed?.script !== script) {
            return failed("not_found", "the Worker delete identity is malformed");
          }
          const hostname =
            kind === "WorkerEndpoint" || kind === "WorkerCustomDomain"
              ? parsed.hostname
              : undefined;
          if ((kind === "WorkerEndpoint" || kind === "WorkerCustomDomain") && !hostname) {
            return failed("not_found", "the Worker route identity is malformed");
          }
          const desiredGone = (current: Awaited<ReturnType<typeof readScriptState>>): boolean => {
            switch (kind) {
              case "ModuleWorker":
                return current.revision === null;
              case "WorkerDeployment":
                return (
                  current.state.activeVersion === undefined &&
                  current.state.deployment === undefined
                );
              case "WorkerEndpoint":
                return current.state.endpointHostname !== hostname;
              case "WorkerCustomDomain":
                return !current.state.domains.includes(hostname as string);
              default:
                return false;
            }
          };
          const current = await readScriptState(script);
          if (!desiredGone(current)) return await recoverDelete(input);

          const observePublication = runtime.observePublication;
          if (!observePublication) return await recoverDelete(input);
          const subject = hostname ? ({ kind: "hostname", hostname } as const) : undefined;
          const publication = await runtimeOperation(() => observePublication(script, subject));
          if (publication === "absent") return await recoverDelete(input);

          // Recovery may only republish the current desired graph. A delayed
          // runtime observation must not authorize replacing a new declaration.
          const latest = await readScriptState(script);
          if (latest.revision !== current.revision || !desiredGone(latest)) {
            return failed(
              "unavailable",
              "the Worker runtime changed while delete convergence was being prepared",
              true,
            );
          }
          await publishScript(script);
          const after = await runtimeOperation(() => observePublication(script, subject));
          if (after !== "absent") {
            return failed("unavailable", "the Worker runtime did not prove the route absent", true);
          }
          return await recoverDelete(input);
        } catch (error) {
          if (error instanceof SelfhostFailure) return error.ticket;
          throw error;
        } finally {
          release?.();
        }
      }
      if (kind !== "WorkerVersion") {
        return await recoverDelete(input);
      }
      const worker = relationResource(input.relations, "/worker", "ModuleWorker");
      if (!worker) return failed("not_found", "the Worker Version has no worker relation");

      let release: (() => void) | undefined;
      try {
        release = await acquireWorkerMutation(input);
        const script = await scriptOf(input.identity.tenantRef, worker.metadata);
        const versionId = await versionIdOf(input.identity.tenantRef, {
          space: input.identity.space,
          name: input.identity.name,
        });
        const current = await readScriptState(script);
        const currentVersionMaterialized = existsSync(join(versionsRoot, script, versionId));
        const currentVersionDesired =
          current.state.activeVersion === versionId ||
          current.state.deployment?.versions.some((version) => version.versionId === versionId) ===
            true;
        if (currentVersionMaterialized || currentVersionDesired) {
          return await recoverDelete(input);
        }
        // A different desired Version is not the stale deployment this repair
        // is allowed to stop. Ordinary read-only recovery still settles a
        // genuinely non-active Version deletion without touching that runtime.
        if (current.state.activeVersion !== undefined || current.state.deployment !== undefined) {
          return await recoverDelete(input);
        }

        const observePublication = runtime.observePublication;
        const publication = observePublication
          ? await runtimeOperation(() => observePublication(script))
          : "unknown";
        if (publication === "absent") return await recoverDelete(input);

        // Fence the empty publication against a replacement written while the
        // serving readback was in flight. The mutation path itself re-reads
        // durable state, but this exact revision check keeps it from stopping a
        // newly desired generation in the ordinary same-process race.
        const latest = await readScriptState(script);
        if (
          latest.revision !== current.revision ||
          existsSync(join(versionsRoot, script, versionId)) ||
          latest.state.activeVersion !== undefined ||
          latest.state.deployment !== undefined
        ) {
          return failed(
            "unavailable",
            "the Worker runtime changed while delete convergence was being prepared",
            true,
          );
        }

        // Reuse the canonical state-to-runtime publication path. With no
        // desired Worker generation it sends only the empty publication; no
        // removed Version body is reconstructed or replayed.
        await publishScript(script);
        const after = observePublication
          ? await runtimeOperation(() => observePublication(script))
          : "unknown";
        if (after !== "absent") {
          return failed(
            "unavailable",
            "the Worker runtime did not prove the deleted Version absent",
            true,
          );
        }
        return await recoverDelete(input);
      } catch (error) {
        if (error instanceof SelfhostFailure) return error.ticket;
        throw error;
      } finally {
        release?.();
      }
    },

    async adopt(input): Promise<ProviderTicket> {
      if (isReleasedSelfhostCronForm(input.offering.form)) {
        return failed("denied", "Cron Trigger import is not supported by this self-host provider");
      }
      if (input.operationMode === "recovery" && !input.providerHandle) {
        return failed("unavailable", "provider mutation recovery requires an opaque handle", true);
      }
      if (input.providerHandle) {
        return failed("unavailable", "self-host adopt recovery cannot poll this handle", true);
      }
      // `import` is the one lifecycle whose native address comes from the
      // caller, and a bucket id is the whole of the isolation between two
      // tenants' objects on this machine. So adoption is fenced to the exact
      // incarnation this Host itself derives for the Resource address being
      // imported onto: another tenant's bucket, and a name that is not one of
      // this Host's at all, are both refused before anything is read.
      if (currentObjectBucket(input.offering)) {
        try {
          const derived = await objectBucketIdentity(input);
          if (input.nativeId !== selfhostObjectBucketNativeId(derived)) {
            return failed(
              "invalid_spec",
              "this Host adopts only the bucket it derives for this Resource address",
            );
          }
          return objectBucketResult(derived);
        } catch (error) {
          if (error instanceof SelfhostFailure) return error.ticket;
          throw error;
        }
      }
      // Adoption records a claim on a native identity the caller names. Local
      // resources are namespace agreements keyed by declared identity, so the
      // adopted state is recomputed the same way apply computes it, while the
      // caller's native identity is held verbatim.
      const observed = await this.observe(input);
      if (observed.phase !== "succeeded") return observed;
      return succeeded({ ...observed.result, nativeId: input.nativeId });
    },

    sqliteMigrations: {
      readLedger: async (input: {
        readonly nativeId: string;
        readonly target: ProviderSqliteMigrationReadTarget;
      }): Promise<ProviderValue<readonly ProviderSqliteMigrationIdentity[]>> => {
        const path = sqlitePathOf(input.nativeId, databaseFilesystemPath);
        if (!path) {
          return {
            ok: false,
            failure: {
              code: "invalid_spec",
              message: "the database identity is invalid",
              retryable: false,
            },
          };
        }
        if (!existsSync(path)) return { ok: true, value: [] };
        const database = new Database(path);
        try {
          // A running Worker holds its own handle on this same file, so a
          // ledger read can arrive while a statement of the tenant's is
          // writing. SQLite's default is to fail immediately rather than wait,
          // which would report "the ledger is unreadable" for a lock that was
          // about to clear.
          database.exec(`PRAGMA busy_timeout = ${SQLITE_LOCK_WAIT_MS}`);
          const present = database
            .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
            .all(SQLITE_MIGRATION_LEDGER);
          if (present.length === 0) return { ok: true, value: [] };
          const rows = database
            .query(
              `SELECT sequence, path, digest FROM ${SQLITE_MIGRATION_LEDGER} ORDER BY sequence`,
            )
            .all() as { sequence: number; path: string; digest: string }[];
          const ledger: ProviderSqliteMigrationIdentity[] = [];
          for (const [index, row] of rows.entries()) {
            if (row.sequence !== index + 1 || !migrationPath(row.path) || !sha256(row.digest)) {
              return {
                ok: false,
                failure: {
                  code: "provider_error",
                  message: "the migration ledger is malformed",
                  retryable: false,
                },
              };
            }
            ledger.push({ path: row.path, digest: row.digest as `sha256:${string}` });
          }
          return { ok: true, value: ledger };
        } finally {
          database.close();
        }
      },
      applySuffix: async (input: {
        readonly operationId: string;
        readonly operationMode: "initial" | "recovery";
        readonly executionAuthority?: ProviderExecutionAuthority;
        readonly nativeId: string;
        readonly target: ProviderSqliteMigrationTarget;
        readonly desired: readonly ProviderSqliteMigration[];
        readonly expectedPrefix: readonly ProviderSqliteMigrationIdentity[];
        readonly migrations: readonly ProviderSqliteMigration[];
      }): Promise<ProviderValue<undefined>> => {
        const path = sqlitePathOf(input.nativeId, databaseFilesystemPath);
        if (!path) {
          return {
            ok: false,
            failure: {
              code: "invalid_spec",
              message: "the database identity is invalid",
              retryable: false,
            },
          };
        }
        if (
          input.migrations.length < 1 ||
          !validMigrationProjection(input.desired, input.expectedPrefix, input.migrations)
        ) {
          return {
            ok: false,
            failure: {
              code: "invalid_spec",
              message: "the migration suffix is invalid",
              retryable: false,
            },
          };
        }
        const decoded: { path: string; digest: `sha256:${string}`; sql: string }[] = [];
        let totalBytes = 0;
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        for (const [index, migration] of input.desired.entries()) {
          if (!(migration.sql instanceof Uint8Array)) {
            return {
              ok: false,
              failure: {
                code: "invalid_spec",
                message: "a migration SQL payload is invalid",
                retryable: false,
              },
            };
          }
          totalBytes += migration.sql.byteLength;
          if (
            !Number.isSafeInteger(totalBytes) ||
            totalBytes > TAKOFORM_MAXIMUM_WORKER_BUNDLE_BYTES
          ) {
            return {
              ok: false,
              failure: {
                code: "invalid_spec",
                message: "the migration bundle is too large",
                retryable: false,
              },
            };
          }
          let sql: string;
          try {
            sql = decoder.decode(migration.sql);
          } catch {
            return {
              ok: false,
              failure: {
                code: "invalid_spec",
                message: "a migration is not UTF-8 SQL",
                retryable: false,
              },
            };
          }
          // A retained prefix is immutable history, not SQL to execute again.
          // Verify all bytes/identities above, but apply today's permission
          // policy only to the complete unapplied suffix before its first effect.
          if (index >= input.expectedPrefix.length && sql.length > 0) {
            try {
              assertSafeMigrationSql(sql);
            } catch {
              return {
                ok: false,
                failure: {
                  code: "invalid_spec",
                  message: "a migration SQL statement crosses its database authority",
                  retryable: false,
                },
              };
            }
          }
          if (index >= input.expectedPrefix.length) {
            decoded.push({ path: migration.path, digest: migration.digest, sql });
          }
        }
        await prepareSqliteMigrationPath(path);
        const database = new Database(path);
        try {
          // Same reason as the reader, and more pressing: this one takes a
          // write lock the tenant's own connection may be holding.
          database.exec(`PRAGMA busy_timeout = ${SQLITE_LOCK_WAIT_MS}`);
          const applied = input.expectedPrefix.map(({ path, digest }) => ({ path, digest }));
          for (const migration of decoded) {
            let transactionOpen = false;
            try {
              database.exec("BEGIN IMMEDIATE");
              transactionOpen = true;
              database.exec(SQLITE_MIGRATION_LEDGER_DDL);
              const rows = database
                .query(
                  `SELECT sequence, path, digest FROM ${SQLITE_MIGRATION_LEDGER} ORDER BY sequence`,
                )
                .all() as { sequence: number; path: string; digest: string }[];
              const matches =
                rows.length === applied.length &&
                rows.every(
                  (row, index) =>
                    row.sequence === index + 1 &&
                    row.path === applied[index]?.path &&
                    row.digest === applied[index]?.digest,
                );
              if (!matches) {
                database.exec("ROLLBACK");
                transactionOpen = false;
                return {
                  ok: false,
                  failure: {
                    code: "conflict",
                    message: "the database migration history moved",
                    retryable: false,
                  },
                };
              }
              const insert = database.prepare(
                `INSERT INTO ${SQLITE_MIGRATION_LEDGER} (sequence, path, digest) VALUES (?, ?, ?)`,
              );
              if (migration.sql.length > 0) database.exec(migration.sql);
              insert.run(applied.length + 1, migration.path, migration.digest);
              database.exec("COMMIT");
              transactionOpen = false;
              applied.push({ path: migration.path, digest: migration.digest });
            } catch (error) {
              if (transactionOpen) {
                try {
                  database.exec("ROLLBACK");
                } catch {
                  // The transaction may have already been rolled back by SQLite.
                }
              }
              return {
                ok: false,
                failure: {
                  code: "provider_error",
                  message: `a migration failed to apply: ${error instanceof Error ? error.message : "unknown"}`,
                  retryable: false,
                },
              };
            }
          }
          return { ok: true, value: undefined };
        } finally {
          database.close();
        }
      },
    },
  };
}

interface SelfhostReadbackParsed {
  readonly data: JsonObject;
  readonly script?: string;
  readonly versionId?: string;
  readonly hostname?: string;
  readonly databaseName?: string;
  readonly indexName?: string;
  readonly tenantId?: string;
  readonly resourceUid?: string;
}

function selfhostVectorScope(identity: ResourceIdentity): VectorIndexScope | null {
  if (
    typeof identity.tenantRef !== "string" ||
    !boundedSelfhostVectorString(identity.tenantRef, 1, 255) ||
    identity.tenantRef.includes("\u0000") ||
    typeof identity.uid !== "string" ||
    !RESOURCE_UID.test(identity.uid) ||
    !boundedSelfhostVectorString(identity.uid, 3, 128)
  ) {
    return null;
  }
  return { tenantId: identity.tenantRef, resourceUid: identity.uid };
}

function isExactSelfhostVectorBindingRef(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return (
    Object.keys(ref).sort().join(",") === "apiVersion,name,schemaDigest,version" &&
    ref.apiVersion === SELFHOST_VECTOR_BINDING_REF.apiVersion &&
    ref.name === SELFHOST_VECTOR_BINDING_REF.name &&
    ref.version === SELFHOST_VECTOR_BINDING_REF.version &&
    ref.schemaDigest === SELFHOST_VECTOR_BINDING_REF.schemaDigest
  );
}

function isExactSelfhostVectorInterfaceRef(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return (
    Object.keys(ref).sort().join(",") === "apiVersion,name,schemaDigest,version" &&
    ref.apiVersion === SELFHOST_VECTOR_INTERFACE_REF.apiVersion &&
    ref.name === SELFHOST_VECTOR_INTERFACE_REF.name &&
    ref.version === SELFHOST_VECTOR_INTERFACE_REF.version &&
    ref.schemaDigest === SELFHOST_VECTOR_INTERFACE_REF.schemaDigest
  );
}

function isWellFormedSelfhostActorClassSelection(input: {
  readonly providerInstallationRef: string;
  readonly binding: WorkerClassBindingSelection;
  readonly contracts: readonly WorkerClassRuntimeContract[];
}): boolean {
  try {
    const selection = input.binding;
    const contract = selection.contract;
    return (
      hasExactOwnKeys(selection, ["bindingRef", "contract", "workerFormRef", "versionFormRef"]) &&
      input.providerInstallationRef === "local.primary" &&
      input.contracts.length === 1 &&
      hasExactOwnKeys(contract, ["formRef", "packageDigest", "runtimeClassRef"]) &&
      canonicalJson(input.contracts[0]) === canonicalJson(contract) &&
      parseActorAbiRef(contract.runtimeClassRef)?.kind === "v2" &&
      isSha256Digest(contract.packageDigest) &&
      isExactSelfhostFormRef(selection.contract.formRef, "ActorNamespace") &&
      isExactSelfhostFormRef(selection.workerFormRef, "ModuleWorker") &&
      isExactSelfhostFormRef(selection.versionFormRef, "WorkerVersion") &&
      isExactSelfhostBindingRef(selection.bindingRef)
    );
  } catch {
    return false;
  }
}

function isSha256Digest(value: unknown): value is `sha256:${string}` {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/u.test(value);
}

function isExactSelfhostFormRef(
  value: unknown,
  kind: "ActorNamespace" | "ModuleWorker" | "WorkerVersion",
): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return (
    hasExactOwnKeys(ref, ["apiVersion", "kind", "definitionVersion", "schemaDigest"]) &&
    ref.apiVersion === "edge.forms.takoform.com" &&
    ref.kind === kind &&
    typeof ref.definitionVersion === "string" &&
    ref.definitionVersion.length > 0 &&
    isSha256Digest(ref.schemaDigest)
  );
}

function isExactSelfhostBindingRef(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return (
    hasExactOwnKeys(ref, ["apiVersion", "name", "version", "schemaDigest"]) &&
    (ref.apiVersion === "bindings.takoform.com/v1alpha1" ||
      ref.apiVersion === "bindings.takoform.com/v1alpha2") &&
    ref.name === "module-worker.actor" &&
    typeof ref.version === "string" &&
    ref.version.length > 0 &&
    isSha256Digest(ref.schemaDigest)
  );
}

function hasExactOwnKeys(value: object, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function sameSelfhostFormRef(
  left: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly definitionVersion: string;
    readonly schemaDigest: string;
  },
  right: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly definitionVersion: string;
    readonly schemaDigest: string;
  },
): boolean {
  return (
    left.apiVersion === right.apiVersion &&
    left.kind === right.kind &&
    left.definitionVersion === right.definitionVersion &&
    left.schemaDigest === right.schemaDigest
  );
}

function selfhostVectorNativeId(scope: VectorIndexScope): string {
  const digest = createHash("sha256")
    .update(`${scope.tenantId}\u0000${scope.resourceUid}`, "utf8")
    .digest("hex");
  return `${VECTOR_NATIVE_PREFIX}:tvi-${digest}`;
}

function sameSelfhostVectorConfig(left: VectorIndexConfig, right: VectorIndexConfig): boolean {
  return (
    left.dimension === right.dimension &&
    left.metric === right.metric &&
    canonicalJson(left.filterKeys) === canonicalJson(right.filterKeys)
  );
}

function selfhostVectorSucceeded(
  nativeId: string,
  index: VectorIndexIndex,
  count: number,
): ProviderTicket {
  return succeeded({
    nativeId,
    observed: {
      dimension: index.config.dimension,
      metric: index.config.metric,
      filterKeys: [...index.config.filterKeys],
      count,
    },
    outputs: {},
  });
}

function selfhostVectorStoreFailure(error: unknown): ProviderTicket {
  const code =
    error instanceof VectorIndexInvalidSpecError
      ? "invalid_spec"
      : error instanceof VectorIndexStoreError
        ? error.code
        : (() => {
            const value = errorCode(error);
            return value === "invalid_spec" || value === "quota" || value === "unavailable"
              ? value
              : "unavailable";
          })();
  switch (code) {
    case "invalid_spec":
      return failed("invalid_spec", "the VectorIndex declaration is invalid");
    case "quota":
      return failed("quota", "the VectorIndex record quota has been reached");
    case "unavailable":
      return failed("unavailable", "the VectorIndex storage is unavailable", true);
  }
}

function boundedSelfhostVectorString(value: string, minimum: number, maximum: number): boolean {
  const length = [...value].length;
  return length >= minimum && length <= maximum;
}

/**
 * Native IDs are opaque outside this adapter, but a descriptor still needs a
 * bounded, path-safe projection so a forged value can never escape dataRoot.
 * Operation suffixes are intentionally ignored after the stable address.
 */
function parseSelfhostNativeId(
  kind: string,
  value: string,
  spec?: JsonObject,
  relations?: readonly ProviderRelation[],
): SelfhostReadbackParsed | null {
  if (typeof value !== "string" || value.length < 1 || value.length > 4_096) return null;
  const parts = value.split(":");
  const script = safeSegment(parts[1]) ? parts[1] : undefined;
  const versionId = safeSegment(parts[2]) ? parts[2] : undefined;
  const workerRelation = relations?.find((relation) => relation.pointer === "/worker");
  const relationMeta = workerRelation?.resource.metadata;
  const relationData: JsonObject =
    relationMeta &&
    safeSegment(relationMeta.name) &&
    safeSegment(relationMeta.space) &&
    safeSegment(relationMeta.uid)
      ? {
          workerName: relationMeta.name,
          workerSpace: relationMeta.space,
          workerUid: relationMeta.uid,
        }
      : safeRelationData(spec);
  const relationScript =
    selfhostWorkerScript(relations) ??
    (safeSegment(spec?.scriptName) ? spec.scriptName : undefined) ??
    (safeSegment(spec?.workerScript) ? spec.workerScript : null);
  const endpointHostname = normalizedHostname(parts[2]);
  switch (kind) {
    case "ModuleWorker":
      return parts[0] === "selfhost-worker" && script
        ? { script, data: { scriptName: script } }
        : null;
    case "WorkerVersion":
      return parts[0] === "selfhost-version" && script && versionId
        ? {
            script,
            versionId,
            data: { scriptName: script, versionId, ...relationData },
          }
        : null;
    case "WorkerDeployment":
      return parts[0] === "selfhost-deployment" && script
        ? { script, data: { scriptName: script, ...relationData } }
        : null;
    case "WorkerEndpoint":
      return parts[0] === "selfhost-endpoint" && script && endpointHostname
        ? {
            script,
            hostname: endpointHostname,
            data: { scriptName: script, hostname: endpointHostname },
          }
        : null;
    case "WorkerCustomDomain": {
      const hostname = normalizedHostname(spec?.hostname);
      return parts[0] === "selfhost-domain" && hostname && relationScript && parts[1] === hostname
        ? {
            script: relationScript,
            hostname,
            data: { scriptName: relationScript, hostname, ...relationData },
          }
        : null;
    }
    case "WorkerCronTrigger": {
      const cron = optionalSafeString(spec?.cron);
      const resourceUid = optionalSafeString(spec?.resourceUid);
      return parts.length === 3 &&
        parts[0] === "selfhost-cron" &&
        script &&
        safeSegment(parts[2]) &&
        cron
        ? {
            script,
            ...(resourceUid && RESOURCE_UID.test(resourceUid) ? { resourceUid } : {}),
            data: { scriptName: script, cron, ...(resourceUid ? { resourceUid } : {}) },
          }
        : null;
    }
    case "QueueConsumer": {
      const queue = safeSegment(parts[1]) ? parts[1] : undefined;
      const consumerScript = safeSegment(parts[2]) ? parts[2] : undefined;
      return parts[0] === "selfhost-consumer" && queue && consumerScript
        ? {
            script: consumerScript,
            data: { queueName: queue, scriptName: consumerScript, ...relationData },
          }
        : null;
    }
    case "ObjectBucket":
    case "object_bucket": {
      // Two Forms share this kind: the retained v1beta1 drain, recorded under
      // an address-derived `local-bucket:` name, and the current one, recorded
      // under the incarnation this Host derives.
      const name = parts[0] === "local-bucket" || parts[0] === "selfhost-bucket" ? parts[1] : null;
      return name && safeSegment(name) ? { data: { bucketName: name } } : null;
    }
    case "EdgeKVNamespace":
      return parts[0] === "selfhost-kv" && safeSegment(parts[1])
        ? { data: { namespaceId: parts[1] as string } }
        : null;
    case "AtLeastOnceQueue":
      return parts[0] === "selfhost-queue" && safeSegment(parts[1])
        ? { data: { queueName: parts[1] as string } }
        : null;
    case "SQLiteDatabase":
    case "sql_database":
      return parts[0] === "selfhost-sqlite" && safeSegment(parts[1])
        ? { databaseName: parts[1] as string, data: { databaseName: parts[1] as string } }
        : null;
    case "VectorIndex": {
      const indexName =
        parts[0] === VECTOR_NATIVE_PREFIX && VECTOR_NATIVE_SEGMENT.test(parts[1] ?? "")
          ? (parts[1] as string)
          : null;
      if (!indexName) return null;
      const tenantId = optionalVectorReadbackScope(spec?.tenantId);
      const resourceUid = optionalVectorReadbackResourceUid(spec?.resourceUid);
      return {
        indexName,
        ...(tenantId === undefined ? {} : { tenantId }),
        ...(resourceUid === undefined ? {} : { resourceUid }),
        data: {
          indexName,
          ...(tenantId === undefined ? {} : { tenantId }),
          ...(resourceUid === undefined ? {} : { resourceUid }),
        },
      };
    }
    default:
      return null;
  }
}

/**
 * The one namespace or database a data binding's relation names, or null.
 *
 * Three independent facts have to agree before this returns: the relation
 * points at the expected Form kind, the deployment's native id was minted by
 * this provider for that kind, and the deployment's own published output names
 * the same thing. Any one of them alone can be stale after a reconcile; all
 * three agreeing is what makes the answer this Host's own.
 */
function selfhostNamespaceTarget(
  relation: ProviderRelation | undefined,
  prefix: string,
  resourceKind: string,
  databasePath: (name: string) => string,
): string | null {
  if (!relation || relation.resource.kind !== resourceKind) return null;
  if (relation.targetUid !== relation.resource.metadata.uid) return null;
  const nativeId = relation.deployment?.nativeId;
  if (typeof nativeId !== "string") return null;
  const parts = nativeId.split(":");
  const name = parts[0] === prefix && safeSegment(parts[1]) ? (parts[1] as string) : null;
  if (!name) return null;
  const outputs = relation.deployment?.outputs;
  if (resourceKind === "SQLiteDatabase") {
    return outputs?.engine === "sqlite" && outputs.path === databasePath(name) ? name : null;
  }
  if (resourceKind === "AtLeastOnceQueue") {
    return outputs?.queueId === name && outputs.queueName === name ? name : null;
  }
  return outputs?.namespaceId === name ? name : null;
}

/** The namespace or database name inside one of this provider's native ids. */
function selfhostNamespaceName(prefix: string, nativeId: string | undefined): string | null {
  if (typeof nativeId !== "string") return null;
  const parts = nativeId.split(":");
  return parts[0] === prefix && safeSegment(parts[1]) ? (parts[1] as string) : null;
}

function selfhostWorkerScript(relations: readonly ProviderRelation[] | undefined): string | null {
  const nativeId = relations?.find((relation) => relation.pointer === "/worker")?.deployment
    ?.nativeId;
  if (typeof nativeId !== "string") return null;
  const parts = nativeId.split(":");
  return parts[0] === "selfhost-worker" && safeSegment(parts[1]) ? parts[1] : null;
}

function safeRelationData(spec: JsonObject | undefined): JsonObject {
  if (
    safeSegment(spec?.workerName) &&
    safeSegment(spec?.workerSpace) &&
    safeSegment(spec?.workerUid)
  ) {
    return {
      workerName: spec.workerName,
      workerSpace: spec.workerSpace,
      workerUid: spec.workerUid,
    };
  }
  return {};
}

function validateSelfhostReadbackDescriptor(
  provider: string,
  kind: string,
  descriptor: ProviderNativeReadbackDescriptor,
): SelfhostReadbackParsed | null {
  if (typeof descriptor !== "object" || descriptor === null || Array.isArray(descriptor)) {
    return null;
  }
  if (
    descriptor.apiVersion !== PROVIDER_READBACK_API_VERSION ||
    descriptor.provider !== provider ||
    descriptor.kind !== kind ||
    typeof descriptor.nativeId !== "string" ||
    descriptor.nativeId.length < 1 ||
    descriptor.nativeId.length > 4_096 ||
    !isJsonObject(descriptor.data)
  ) {
    return null;
  }
  const parsed = parseSelfhostNativeId(kind, descriptor.nativeId, descriptor.data);
  if (!parsed) return null;
  const matches =
    kind === "WorkerEndpoint"
      ? selfhostEndpointDataMatches(parsed, descriptor.data)
      : kind === "VectorIndex"
        ? selfhostVectorDataMatches(parsed, descriptor.data)
        : selfhostDataMatches(parsed.data, descriptor.data);
  if (!matches) return null;
  // The descriptor creator may include safe worker relation metadata. Reject
  // an incomplete relation tuple rather than allowing an ambiguous parent.
  const relationKeys = ["workerName", "workerSpace", "workerUid"];
  const relationPresent = relationKeys.some((key) => key in descriptor.data);
  if (
    relationPresent &&
    (!relationKeys.every((key) => typeof descriptor.data[key] === "string") ||
      relationKeys.some((key) => !safeSegment(String(descriptor.data[key]))))
  ) {
    return null;
  }
  return parsed;
}

function selfhostVectorDataMatches(parsed: SelfhostReadbackParsed, actual: JsonObject): boolean {
  if (!parsed.indexName || !parsed.tenantId || !parsed.resourceUid) return false;
  const expected = {
    indexName: parsed.indexName,
    tenantId: parsed.tenantId,
    resourceUid: parsed.resourceUid,
  };
  return selfhostDataMatches(expected, actual);
}

function selfhostEndpointDataMatches(parsed: SelfhostReadbackParsed, actual: JsonObject): boolean {
  if (!parsed.script || !parsed.hostname || !normalizedHostname(actual.hostname)) return false;
  const keys = Object.keys(actual).sort();
  return (
    keys.length === 2 &&
    keys[0] === "hostname" &&
    keys[1] === "scriptName" &&
    actual.scriptName === parsed.script &&
    typeof actual.hostname === "string" &&
    actual.hostname === parsed.hostname
  );
}

function selfhostDataMatches(expected: JsonObject, actual: JsonObject): boolean {
  const expectedKeys = Object.keys(expected).sort();
  const actualKeys = Object.keys(actual).sort();
  if (
    expectedKeys.length !== actualKeys.length ||
    !expectedKeys.every((key, i) => key === actualKeys[i])
  ) {
    return false;
  }
  return expectedKeys.every((key) => actual[key] === expected[key]);
}

class SelfhostReadbackMalformed extends Error {}

function isCronExpressionList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.every(
      (cron: unknown) => typeof cron === "string" && optionalSafeString(cron) !== undefined,
    )
  );
}

function isCronOwnerList(value: unknown): value is readonly SelfhostCronOwner[] {
  if (!Array.isArray(value) || value.length > MAX_SELFHOST_CRON_OWNERS) return false;
  const seen = new Set<string>();
  for (const owner of value) {
    if (
      !isJsonObject(owner) ||
      Object.keys(owner).some((key) => key !== "resourceUid" && key !== "cron") ||
      typeof owner.resourceUid !== "string" ||
      !RESOURCE_UID.test(owner.resourceUid) ||
      typeof owner.cron !== "string" ||
      !parseWorkerCron(owner.cron) ||
      seen.has(owner.resourceUid)
    )
      return false;
    seen.add(owner.resourceUid);
  }
  return true;
}

interface ReadonlyScriptState {
  readonly exists: boolean;
  readonly activeVersion?: string;
  readonly deployment?: SelfhostWeightedDeployment;
  readonly endpointHostname?: string;
  readonly domains: readonly string[];
  /** Native queue ids this script drains, in whatever order it was written. */
  readonly consumers: readonly string[];
  readonly crons: readonly string[];
  readonly cronOwners?: readonly SelfhostCronOwner[];
}

async function readSelfhostState(root: string, script: string): Promise<ReadonlyScriptState> {
  const path = join(root, `${script}.json`);
  const temporary = await readFile(`${path}.tmp`).catch(() => null);
  const bytes = await readFile(path).catch((error) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (temporary !== null) throw new SelfhostReadbackMalformed();
  if (bytes === null) return { exists: false, domains: [], consumers: [], crons: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new SelfhostReadbackMalformed();
  }
  if (!isJsonObject(parsed) || !Array.isArray(parsed.domains)) {
    throw new SelfhostReadbackMalformed();
  }
  const activeVersion = parsed.activeVersion;
  const rawDeployment = parsed.deployment;
  const endpointHostname = parsed.endpointHostname;
  const domains = parsed.domains;
  const consumers = parsed.consumers ?? [];
  const crons: unknown = parsed.crons ?? [];
  const cronOwners: unknown = parsed.cronOwners;
  if (
    (activeVersion !== undefined && !safeSegment(activeVersion)) ||
    (activeVersion !== undefined && rawDeployment !== undefined) ||
    (endpointHostname !== undefined && !normalizedHostname(endpointHostname)) ||
    domains.some((value) => !normalizedHostname(value)) ||
    !Array.isArray(consumers) ||
    !isCronExpressionList(crons) ||
    (cronOwners !== undefined &&
      (!isCronOwnerList(cronOwners) ||
        JSON.stringify([...new Set(cronOwners.map((owner) => owner.cron))].sort()) !==
          JSON.stringify([...new Set(crons)].sort()))) ||
    consumers.some((value) => !isJsonObject(value) || !safeSegment(value.queue)) ||
    Object.keys(parsed).some(
      (key) =>
        key !== "activeVersion" &&
        key !== "deployment" &&
        key !== "endpointHostname" &&
        key !== "domains" &&
        key !== "consumers" &&
        key !== "crons" &&
        key !== "cronOwners",
    )
  ) {
    throw new SelfhostReadbackMalformed();
  }
  let deployment: SelfhostWeightedDeployment | undefined;
  if (rawDeployment !== undefined) {
    try {
      deployment = persistedSelfhostWeightedDeployment(rawDeployment);
    } catch {
      throw new SelfhostReadbackMalformed();
    }
  }
  return {
    exists: true,
    ...(typeof activeVersion === "string" ? { activeVersion } : {}),
    ...(deployment === undefined ? {} : { deployment }),
    ...(typeof endpointHostname === "string" ? { endpointHostname } : {}),
    domains: domains.filter((value): value is string => typeof value === "string"),
    // Only the queue each consumer drains: the limits are the pump's business,
    // and a readback answers "is this attachment there", not "what is it".
    consumers: consumers.map((value) => String((value as JsonObject).queue)),
    crons,
    ...(cronOwners === undefined
      ? {}
      : {
          cronOwners,
        }),
  };
}

interface ReadonlyActivation {
  readonly present: boolean;
}

async function readSelfhostActivation(root: string, script: string): Promise<ReadonlyActivation> {
  const path = join(root, "workers", ".takoserver-active.json");
  const bytes = await readFile(path).catch((error) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (bytes === null) return { present: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new SelfhostReadbackMalformed();
  }
  if (!isJsonObject(parsed)) throw new SelfhostReadbackMalformed();
  for (const generation of Object.values(parsed)) {
    if (generation !== null && typeof generation !== "string") {
      throw new SelfhostReadbackMalformed();
    }
  }
  return { present: Object.hasOwn(parsed, script) };
}

interface ReadonlyRuntimeManifest {
  readonly hostnames: readonly string[];
}

async function readSelfhostRuntimeManifest(
  root: string,
  script: string,
): Promise<ReadonlyRuntimeManifest | null> {
  const directory = join(root, "workers", script);
  const path = join(directory, "takoserver-site.json");
  const bytes = await readFile(path).catch((error) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (bytes === null) {
    if (existsSync(directory)) throw new SelfhostReadbackMalformed();
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new SelfhostReadbackMalformed();
  }
  if (isJsonObject(parsed) && parsed.publicationStorageLayout !== undefined) {
    if (
      Object.keys(parsed).sort().join(",") !==
        "generation,generationKey,publicationStorageLayout" ||
      parsed.publicationStorageLayout !== "weighted-deployment-v1" ||
      typeof parsed.generation !== "string" ||
      typeof parsed.generationKey !== "string" ||
      !/^[0-9a-f]{64}$/u.test(parsed.generationKey)
    ) {
      throw new SelfhostReadbackMalformed();
    }
    const generationBytes = await readFile(
      join(root, "workers", ".publications", script, parsed.generationKey, "deployment.json"),
    ).catch(() => null);
    if (
      generationBytes === null ||
      createHash("sha256").update(generationBytes).digest("hex") !== parsed.generationKey
    ) {
      throw new SelfhostReadbackMalformed();
    }
    let deployment: unknown;
    try {
      deployment = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(generationBytes),
      );
    } catch {
      throw new SelfhostReadbackMalformed();
    }
    if (
      !isJsonObject(deployment) ||
      deployment.publicationStorageLayout !== "weighted-deployment-v1" ||
      deployment.generation !== parsed.generation ||
      !Array.isArray(deployment.hostnames) ||
      deployment.hostnames.some((hostname) => !normalizedHostname(hostname))
    ) {
      throw new SelfhostReadbackMalformed();
    }
    return {
      hostnames: deployment.hostnames.filter(
        (hostname): hostname is string => typeof hostname === "string",
      ),
    };
  }
  if (!isJsonObject(parsed) || !Array.isArray(parsed.hostnames)) {
    throw new SelfhostReadbackMalformed();
  }
  if (parsed.hostnames.some((hostname) => !normalizedHostname(hostname))) {
    throw new SelfhostReadbackMalformed();
  }
  return {
    hostnames: parsed.hostnames.filter(
      (hostname): hostname is string => typeof hostname === "string",
    ),
  };
}

async function verifySelfhostWorkerAbsence(
  root: string,
  scriptsRoot: string,
  versionsRoot: string,
  script: string,
  descriptor: ProviderNativeReadbackDescriptor,
  kind: string,
): Promise<ProviderNativeAbsence> {
  const state = await readSelfhostState(scriptsRoot, script);
  const activation = await readSelfhostActivation(root, script);
  const runtimeManifest = await readSelfhostRuntimeManifest(root, script);
  const versions = existsSync(join(versionsRoot, script));
  if (state.exists || activation.present || runtimeManifest !== null || versions) {
    return selfhostAbsence("present", descriptor, kind);
  }
  return selfhostAbsence("absent", descriptor, kind);
}

async function verifySelfhostVersionAbsence(
  versionMaterializer: ReturnType<typeof createSelfhostVersionMaterializer>,
  script: string,
  versionId: string | undefined,
  descriptor: ProviderNativeReadbackDescriptor,
  kind: string,
): Promise<ProviderNativeAbsence> {
  if (!versionId) return selfhostUnknown("malformed", false);
  const inspected = await versionMaterializer.inspect({ script, versionId });
  if (inspected.state === "absent") return selfhostAbsence("absent", descriptor, kind);
  if (inspected.state === "corrupt") return selfhostUnknown("malformed", false);
  return selfhostAbsence("present", descriptor, kind);
}

async function verifySelfhostDeploymentAbsence(
  root: string,
  script: string,
  descriptor: ProviderNativeReadbackDescriptor,
  kind: string,
): Promise<ProviderNativeAbsence> {
  const state = await readSelfhostState(join(root, "selfhost", "scripts"), script);
  const activation = await readSelfhostActivation(root, script);
  const manifest = await readSelfhostRuntimeManifest(root, script);
  return state.activeVersion || state.deployment || activation.present || manifest !== null
    ? selfhostAbsence("present", descriptor, kind)
    : selfhostAbsence("absent", descriptor, kind);
}

async function verifySelfhostRouteAbsence(
  root: string,
  script: string,
  hostname: string | undefined,
  descriptor: ProviderNativeReadbackDescriptor,
  kind: string,
): Promise<ProviderNativeAbsence> {
  if (!hostname) return selfhostUnknown("malformed", false);
  const state = await readSelfhostState(join(root, "selfhost", "scripts"), script);
  const manifest = await readSelfhostRuntimeManifest(root, script);
  const durable =
    kind === "WorkerEndpoint"
      ? state.endpointHostname === hostname
      : state.domains.includes(hostname);
  const serving = manifest?.hostnames.includes(hostname) === true;
  return durable || serving
    ? selfhostAbsence("present", descriptor, kind)
    : selfhostAbsence("absent", descriptor, kind);
}

const SQLITE_SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;

function selfhostSqliteAbsence(
  kind: string,
  path: string,
  descriptor: ProviderNativeReadbackDescriptor,
  provider: string,
): ProviderNativeAbsence {
  const state = sqliteStorageState(path);
  return state === "unknown"
    ? selfhostUnknown("transport", true)
    : selfhostAbsence(state, descriptor, kind, provider);
}

function sqliteStorageState(path: string): "absent" | "present" | "unknown" {
  const parent = dirname(path);
  try {
    const parentStat = lstatSync(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) return "unknown";
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "absent";
    return "unknown";
  }
  for (const candidate of [path, ...SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${path}${suffix}`)]) {
    try {
      const stat = lstatSync(candidate);
      if (!stat.isFile() || stat.isSymbolicLink()) return "present";
      return "present";
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return "unknown";
    }
  }
  return "absent";
}

function selfhostAbsence(
  outcome: "absent" | "present",
  descriptor: ProviderNativeReadbackDescriptor,
  kind: string,
  provider = descriptor.provider,
  data: JsonObject = descriptor.data,
): ProviderNativeAbsence {
  // Descriptor data (script/version/bucket identifiers and parent relation)
  // remains Host-private. Public evidence is intentionally identifier-free.
  void data;
  return { outcome, evidence: { provider, kind, state: outcome } };
}

function selfhostUnknown(
  reason: ProviderNativeAbsenceUnknownReason,
  retryable: boolean,
): ProviderNativeAbsence {
  return { outcome: "unknown", reason, retryable };
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeSegment(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u.test(value);
}

function optionalSafeString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 4_096 ? value : undefined;
}

function optionalVectorReadbackScope(value: unknown): string | undefined {
  return typeof value === "string" &&
    boundedSelfhostVectorString(value, 1, 255) &&
    !value.includes("\u0000")
    ? value
    : undefined;
}

function optionalVectorReadbackResourceUid(value: unknown): string | undefined {
  return typeof value === "string" &&
    RESOURCE_UID.test(value) &&
    boundedSelfhostVectorString(value, 3, 128)
    ? value
    : undefined;
}

function normalizedHostname(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length < 1 || value.length > 255) return undefined;
  const hostname = value.toLowerCase().replace(/\.$/u, "");
  return /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u.test(hostname) ? hostname : undefined;
}

export function isReleasedSelfhostCronForm(form: ProviderOffering["form"]): boolean {
  if (form.kind !== "WorkerCronTrigger" || form.definitionVersion !== "0.1.0") return false;
  return (
    (form.apiVersion === "edge.forms.takoform.com" &&
      form.schemaDigest ===
        "sha256:5faa838c794b3326d0377d641db6247d4320b6ce39b1b0bb660d4deec18fe5ed") ||
    (form.apiVersion === "edge.forms.takoform.com/v1beta1" &&
      form.schemaDigest ===
        "sha256:ef4fdfc91638154766db821c97ef3d097619c610a5c3784888541ce307c82b8a")
  );
}

function cronExpressions(owners: readonly SelfhostCronOwner[]): readonly string[] {
  return [...new Set(owners.map((owner) => owner.cron))].sort();
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

/**
 * The closed sensitive declaration, sorted, or null when it is not one.
 *
 * The grammar is the superset of the Form's own and the runtime-input
 * authority's, so a name either arrives from both or from neither.
 */
function sensitiveBindingNames(value: unknown): readonly string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const names = value.filter((entry): entry is string => typeof entry === "string");
  if (
    names.length !== value.length ||
    names.length > MAX_PROVIDER_RUNTIME_INPUT_BINDINGS ||
    new Set(names).size !== names.length ||
    names.some((name) => !/^[A-Z_][A-Z0-9_]{0,127}$/u.test(name)) ||
    // The one declaration whose grammar admits this Host's own prefix. `vars`
    // names must start with a letter and data-binding names are checked
    // explicitly, so without this the reserved namespace is not reserved: a
    // tenant could name a sensitive var after the data service binding and
    // shadow it.
    names.some((name) => name.startsWith(SELFHOST_WORKER_INTERNAL_BINDING_PREFIX))
  ) {
    return null;
  }
  return [...names].sort();
}

function exactRuntimeInputBindings(
  bindings: Readonly<Record<string, string>>,
  expectedNames: readonly string[],
): boolean {
  return (
    sameStrings(Object.keys(bindings), expectedNames) &&
    expectedNames.every((name) => typeof bindings[name] === "string" && bindings[name].length > 0)
  );
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

async function abortRuntimeLease(lease: ProviderRuntimeInputLease): Promise<ProviderTicket | null> {
  try {
    await lease.abort();
    return null;
  } catch (error) {
    return runtimeInputFailure(error, "abort");
  }
}

/**
 * A closed provider outcome for a lease that did not go the way it had to.
 *
 * Nothing about the failure escapes beyond its phase: the message never names
 * a binding, and never carries a Host diagnostic that might quote one.
 */
function runtimeInputFailure(
  error: unknown,
  phase: "acquire" | "abort" | "dispatch" | "recover" | "settle",
): ProviderTicket {
  const code =
    typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (phase !== "acquire" || code === "unavailable") {
    return failed(
      "unavailable",
      "the sensitive Worker runtime input outcome is indeterminate",
      true,
    );
  }
  // The handoff exists but it was made for a different mutation. This is a
  // definitive refusal of this apply, never a retry: the values belong to the
  // request the preparation named and to no other.
  if (code === "apply_commitment_mismatch") {
    return failed(
      "denied",
      "the sensitive Worker runtime input handoff does not authorize this apply",
    );
  }
  return code === "conflict"
    ? failed("conflict", "the sensitive Worker runtime input lease conflicts")
    : failed("denied", "required sensitive Worker runtime inputs are unavailable");
}

/**
 * The authoritative receipt for one settled handoff.
 *
 * Every field is something this machine read back after the write, and none of
 * them is a value: names, the materialization digest, and the salted commitment
 * to the binding record.
 */
async function versionRuntimeInputReceiptDigest(input: {
  readonly script: string;
  readonly versionId: string;
  readonly materializationDigest: string;
  readonly bindingsDigest: string | null;
  readonly bindingNames: readonly string[];
  readonly generation?: string;
}): Promise<`sha256:${string}`> {
  const canonical = JSON.stringify({
    format: input.generation
      ? "takoserver.selfhost-worker-version-runtime-input-receipt@v2"
      : "takoserver.selfhost-worker-version-runtime-input-receipt@v1",
    script: input.script,
    versionId: input.versionId,
    materializationDigest: input.materializationDigest,
    bindingsDigest: input.bindingsDigest,
    bindingNames: [...input.bindingNames].sort(),
    ...(input.generation ? { generation: input.generation } : {}),
  });
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)),
  );
  return `sha256:${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Whether the immutable runtime projection matches the desired declaration.
 *
 * Sensitive variables compare names only; their values are not in desired state.
 * Public variables, handlers, and resolved data bindings compare their actual
 * declarations too, so readback cannot settle a different serving projection.
 */
function sameVersionDeclaration(
  recorded: StoredSelfhostVersionBindings | null,
  workerResourceUid: string,
  workerVersionResourceUid: string | undefined,
  handlers: readonly SelfhostWorkerHandlerName[],
  vars: readonly SelfhostVersionBinding[],
  sensitiveNames: readonly string[],
  dataBindings: readonly SelfhostVersionDataBinding[],
  serviceBindings: readonly SelfhostVersionServiceBinding[],
  actorBindings: readonly SelfhostVersionActorBinding[],
  workflowBindings: readonly SelfhostVersionWorkflowBinding[],
  spec: JsonObject,
): boolean {
  if (
    !recorded?.handlers ||
    !sameStrings(recorded.handlers, handlers) ||
    !sameVersionAuthority(recorded, workerResourceUid, serviceBindings) ||
    !sameActorBindingAuthority(recorded, workerVersionResourceUid, actorBindings) ||
    !sameWorkflowBindingAuthority(recorded, workerVersionResourceUid, workflowBindings) ||
    !sameSelfhostStandardServiceDeclaration(spec, recorded.externalServices)
  ) {
    return false;
  }
  const canonicalVars = (entries: readonly SelfhostVersionBinding[]): string =>
    JSON.stringify(
      [...entries]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((binding) => [binding.name, binding.kind, binding.value]),
    );
  const expectedSensitive = [...sensitiveNames].sort();
  const observedSensitive = recorded.sensitiveVars.map((binding) => binding.name).sort();
  // A data binding's target is compared too, not merely its name: an `env.DB`
  // pointed at a different database is the same environment by name and a
  // different one by every meaning that matters.
  const canonicalData = (bindings: readonly SelfhostVersionDataBinding[]): string =>
    JSON.stringify(
      [...bindings]
        .sort((left, right) => (left.name < right.name ? -1 : 1))
        .map((binding) =>
          binding.kind === "edge.vector"
            ? [binding.kind, binding.name, binding.scope.tenantId, binding.scope.resourceUid]
            : [
                binding.kind,
                binding.name,
                binding.target,
                binding.queue?.messageRetentionSeconds ?? null,
                binding.queue?.deliveryDelaySeconds ?? null,
              ],
        ),
    );
  return (
    canonicalVars(vars) === canonicalVars(recorded.vars) &&
    JSON.stringify(expectedSensitive) === JSON.stringify(observedSensitive) &&
    canonicalData(dataBindings) === canonicalData(recorded?.dataPlane?.bindings ?? [])
  );
}

function sameWorkflowBindingAuthority(
  recorded: StoredSelfhostVersionBindings | null,
  workerVersionResourceUid: string | undefined,
  workflowBindings: readonly SelfhostVersionWorkflowBinding[],
): boolean {
  if (!recorded) return false;
  if (workflowBindings.length === 0)
    return (
      recorded.workflowBindings === undefined &&
      (recorded.actorBindings !== undefined || recorded.workerVersionResourceUid === undefined)
    );
  return (
    recorded.workerVersionResourceUid === workerVersionResourceUid &&
    canonicalJson(recorded.workflowBindings ?? []) ===
      canonicalJson(normalizeWorkflowBindings(workflowBindings) ?? [])
  );
}

function sameActorBindingAuthority(
  recorded: StoredSelfhostVersionBindings | null,
  workerVersionResourceUid: string | undefined,
  actorBindings: readonly SelfhostVersionActorBinding[],
): boolean {
  if (!recorded) return false;
  if (actorBindings.length === 0) return recorded.actorBindings === undefined;
  if (recorded.workerVersionResourceUid !== workerVersionResourceUid) return false;
  const canonical = (bindings: readonly SelfhostVersionActorBinding[]) =>
    JSON.stringify([...bindings].sort((a, b) => a.name.localeCompare(b.name)));
  return canonical(recorded.actorBindings ?? []) === canonical(actorBindings);
}

/**
 * Whether the retained Version belongs to this exact Worker and names the
 * exact logical worker.service targets. Legacy records remain valid only for a
 * declaration with no services; once an authority edge exists, a missing
 * owner UID is not inferred from a script name.
 */
function sameVersionAuthority(
  recorded: StoredSelfhostVersionBindings | null,
  workerResourceUid: string,
  serviceBindings: readonly SelfhostVersionServiceBinding[],
): boolean {
  if (!recorded) return false;
  const canonicalServices = (bindings: readonly SelfhostVersionServiceBinding[]): string =>
    JSON.stringify(
      [...bindings]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((binding) => [binding.name, binding.target, binding.targetResourceUid]),
    );
  return (
    (recorded.workerResourceUid === undefined
      ? serviceBindings.length === 0
      : recorded.workerResourceUid === workerResourceUid) &&
    canonicalServices(serviceBindings) === canonicalServices(recorded.serviceBindings ?? [])
  );
}

function materializationMessage(error: SelfhostVersionMaterializationError): string {
  switch (error.code) {
    case "invalid_spec":
      return "the Worker Version artifacts are invalid";
    case "conflict":
      return "the committed Worker Version materialization conflicts with this apply";
    case "unavailable":
      return "the Worker Version materialization is unavailable";
  }
}

function sqlitePathOf(nativeId: string, databasePath: (name: string) => string): string | null {
  const parts = nativeId.split(":");
  if (parts[0] !== "selfhost-sqlite" || !parts[1] || !/^[A-Za-z0-9_-]+$/u.test(parts[1])) {
    return null;
  }
  return databasePath(parts[1]);
}

/** Makes the migration-owned database private before any tenant SQL can run. */
async function prepareSqliteMigrationPath(path: string): Promise<void> {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const parentHandle = await open(
    parent,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
  );
  try {
    await parentHandle.chmod(0o700).catch(() => undefined);
    const parentStat = await parentHandle.stat();
    if (!parentStat.isDirectory() || (parentStat.mode & 0o777) !== 0o700) {
      throw new Error("refusing to migrate under a non-private database directory");
    }

    const databaseHandle = await open(
      path,
      fsConstants.O_CREAT | fsConstants.O_RDWR | fsConstants.O_NOFOLLOW,
      0o600,
    );
    try {
      await databaseHandle.chmod(0o600).catch(() => undefined);
      const databaseStat = await databaseHandle.stat();
      if (!databaseStat.isFile() || (databaseStat.mode & 0o777) !== 0o600) {
        throw new Error("refusing to migrate a non-private database file");
      }
    } finally {
      await databaseHandle.close();
    }
  } finally {
    await parentHandle.close();
  }
}

function migrationPath(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 255;
}

function sha256(value: unknown): value is `sha256:${string}` {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/u.test(value);
}

function validMigrationProjection(
  desired: readonly ProviderSqliteMigration[],
  expectedPrefix: readonly ProviderSqliteMigrationIdentity[],
  migrations: readonly ProviderSqliteMigration[],
): boolean {
  if (
    desired.length < 1 ||
    desired.length > TAKOFORM_MAXIMUM_FILE_BUNDLE_FILES ||
    expectedPrefix.length > desired.length ||
    migrations.length !== desired.length - expectedPrefix.length
  ) {
    return false;
  }
  const paths = new Set<string>();
  for (const [index, migration] of desired.entries()) {
    if (
      !migrationPath(migration.path) ||
      !sha256(migration.digest) ||
      !(migration.sql instanceof Uint8Array) ||
      paths.has(migration.path) ||
      `sha256:${createHash("sha256").update(migration.sql).digest("hex")}` !== migration.digest
    ) {
      return false;
    }
    paths.add(migration.path);
    if (index < expectedPrefix.length) {
      const applied = expectedPrefix[index];
      if (applied?.path !== migration.path || applied.digest !== migration.digest) return false;
      continue;
    }
    const suffix = migrations[index - expectedPrefix.length];
    if (
      suffix?.path !== migration.path ||
      suffix?.digest !== migration.digest ||
      !(suffix?.sql instanceof Uint8Array) ||
      `sha256:${createHash("sha256").update(suffix.sql).digest("hex")}` !== migration.digest
    ) {
      return false;
    }
  }
  return true;
}
