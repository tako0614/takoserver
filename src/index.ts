/**
 * The public surface for embedders and tests.
 *
 * This is a curated list, not a barrel over every file: internal residue and
 * duplicate vocabulary are deliberately not re-exported, so what a consumer can
 * reach is a decision rather than an accident.
 */

export {
  type AiGateway,
  AiGatewayError,
  type AiModel,
  type AiUsage,
} from "./ai-port.ts";
export { type App, type AppPorts, buildApp, type TickReport } from "./app.ts";
export {
  ARTIFACT_CONSUMER_REPAIR_APPLY_FORMAT,
  ARTIFACT_CONSUMER_REPAIR_STATUS_FORMAT,
  ARTIFACT_CONSUMER_RESOLUTION_RECEIPT_FORMAT,
  type ArtifactConsumerProviderDeployment,
  type ArtifactConsumerProviderReader,
  type ArtifactConsumerRepair,
  ArtifactConsumerRepairError,
  type ArtifactConsumerRepairStatus,
  type ArtifactConsumerResolutionReceipt,
  type ArtifactConsumptionReadback,
  type ArtifactNativeAbsenceReadback,
  createArtifactConsumerRepair,
} from "./artifact-consumer-repair.ts";
export {
  AttachmentError,
  type AttachmentFactory,
  type AttachmentRebinding,
  type AttachmentResolution,
  type AttachmentResourceView,
  type AttachmentService,
  type AttachmentStore,
  createAttachmentService,
  createAttachmentStore,
  type NewResourceAttachment,
  type ResourceAttachment,
} from "./attachments.ts";
export {
  type Accounts,
  type Actor,
  API_KEY_SCOPES,
  type ApiKey,
  type ApiKeyScope,
  AuthError,
  createAccounts,
  type ExternalIdentityVerifier,
  type IdentityProvider,
  type Organization,
  type Principal,
} from "./auth.ts";
export {
  type Catalog,
  createCatalog,
  type Offering,
  type PricedUsage,
  type PricePlan,
  type PricePlanCharge,
  priceMeteredUsage,
  priceProvisioning,
} from "./catalog.ts";
export {
  type CatalogCandidate,
  type CatalogCompilation,
  type CatalogDiagnosticCode,
  compileCatalog,
  type DeliveryMode,
  type ProviderInstallation,
  type SupplyContract,
} from "./catalog-compiler.ts";
export {
  createEphemeralSql,
  createInMemoryTakoformHost,
  createTakoformHost,
} from "./compat.ts";
export {
  type ContainerEgressEvaluation,
  type ContainerEgressPolicy,
  type ContainerEgressRequest,
  type ContainerEgressUsage,
  type ContainerEgressVerdictReason,
  type ContainerTenantEgressPolicy,
  type ContainerTenantEgressUsage,
  evaluateContainerEgress,
} from "./container-egress-policy.ts";
export {
  type ContainerImageAdmissionInput,
  type ContainerImageAdmissionRejectionReason,
  type ContainerImageAdmissionResult,
  type ContainerImageManifest,
  type ContainerImageManifestList,
  type ContainerImagePlatform,
  DEFAULT_CONTAINER_MAX_IMAGE_SIZE_BYTES,
  evaluateContainerImageAdmission,
} from "./container-image-admission.ts";
export { ControlError, createControlRoutes } from "./control.ts";
export { createDataAiRoutes, type DataAiRoutes } from "./data-ai.ts";
export { edgeProviderOffering, objectBucketProviderOffering } from "./edge-forms.ts";
export { bytesDigest, canonicalDigest, canonicalJson } from "./json.ts";
export {
  createLedger,
  type FundingSettlementVerifier,
  type Ledger,
  type LedgerEntry,
  LedgerError,
  type Wallet,
} from "./ledger.ts";
export { migrateSqlite } from "./migrate-sqlite.ts";
export { createMemoryObjectStore } from "./objects-mem.ts";
export { createR2ObjectStore } from "./objects-r2.ts";
export { openApiDocument, openApiPaths } from "./openapi.ts";
export type {
  Clock,
  JsonObject,
  JsonValue,
  ObjectStore,
  ObjectStoreAccess,
  Row,
  Sql,
  SqlAccess,
  SqlWrite,
} from "./ports.ts";
export {
  createProviderDriver,
  ProviderMutationDefinitiveRefusalError,
  ProviderMutationRecoveryError,
} from "./provider-driver.ts";
export {
  createProviderMetering,
  type ProviderMeteringReport,
} from "./provider-metering.ts";
export {
  type CostEstimator,
  type CredentialIssuer,
  createProviderPack,
  type MeterSource,
  type ProviderPack,
  type ProviderPackDefinition,
  type ProviderPackDescriptor,
  type ResourceProvisioner,
  type TransferEndpoint,
} from "./provider-pack.ts";
export {
  MAX_PROVIDER_RUNTIME_INPUT_BINDINGS,
  type ProviderRuntimeInputAcquireInput,
  type ProviderRuntimeInputCapabilities,
  type ProviderRuntimeInputDispatchedLease,
  type ProviderRuntimeInputLease,
  type ProviderRuntimeInputLeaseFence,
  type ProviderRuntimeInputLeasePort,
  type ProviderRuntimeInputNoEffectInput,
  type ProviderRuntimeInputPinnedGeneration,
  type ProviderRuntimeInputPreparationIdentity,
  type ProviderRuntimeInputRecoveryInput,
  type ProviderRuntimeInputRecoveryLease,
  type ProviderRuntimeInputSqlPredicate,
  type ProviderRuntimeInputTarget,
} from "./provider-runtime-input-port.ts";
export {
  CLOUDFLARE_EDGE_METER_SETS,
  CLOUDFLARE_EDGE_METERS,
  createCloudflareEdgeMeterSources,
} from "./providers/cloudflare-edge-meter.ts";
export { createCloudflareR2MeterSource } from "./providers/cloudflare-r2-meter.ts";
export {
  createOpenAiGateway,
  type OpenAiGatewayOptions,
  type OpenAiModelConfig,
  parseOpenAiModelConfig,
} from "./providers/openai.ts";
export {
  OBJECT_STORAGE_METERS,
  ProviderMeterError,
} from "./providers/provider-meter.ts";
export { createWasabiBucketMeterSource } from "./providers/wasabi-meter.ts";
export {
  type CancellationPhase,
  createReseller,
  type Quote,
  type Reseller,
  ResellerError,
  type Reservation,
  SETTLEMENT_LEASE_MILLISECONDS,
  type SettlementAuthorityDecision,
  type SettlementAuthorityResolver,
  type SettlementDirection,
  type SettlementIntent,
  type SettlementIntentState,
  type UsageStatement,
} from "./reseller.ts";
export {
  createResourceDeploymentStore,
  type NewResourceDeployment,
  type ResourceDeployment,
  type ResourceDeploymentState,
  type ResourceDeploymentStore,
} from "./resource-deployments.ts";
export {
  RESOURCE_EXECUTION_EVIDENCE_FORMAT,
  type ResourceExecutionCommit,
  type ResourceExecutionEvidence,
  type ResourceExecutionEvidenceResponse,
} from "./resource-execution-evidence.ts";
export {
  createResourceMigrationService,
  createResourceMigrationStore,
  type MigrationResourceView,
  type MigrationVerification,
  type PlanResourceMigration,
  type ResourceMigration,
  ResourceMigrationError,
  type ResourceMigrationService,
  type ResourceMigrationState,
  type ResourceMigrationStore,
} from "./resource-migrations.ts";
export {
  ROUTES,
  type RouteDeclaration,
  type RouteMethod,
  TAKOFORM_LANES,
  TAKOFORM_ROUTES,
  takoformRoutePattern,
} from "./route-table.ts";
export { createRouter, type Router } from "./router.ts";
export {
  createRuntimeInputAuthority,
  RUNTIME_INPUT_PREPARATION_FORMAT,
  RUNTIME_INPUT_PUBLIC_APPLY_COMMITMENT_LABEL,
  type RuntimeInputAuthority,
  type RuntimeInputClaimTarget,
  RuntimeInputPreparationError,
  type RuntimeInputPreparationInput,
  type RuntimeInputPreparationProjection,
  type RuntimeInputPreparationStatus,
  type RuntimeInputPublicApply,
  runtimeInputPublicApplyCommitment,
} from "./runtime-input-preparations.ts";
export type { SharedAppLedger, SharedAppRouteSelection } from "./shared-app-ledger.ts";
export { createSharedAppLedgerD1 } from "./shared-app-ledger-d1.ts";
export { sharedAppStagingNameFromHost } from "./shared-app-name.ts";
export {
  createSharedAppStagingAdoption,
  SHARED_APP_STAGING_PHYSICAL_DDL,
  type SharedAppStagingAdoptionOriginal,
} from "./shared-app-staging-adoption.ts";
export {
  createSharedAppStagingOriginHistory,
  SHARED_APP_STAGING_ORIGIN_HISTORY_DDL,
  SharedAppStagingOriginHistoryError,
  type SharedAppStagingOriginHistoryRecord,
} from "./shared-app-staging-origin-history.ts";
export {
  createSponsorshipAuthority,
  type SponsorshipAuthority,
  SponsorshipAuthorityError,
} from "./sponsorship-authority.ts";
export { createD1Sql } from "./sql-d1.ts";
export { createMemorySql, createSqliteSql } from "./sql-sqlite.ts";
export { parseStrictJson, StrictJsonError } from "./strict-json.ts";
export { createTakoformArtifacts } from "./takoform/artifacts/transport.ts";
export { InMemoryTakoformResourceDriver } from "./takoform/memory-driver.ts";
export { stableProductionTakoformCatalog } from "./takoform/stable-production-catalog.ts";
export { createTakoformStore } from "./takoform/store.ts";
export type {
  InstalledTakoformBinding,
  InstalledTakoformForm,
  TakoformBindingRef,
  TakoformDiagnostic,
  TakoformDriverReceipt,
  TakoformHost,
  TakoformHostPrincipal,
  TakoformHostResourceScope,
  TakoformInterfaceRef,
  TakoformNativeAbsenceEvidence,
  TakoformResourceDriver,
  TakoformStoredResource,
  TakoformV1Alpha3FormRef,
} from "./takoform/types.ts";
export { TakoformHostError } from "./takoform/types.ts";
export {
  TAKOFORM_EDGE_OBJECTS_INTERFACE,
  TAKOFORM_PROVIDER_V211_OBJECT_BUCKET_FORM,
  TAKOFORM_PROVIDER_V211_OBJECT_BUCKET_INSTALLED_FORM,
} from "./takoform-released-provider.ts";
export {
  createTokenService,
  type SigningKey,
  TokenError,
  type TokenService,
} from "./token.ts";
export {
  type BoundWorkerEndpointOriginReservation,
  type CurrentWorkerEndpointOriginReservationProjection,
  createWorkerEndpointOriginReservations,
  LEGACY_WORKER_ENDPOINT_ORIGIN_RESERVATION_FORMAT,
  type LegacyWorkerEndpointOriginReservationProjection,
  type LegacyWorkerEndpointOriginReservationTarget,
  WORKER_ENDPOINT_ORIGIN_RESERVATION_ACTIVATION_FORMAT,
  WORKER_ENDPOINT_ORIGIN_RESERVATION_FORMAT,
  type WorkerEndpointOriginReservationBinding,
  WorkerEndpointOriginReservationError,
  type WorkerEndpointOriginReservationProjection,
  type WorkerEndpointOriginReservations,
  type WorkerEndpointOriginReservationTarget,
} from "./worker-endpoint-origin-reservations.ts";
export {
  createWorkflowInstances,
  WORKFLOW_MAX_DOCUMENT_BYTES,
  WORKFLOW_MAX_INSTANCE_LIFETIME_SECONDS,
  WORKFLOW_MAX_TERMINAL_RETENTION_SECONDS,
  WORKFLOW_MAX_TOP_PROPERTIES,
  type WorkflowCreateInput,
  type WorkflowCreateResult,
  type WorkflowErrorReason,
  type WorkflowEventInput,
  WorkflowInstanceError,
  type WorkflowInstanceErrorCode,
  type WorkflowInstanceHandle,
  type WorkflowInstanceStatus,
  type WorkflowInstanceStatusError,
  type WorkflowInstanceStatusResult,
  type WorkflowInstances,
  type WorkflowInstancesOptions,
  type WorkflowScope,
  type WorkflowSweepOptions,
} from "./workflow/workflow-instances.ts";
