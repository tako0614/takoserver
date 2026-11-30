import type { JsonObject } from "../ports.ts";
import type {
  ApplyInput,
  ProviderApplyCompensationInput,
  ProviderApplyCompensationResult,
  ProviderApplyNoEffectConclusionInput,
  ProviderApplyNoEffectConclusionResult,
  ProviderArtifactConsumption,
  ProviderArtifactConsumptionInput,
  ProviderExecutionAuthority,
  ProviderFailure,
  ProviderNativeAbsence,
  ProviderNativeReadbackDescriptor,
  ProviderNativeReadbackInput,
  ProviderOffering,
  ProviderReadAuthorityTarget,
  ProviderRelation,
  ProviderSqliteMigration,
  ProviderSqliteMigrationIdentity,
  ProviderTicket,
  ProviderValue,
  ResourceIdentity,
} from "../provider-port.ts";
import type { ProviderRuntimeInputLeasePort } from "../provider-runtime-input-port.ts";

export interface CloudflareOrdinaryWorkerBackendOptions {
  readonly kind: "ordinary-workers";
  /** Test/development harness only. Managed customer Workers must use Workers for Platforms. */
  readonly allowDevelopmentWorkerWrites?: boolean;
  /** Exact account suffix, for example `team.workers.dev`. */
  readonly workerEndpointSuffix?: string;
}

/** Provider/operator-only status for one exact ObjectBucket incarnation. */
export interface CloudflareManagedObjectBucketReceiptStatus {
  readonly lifecycle: "active" | "destroying";
  readonly receiptCount: number;
  readonly operatorReconciliationRequired: number;
  /** True for a permanent ambiguous receipt or any uncommitted destruction fence. */
  readonly repairRequired: boolean;
  readonly nextActionAt: number | null;
}

export interface CloudflareManagedScheduleReconciliationStatus {
  readonly state:
    | "idle"
    | "leased"
    | "operator_reconciliation_required"
    | "portable_clock_cutover_required"
    | "absent";
  readonly desiredGeneration: number | null;
  readonly appliedGeneration: number | null;
  readonly appliedDigest: `sha256:${string}` | null;
  readonly desiredSchedules: readonly string[];
  readonly actualSchedules: readonly string[];
  readonly actualDigest: `sha256:${string}`;
  /** Null when a bounded read cannot prove the complete, valid inventory. */
  readonly membershipCount: number | null;
  readonly membershipCapacity: number;
  readonly nativeProjectionSchedules: readonly string[];
  readonly routeAuthorityDigest: `sha256:${string}` | null;
  readonly nativeProjectionDigest: `sha256:${string}` | null;
  readonly clockClosure: "legacy-v1" | "portable-v2" | "unresolved";
  readonly leaseToken: string | null;
  readonly leaseUntil: number | null;
  readonly ambiguousGeneration: number | null;
  readonly ambiguityReason: "lease_expired" | "mutation_indeterminate" | null;
}

/** Provider/operator library contract only; not part of the portable Host API. */
export type CloudflareManagedScheduleOperatorProof =
  | {
      readonly operatorAcknowledgement: string;
      readonly leaseToken: string;
      readonly ambiguousGeneration: number;
      readonly desiredGeneration: number;
      readonly actualDigest: `sha256:${string}`;
      readonly action: "accept-provider-state" | "replace-with-desired";
    }
  | {
      readonly action: "cutover-portable-clock";
      readonly operatorAcknowledgement: string;
      readonly desiredGeneration: number;
      readonly legacyAppliedDigest: `sha256:${string}`;
      readonly actualDigest: `sha256:${string}`;
    };

export type CloudflareWorkerBackendOptions =
  | CloudflareOrdinaryWorkerBackendOptions
  | CloudflareWorkersForPlatformsBackendFactoryOptions;

export interface ArtifactBytes {
  manifest(tenantRef: string, digest: string): Promise<TakoformBundleManifest | null>;
  blob(digest: string): Promise<Uint8Array | null>;
}

export interface TakoformBundleManifest {
  readonly kind: string;
  readonly mainModule?: string;
  readonly modules?: readonly {
    readonly name: string;
    readonly mediaType: string;
    readonly size?: number;
    readonly digest: string;
  }[];
  readonly files?: readonly {
    readonly path: string;
    readonly mediaType: string;
    readonly size: number;
    readonly digest: string;
  }[];
}

export interface CloudflareWorkerDeleteInput {
  readonly operationId: string;
  readonly operationMode?: "initial" | "recovery";
  readonly providerHandle?: string;
  readonly executionAuthority?: ProviderExecutionAuthority;
  readonly offering: ProviderOffering;
  readonly nativeId: string;
  readonly identity: ResourceIdentity;
  readonly spec?: JsonObject;
  readonly relations?: readonly ProviderRelation[];
}

