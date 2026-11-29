/**
 * Source extension seam for an operator-owned v2 backend.
 *
 * Resource and Operation authority remains with the public v2 SQL engine.
 * This entrypoint exposes contracts and read-only accepted graph readers;
 * it does not register Forms or publish traffic.
 */
export type { JsonObject, Sql } from "../ports.ts";
export {
  createV2ActorBindingAuthority,
  type V2ActorBindingClaim,
  type V2ActorBindingGraphPort,
  type V2ActorBindingPhysicalPort,
  type V2ActorBindingResolution,
  type V2ActorBindingTarget,
  type V2ActorBindingVersionIdentitySource,
} from "./actor-binding-authority.ts";
export {
  createV2ActorNamespaceForm,
  createV2ActorNamespaceFormFrontFace,
  V2_ACTOR_NAMESPACE_BACKEND_ID,
  type V2ActorAcceptedOperationRuntimeObserver,
  type V2ActorNamespaceNativeSnapshot,
  type V2ActorNamespacePhysicalPort,
  type V2ActorNamespaceProviderPort,
  type V2ActorNamespaceRuntimeObservation,
  type V2ActorNamespaceRuntimeTarget,
  type V2ActorNamespaceScope,
  type V2ActorNamespaceWarmCandidate,
} from "./actor-namespace-backend.ts";
export {
  createV2ActorNamespaceSqlGraphReader,
  type V2ActorAcceptedSqlGraph,
  type V2ActorAcceptedSqlScope,
  type V2ActorNamespaceSqlGraphReader,
} from "./actor-namespace-sql-graph.ts";
export { parseTakoformV2PublicConfig } from "./config.ts";
export {
  createV2RetiredConfiguredUpdateDiscard,
  readV2ConfiguredPrivateInputs,
  type V2ConfiguredPrivateInputIdentity,
  type V2ConfiguredPrivateInputs,
  type V2RetiredConfiguredUpdateInput,
} from "./configured-private-inputs.ts";
export { createV2ContainerHostAcceptance } from "./container-owner-schema.ts";
export {
  createV2ContainerConsumerParentIoQualifier,
  createV2ContainerParentIoQualifier,
  decodeV2ContainerConsumerParentIoBinding,
  decodeV2ContainerParentIoBinding,
  isContainerConsumerParentIoTarget,
  readV2ContainerConsumerParentIoOriginal,
  readV2ContainerParentIoOriginal,
  type V2ContainerConsumerParentIoBinding,
  type V2ContainerConsumerParentIoBindingScope,
  type V2ContainerConsumerParentIoClaim,
  type V2ContainerConsumerParentIoOriginal,
  type V2ContainerConsumerParentIoReadback,
  type V2ContainerConsumerParentIoTarget,
  type V2ContainerParentIoBinding,
  type V2ContainerParentIoBindingScope,
  type V2ContainerParentIoClaim,
  type V2ContainerParentIoOriginal,
  type V2ContainerParentIoParent,
  type V2ContainerParentIoReadback,
  type V2ContainerParentIoTarget,
  v2ContainerConsumerParentIoOriginalDigest,
  v2ContainerParentIoOriginalDigest,
} from "./container-parent-completion.ts";
export {
  createV2ContainerConsumerParentIoInventory,
  createV2ContainerParentIoInventory,
  type V2ContainerConsumerParentIoInventoryReadback,
  type V2ContainerConsumerParentIoInventoryStorage,
  type V2ContainerParentIoInventoryReadback,
  type V2ContainerParentIoInventoryStorage,
} from "./container-parent-io-inventory.ts";
export {
  createV2EdgeKvNativeCustody,
  type V2EdgeKvConfirmedIdentity,
  type V2EdgeKvCreateInspection,
  type V2EdgeKvCreateIntent,
  type V2EdgeKvDeleteGrant,
  type V2EdgeKvDeleteInspection,
  type V2EdgeKvSettledTarget,
  type V2EdgeKvSettledTargetInput,
} from "./edge-kv-native-custody.ts";
export type { V2FormFrontFace } from "./form-frontface.ts";
export { ACTOR_NAMESPACE_FORM_URL } from "./forms/actor-namespace.ts";
export {
  createV2HeldArtifactSource,
  type V2HeldArtifactSourceOptions,
} from "./forms/artifact-source.ts";
export { AT_LEAST_ONCE_QUEUE_FORM_URL } from "./forms/at-least-once-queue.ts";
export {
  createAtLeastOnceQueueForm,
  V2_QUEUE_BACKEND_ID,
} from "./forms/at-least-once-queue-backend.ts";
export {
  fixedReferencesForContainerConsumerWorkerDeployment,
  fixedReferencesForContainerConsumerWorkerVersion,
  fixedReferencesForForwardFamilyWorkerVersion,
  prepareContainerConsumerWorkerDeploymentReferences,
  prepareContainerConsumerWorkerVersionReferences,
  referencesForContainerConsumerWorkerDeployment,
  referencesForContainerConsumerWorkerVersion,
  referencesForForwardFamilyWorkerVersion,
} from "./forms/container-consumer-references.ts";
export {
  CONTAINER_0_1_FORM_URL,
  CONTAINER_0_2_FORM_URL,
  CONTAINER_CONSUMER_TARGET_FORM_URLS,
  CONTAINER_CONSUMER_WORKER_DEPLOYMENT_FORM_URL,
  CONTAINER_CONSUMER_WORKER_VERSION_FORM_URL,
  type ContainerConsumerTargetFormUrl,
  FORWARD_FAMILY_WORKER_DEPLOYMENT_FORM_URLS,
  FORWARD_FAMILY_WORKER_VERSION_FORM_URLS,
  type ForwardFamilyWorkerDeploymentFormUrl,
  type ForwardFamilyWorkerVersionFormUrl,
  isContainerConsumerTargetFormUrl,
  isForwardFamilyWorkerDeploymentForm,
  isForwardFamilyWorkerVersionForm,
  parseContainerConsumerWorkerDeploymentSpec,
  parseContainerConsumerWorkerVersionSpec,
  selectableWorkerVersionForms,
  validateContainerConsumerWorkerDeploymentUpdate,
  validateContainerConsumerWorkerVersionUpdate,
  WORKER_DEPLOYMENT_SLOT_FORM_URLS,
} from "./forms/container-consumer-specs.ts";
export { DURABLE_WORKFLOW_FORM_URL } from "./forms/durable-workflow.ts";
export {
  EDGE_KV_NAMESPACE_FORM_URL,
  EDGE_KV_NAMESPACE_LIMITS,
  EdgeKVNamespaceValidationError,
  parseEdgeKVNamespaceSpec,
  validateEdgeKVNamespaceUpdate,
} from "./forms/edge-kv-namespace.ts";
export {
  createEdgeKVNamespaceForm,
  EDGE_KV_NAMESPACE_BACKEND_ID,
  type EdgeKVNamespaceFormOptions,
  type EdgeKVNamespaceIdentity,
  type EdgeKVNamespaceStore,
} from "./forms/edge-kv-namespace-backend.ts";
export {
  OBJECT_BUCKET_FORM_URL,
  OBJECT_BUCKET_LIMITS,
  ObjectBucketValidationError,
  parseObjectBucketSpec,
  validateObjectBucketUpdate,
} from "./forms/object-bucket.ts";
export {
  createObjectBucketForm,
  createObjectBucketStreamForm,
  OBJECT_BUCKET_BACKEND_ID,
  type ObjectBucketIdentity,
  type ObjectBucketStore,
} from "./forms/object-bucket-backend.ts";
export {
  OBJECT_BUCKET_EOF_COUNTED_FORM_URL,
  OBJECT_BUCKET_KNOWN_LENGTH_FORM_URL,
  type ObjectBucketBindingForm,
  type ObjectBucketBindingFormUrl,
  type ObjectBucketBindingProfile,
  selectObjectBucketBindingProfile,
  snapshotObjectBucketBindingForms,
} from "./forms/object-bucket-binding-profile.ts";
export {
  createObjectBucketWorkerBindingAuthority,
  type ObjectBucketWorkerBindingClaim,
  type ObjectBucketWorkerBindingResolution,
} from "./forms/object-bucket-worker-binding-authority.ts";
export {
  createV2HeldOrPublicArtifactSource,
  createV2PublicHttpsArtifactSource,
  type V2PublicHttpsArtifactSourceOptions,
  type V2PublicOnlyArtifactFetch,
} from "./forms/public-https-artifact-source.ts";
export { QUEUE_CONSUMER_FORM_URL } from "./forms/queue-consumer.ts";
export {
  createQueueConsumerForm,
  V2_QUEUE_CONSUMER_BACKEND_ID,
} from "./forms/queue-consumer-backend.ts";
export {
  createQueueWorkerBindingAuthority,
  type QueueWorkerBindingClaim,
  type QueueWorkerBindingResolution,
} from "./forms/queue-worker-binding-authority.ts";
export {
  parseSQLiteDatabaseSpec,
  SQLITE_DATABASE_FORM_URL,
  validateSQLiteDatabaseUpdate,
} from "./forms/sqlite-database.ts";
export { createSQLiteDatabaseForm } from "./forms/sqlite-database-backend.ts";
export {
  parseSQLiteMigrationApplicationSpec,
  SQLITE_MIGRATION_APPLICATION_FORM_URL,
  SQLITE_MIGRATION_APPLICATION_FORM_URL_0_2_0,
  SQLITE_MIGRATION_APPLICATION_FORM_URL_0_3_0,
  SQLITE_MIGRATION_APPLICATION_FORM_URL_0_4_0,
  type SQLiteMigrationApplicationFormUrl,
  type SQLiteMigrationApplicationSpec,
} from "./forms/sqlite-migration-application.ts";
export {
  createSQLiteMigrationApplicationForm,
  runSQLiteMigrationApplication,
  SQLITE_MIGRATION_APPLICATION_BACKEND_ID,
} from "./forms/sqlite-migration-application-backend.ts";
export type {
  SQLiteMigrationApplicationBatchInput,
  SQLiteMigrationApplicationBatchPort,
  SQLiteMigrationApplicationInput,
  SQLiteMigrationApplicationPort,
  SQLiteMigrationApplicationResult,
  SQLiteMigrationEntry,
  SQLiteMigrationFileResult,
  SQLiteMigrationLedgerResult,
  SQLiteMigrationRecord,
  SQLiteMigrationSession,
} from "./forms/sqlite-migration-application-port.ts";
export {
  parseSQLiteMigrationManifest,
  parseSQLiteMigrationSetSpec,
  SQLITE_MIGRATION_SET_FORM_URL,
  SQLITE_MIGRATION_SET_FORM_URL_0_2_0,
  SQLITE_MIGRATION_SET_FORM_URL_0_3_0,
  SQLITE_MIGRATION_SET_FORM_URL_0_4_0,
  SQLITE_MIGRATION_SET_LIMITS,
  type SQLiteMigrationManifest,
  type SQLiteMigrationManifestFile,
  type SQLiteMigrationSetFormUrl,
  type SQLiteMigrationSetSpec,
  validateSQLiteMigrationPayload,
} from "./forms/sqlite-migration-set.ts";
export { createSQLiteMigrationSetCustody } from "./forms/sqlite-migration-set-backend.ts";
export type { SQLiteDatabaseNativePort } from "./forms/sqlite-native-store-port.ts";
export {
  createSQLiteWorkerBindingAuthority,
  type SQLiteWorkerBindingClaim,
} from "./forms/sqlite-worker-binding-authority.ts";
export {
  parseStaticAssetBundleManifest,
  STATIC_ASSET_BUNDLE_FORM_URL,
  validateStaticAssetBundlePayload,
} from "./forms/static-asset-bundle.ts";
export {
  createStaticAssetBundleCustody,
  type StaticAssetBundleCustody,
} from "./forms/static-asset-bundle-backend.ts";
export {
  parseWorkerBundleManifest,
  validateWorkerBundlePayload,
} from "./forms/worker-bundle.ts";
export {
  createWorkerBundleCustody,
  createWorkerBundleHost,
  type WorkerBundleCustody,
} from "./forms/worker-bundle-backend.ts";
export { WORKER_CRON_TRIGGER_FORM_URL } from "./forms/worker-cron-trigger.ts";
export {
  fixedReferencesForForwardWorkerDeployment,
  fixedReferencesForForwardWorkerVersion,
  prepareForwardWorkerDeploymentReferences,
  prepareForwardWorkerVersionReferences,
  referencesForForwardWorkerDeployment,
  referencesForForwardWorkerVersion,
  referencesForModuleWorker,
  referencesForWorkerDeployment,
  referencesForWorkerEndpoint,
  referencesForWorkerForm,
  referencesForWorkerVersion,
} from "./forms/worker-references.ts";
export {
  CONTAINER_WORKER_DEPLOYMENT_FORM_URL,
  CONTAINER_WORKER_VERSION_FORM_URL,
  FORWARD_WORKER_DEPLOYMENT_FORM_URL,
  FORWARD_WORKER_VERSION_FORM_URL,
  type ForwardWorkerVersionSpec,
  MODULE_WORKER_FORM_URL,
  type ModuleWorkerSpec,
  parseForwardWorkerDeploymentSpec,
  parseForwardWorkerVersionSpec,
  parseModuleWorkerSpec,
  parseWorkerDeploymentSpec,
  parseWorkerEndpointSpec,
  parseWorkerVersionSpec,
  validateForwardWorkerDeploymentUpdate,
  validateForwardWorkerVersionUpdate,
  validateModuleWorkerUpdate,
  validateWorkerDeploymentUpdate,
  validateWorkerEndpointUpdate,
  validateWorkerVersionUpdate,
  WORKER_DEPLOYMENT_FORM_URL,
  WORKER_ENDPOINT_FORM_URL,
  WORKER_VERSION_FORM_URL,
  type WorkerDeploymentSpec,
  type WorkerEndpointSpec,
  WorkerFormValidationError,
  type WorkerVersionSpec,
} from "./forms/worker-specs.ts";
export {
  createV2ForwardContainerBindingReader,
  type V2ForwardContainerBindingClaim,
  type V2ForwardContainerBindingSnapshot,
} from "./forward-container-binding-authority.ts";
/** Unregistered source data only, never a migration registration or apply authority. */
export { createContainerConsumerWorkerNativeSourceRecipe } from "./forward-worker-native-schema.ts";
export {
  createInternalV2ModuleWorkerForm,
  MODULE_WORKER_LIFECYCLE_BACKEND_ID,
  type V2WorkerRetirementReader,
  type V2WorkerServingReader,
} from "./module-worker-lifecycle-backend.ts";
export type {
  V2PrivateInputCustody,
  V2PrivateInputKey,
  V2PrivateInputMap,
} from "./private-inputs.ts";
export {
  createV2ServiceBindingAuthority,
  type V2ServiceBindingClaim,
  type V2ServiceBindingResolution,
} from "./service-binding-authority.ts";
export type {
  V2Backend,
  V2BackendResult,
  V2Execution,
  V2Form,
  V2ReferenceRequirement,
} from "./types.ts";
export { TakoformV2Error } from "./types.ts";
export {
  inspectV2WorkerCodeVersionEligibility,
  type V2WorkerModuleInspector,
} from "./worker-code-eligibility.ts";
export {
  createWorkerCronTriggerAdmissionReader,
  createWorkerCronTriggerForm,
  type WorkerCronScheduledCapability,
  type WorkerCronTriggerAdmissionInput,
  type WorkerCronTriggerAdmissionResolution,
  type WorkerCronTriggerCapabilityReader,
} from "./worker-cron-trigger-backend.ts";
export {
  runWorkerCronTriggerTick,
  type WorkerCronTriggerDelivery,
  type WorkerCronTriggerDeliveryResult,
  type WorkerCronTriggerScanContinuation,
  type WorkerCronTriggerTickResult,
} from "./worker-cron-trigger-scheduler.ts";
export {
  createForwardV2WorkerInvocationLifecycle,
  createV2WorkerInvocationLifecycle,
  type V2WorkerCronInvocationClaim,
  type V2WorkerCronRouteRelease,
  type V2WorkerInvocationAdmission,
  type V2WorkerInvocationCustody,
  type V2WorkerInvocationHandle,
  type V2WorkerInvocationIngress,
  type V2WorkerInvocationRecord,
  type V2WorkerInvocationRetirementIdentity,
  type V2WorkerInvocationRetirementInput,
  type V2WorkerInvocationSelection,
  type V2WorkerSQLiteDrainInput,
  type V2WorkerSQLiteExternalUseInput,
} from "./worker-invocation-custody.ts";
export {
  inspectV2WorkerInvocationDrainSchema,
  inspectV2WorkerInvocationSchema,
  type V2WorkerInvocationSchema,
  v2WorkerInvocationDrainSchemaReady,
  v2WorkerInvocationLegacySchemaReady,
  v2WorkerInvocationSchemaReady,
} from "./worker-invocation-schema.ts";
export {
  createContainerConsumerV2NativeDeletionCustody,
  createForwardV2NativeDeletionCustody,
  createV2NativeDeletionCustody,
  type V2NativeDeletionCustody,
  type V2NativeDeletionInspection,
  type V2NativeDeletionItem,
} from "./worker-native-deletions.ts";
export {
  createContainerConsumerV2NativeEffectCustody,
  createForwardV2NativeEffectCustody,
  createRetainedV2NativeEffectCustody,
  createV2NativeEffectCustody,
  type V2NativeEffectCustody,
  type V2NativeEffectIdentity,
  type V2NativeEffectInspection,
} from "./worker-native-effects.ts";
export {
  inspectV2WorkerNativeIdentityDomain,
  type V2WorkerNativeIdentityDomain,
} from "./worker-native-identity-schema.ts";
export type { V2ForwardWorkerFamilyProfile } from "./worker-publication-state.ts";
export {
  createV2ForwardContainerWorkerPublicationState,
  createV2WorkerPublicationState,
  type V2WorkerPublicationResolution,
  type V2WorkerPublicationSnapshot,
  type V2WorkerPublicationSqlGuard,
  type V2WorkerVersionMaterialScopeResolution,
  type V2WorkerVersionMaterialScopes,
  type V2WorkerVersionMaterials,
  type V2WorkerVersionResolution,
  type V2WorkerVersionSnapshot,
} from "./worker-publication-state.ts";
export type { V2QueueConsumerCapability } from "./worker-queue-admission.ts";
export {
  exactV2ResolvedServiceBindings,
  projectV2ResolvedServiceBindings,
  type V2ResolvedServiceBinding,
} from "./worker-service-resolution.ts";
export {
  createV2WorkerVersionConfiguredInputSealer,
  type V2WorkerVersionConfiguredKeyring,
  type V2WorkerVersionPrivateIdentity,
  type V2WorkerVersionSealedInputs,
} from "./worker-version-configured-inputs.ts";
export {
  createDurableWorkflowForm,
  createV2DurableWorkflowFormFrontFace,
  DURABLE_WORKFLOW_BACKEND_ID,
  type V2WorkflowClassAdmission,
} from "./workflow-backend.ts";
export {
  createV2WorkflowBindingAuthority,
  type V2WorkflowBindingClaim,
  type V2WorkflowBindingResolution,
  type V2WorkflowBindingTarget,
  type V2WorkflowBindingVersionIdentitySource,
} from "./workflow-binding-authority.ts";
export { createV2WorkflowClassAdmission } from "./workflow-class-admission.ts";
export {
  createV2WorkflowSelectedMaterials,
  type V2WorkflowAcceptedResource,
  type V2WorkflowServingObservation,
} from "./workflow-selected-materials.ts";