/** Closed internal result for destructive managed Queue helper retirement. */
export type CloudflareManagedQueueDestroyPreparation =
  | {
      readonly state: "ready";
      /** A durable marker or helper mutation now belongs to this exact delete. */
      readonly effectsStarted: boolean;
    }
  | {
      readonly state: "pending" | "refused";
      readonly effectsStarted: boolean;
      readonly failure: ProviderFailure;
    };

/** Closed result for one exact EdgeKVNamespace helper-retirement handoff. */
export type CloudflareManagedKvNamespaceDestroyPreparation =
  | {
      readonly state: "retired";
      /** A durable marker or helper mutation now belongs to this exact delete. */
      readonly effectsStarted: boolean;
    }
  | {
      readonly state: "pending" | "unknown";
      readonly effectsStarted: boolean;
      readonly failure: ProviderFailure;
    };

/** Read-only proof that the exact KV incarnation's helper claims are retired. */
export type CloudflareManagedKvNamespaceDestroyReadback =
  | { readonly state: "retired" }
  | { readonly state: "pending" | "unknown"; readonly retryable: boolean };

/** Internal managed KV helper retirement; never a public provider/API contract. */
export interface CloudflareManagedKvNamespaceDestroyAuthority {
  prepareDestroy(
    input: CloudflareWorkerDeleteInput,
  ): Promise<CloudflareManagedKvNamespaceDestroyPreparation>;
  readRetirement(input: {
    readonly offering: ProviderOffering;
    readonly descriptor: ProviderNativeReadbackDescriptor;
    readonly target?: ProviderReadAuthorityTarget;
  }): Promise<CloudflareManagedKvNamespaceDestroyReadback>;
}

/** Adoption identity shared by the Cloudflare provider and its Worker backend. */
export interface CloudflareWorkerAdoptInput {
  readonly operationId: string;
  readonly operationMode?: "initial" | "recovery";
  readonly providerHandle?: string;
  readonly offering: ProviderOffering;
  readonly nativeId: string;
  readonly identity: ResourceIdentity;
  readonly spec: JsonObject;
  readonly relations?: readonly ProviderRelation[];
}

/** One complete Worker placement lifecycle behind the Cloudflare adapter. */
export interface CloudflareWorkerBackend {
  readonly kind: "ordinary-workers" | "workers-for-platforms";
  deriveOrigin(input: {
    readonly tenantRef: string;
    readonly requestedSubdomain: string;
  }): Promise<{ readonly canonicalPublicOrigin: string } | null>;
  /** True for every Worker-shaped offering this backend must own or reject. */
  owns(offering: ProviderOffering): boolean;
  apply(input: ApplyInput): Promise<ProviderTicket>;
  recoverApply(input: ApplyInput): Promise<ProviderTicket>;
  convergeApply(input: ApplyInput): Promise<ProviderTicket>;
  /** Optional closed create-abort authority owned by the managed backend. */
  concludeApplyNoEffect?(
    input: ProviderApplyNoEffectConclusionInput,
  ): Promise<ProviderApplyNoEffectConclusionResult>;
  /** Optional closed compensation authority owned by the managed backend. */
  compensateApply?(input: ProviderApplyCompensationInput): Promise<ProviderApplyCompensationResult>;
  observe(input: {
    readonly offering: ProviderOffering;
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
    readonly spec: JsonObject;
    readonly relations?: readonly ProviderRelation[];
  }): Promise<ProviderTicket>;
  /** Optional backend-owned adoption; omission refuses without ordinary fallback. */
  adopt?(input: CloudflareWorkerAdoptInput): Promise<ProviderTicket>;
  /** Optional read-only adoption recovery; omission refuses without ordinary fallback. */
  recoverAdopt?(input: CloudflareWorkerAdoptInput): Promise<ProviderTicket>;
  delete(input: CloudflareWorkerDeleteInput): Promise<ProviderTicket>;
  recoverDelete(input: CloudflareWorkerDeleteInput): Promise<ProviderTicket>;
  convergeDelete?(input: CloudflareWorkerDeleteInput): Promise<ProviderTicket>;
  /**
   * Internal-only preparation for a generic AtLeastOnceQueue destroy. The
   * managed backend does not own the offering in this mode, but it does own
   * the exact helper closure that must be retired first.
   */
  prepareManagedQueueDestroy?(
    input: CloudflareWorkerDeleteInput,
  ): Promise<CloudflareManagedQueueDestroyPreparation>;
  /** Optional internal handoff before deleting a managed EdgeKVNamespace. */
  readonly managedKvNamespaceDestroy?: CloudflareManagedKvNamespaceDestroyAuthority;
  createNativeReadbackDescriptor(
    input: ProviderNativeReadbackInput,
  ): ProviderNativeReadbackDescriptor;
  verifyNativeAbsence(input: {
    readonly offering: ProviderOffering;
    readonly descriptor: ProviderNativeReadbackDescriptor;
    /** Route-less read authority; adapters must not reconstruct it from descriptor data. */
    readonly target?: ProviderReadAuthorityTarget;
  }): Promise<ProviderNativeAbsence>;
  verifyArtifactConsumption(
    input: ProviderArtifactConsumptionInput,
  ): Promise<ProviderArtifactConsumption>;
  readSqliteMigrationLedger?(input: {
    readonly nativeId: string;
  }): Promise<ProviderValue<readonly ProviderSqliteMigrationIdentity[]>>;
  applySqliteMigrationSuffix?(input: {
    readonly nativeId: string;
    readonly expectedPrefix: readonly ProviderSqliteMigrationIdentity[];
    readonly migrations: readonly ProviderSqliteMigration[];
  }): Promise<ProviderValue<undefined>>;
  managedScheduleReconciliationStatus?(): Promise<
    ProviderValue<CloudflareManagedScheduleReconciliationStatus>
  >;
  reconcileManagedSchedules?(
    proof: CloudflareManagedScheduleOperatorProof,
  ): Promise<ProviderValue<CloudflareManagedScheduleReconciliationStatus>>;
  managedObjectBucketReceiptStatus?(input: {
    readonly identity: ResourceIdentity;
    readonly bucketName: string;
  }): Promise<ProviderValue<CloudflareManagedObjectBucketReceiptStatus>>;
  /** Read-only vacancy proof required before a managed ObjectBucket destroy. */
  managedObjectBucketVacancy?(input: {
    readonly identity: ResourceIdentity;
    readonly bucketName: string;
  }): Promise<ProviderValue<{ readonly empty: boolean }>>;
  prepareManagedObjectBucketDestroy?(input: {
    readonly identity: ResourceIdentity;
    readonly bucketName: string;
    /** Opaque-handle binding on recovery; omitted only on the initial call. */
    readonly authorityProof?: string;
  }): Promise<
    ProviderValue<{
      readonly state: "draining" | "prepared";
      readonly authorityProof: string;
    }>
  >;
  commitManagedObjectBucketDestroy?(input: {
    readonly identity: ResourceIdentity;
    readonly bucketName: string;
    readonly authorityProof: string;
  }): Promise<ProviderValue<{ readonly destroyed: true }>>;
}

/**
 * A DNS zone this deployment may attach customer Workers to.
 *
 * `suffix` is what a hostname must end with to belong to the zone. A platform
 * zone (`apps.takoserver.com`) is how a tenant gets a free address; a customer
 * zone is one the operator has added after the customer proved they control
 * it. A hostname matching no configured zone is refused — that refusal is the
 * ownership boundary, and it is why a tenant cannot claim somebody else's
 * domain by declaring it.
 */
export interface CloudflareZone {
  readonly suffix: string;
  readonly zoneId: string;
  /** Restricts the zone to one tenant. Absent means any tenant may use it. */
  readonly tenantRef?: string;
  /**
   * Labels the platform keeps for itself. A shared zone hands out first-level
   * names to whoever asks first, so the names the operator needs — and the ones
   * a visitor would read as official — must not be claimable.
   */
  readonly reservedLabels?: readonly string[];
  /**
   * Requires the hostname to sit exactly one label below the suffix. Universal
   * TLS certificates cover one level only, so a deeper name resolves and then
   * fails to negotiate — an address that looks issued and does not work.
   */
  readonly singleLabel?: boolean;
  /**
   * Whether the zone's own name may be served.
   *
   * A customer who brought their own domain needs their apex — `example.com`
   * with nothing in front of it is the address they actually want. A shared
   * platform zone must never offer its apex, because that name *is* the
   * platform, so this defaults to refusing it and is turned on per zone.
   */
  readonly apex?: boolean;
}

/**
 * Provider-owned values made available to a managed backend factory.
 *
 * Private Workers-for-Platforms authority (namespace, gateway, SQL, and
 * installation identity) stays in the composing caller's closure; this seam
 * carries only the normalized values the provider itself owns.
 */
export interface CloudflareWorkerBackendFactoryContext {
  readonly providerId: string;
  readonly accountId: string;
  readonly apiOrigin: string;
  readonly authorize: () => Promise<string> | string;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly artifacts: ArtifactBytes;
  readonly offerings: readonly ProviderOffering[];
  readonly runtimeInputs?: ProviderRuntimeInputLeasePort;
  readonly workerCompatibilityDate: string;
  readonly zoneFor: (hostname: string, tenantRef: string) => CloudflareZone | undefined;
}

/** In-process managed backend composition; never a wire or public Form DTO. */
export interface CloudflareWorkersForPlatformsBackendFactoryOptions {
  readonly kind: "workers-for-platforms";
  readonly create: (
    context: Readonly<CloudflareWorkerBackendFactoryContext>,
  ) => CloudflareWorkerBackend;
}
