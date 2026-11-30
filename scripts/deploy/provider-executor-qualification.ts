import type { DeployTarget } from "./target.ts";

/** Immutable, value-free projection read by public lifecycle code. */
export interface ProviderExecutorDependencyInspection {
  readonly ready: boolean;
  readonly receiptAuthorityReady: boolean;
  readonly receiptAuthorityVersionId: string | null;
  readonly managedWorkerGatewayReady: boolean;
  readonly managedWorkerGatewayVersionId: string | null;
}

/**
 * Provider-neutral qualification supplied by the owner of a managed backend.
 * Concrete module bytes, credentials and provider state never cross this seam.
 */
export interface ProviderExecutorInspection {
  readonly status: "absent" | "ready" | "stale" | "drift";
  readonly ready: boolean;
  readonly managedExact: boolean;
  readonly routeLess: boolean;
  readonly schemaReady: boolean;
  readonly dependencies: ProviderExecutorDependencyInspection;
  readonly versionId: string | null;
  readonly deploymentId: string | null;
  readonly previousVersionId: string | null;
  readonly commit: string | null;
  readonly bundleDigestHex: string | null;
  readonly moduleDigestHex: string | null;
  /** Owner-proved, non-serving predecessor publication for the integration 0088 wave. */
  readonly maintenance?: {
    readonly mode: "pre-v2-0088-quiesced";
    readonly accountId: string;
    readonly databaseId: string;
    readonly databaseName: string;
    readonly workerName: string;
    readonly activeVersionId: string;
    readonly activeDeploymentId: string;
    readonly previousVersionId: string;
    readonly selectedSourceCommit: string;
    readonly selectedModuleDigestHex: string;
    readonly predecessorSourceCommit: string;
    readonly predecessorVersionId: string;
    readonly observedNonCodeDigestHex: string;
  };
}

export function providerExecutorAllowsPublication(
  target: DeployTarget,
  inspection: ProviderExecutorInspection | null,
): boolean {
  if (inspection === null) return true;
  if (target.schemaMaintenanceMode !== "pre-v2-0088-quiesced") return inspection.ready;
  const proof = inspection.maintenance;
  return (
    proof?.mode === target.schemaMaintenanceMode &&
    !inspection.ready &&
    !inspection.schemaReady &&
    inspection.managedExact &&
    inspection.routeLess &&
    proof.accountId === target.accountId &&
    proof.databaseId === target.d1.databaseId &&
    proof.databaseName === target.d1.databaseName &&
    proof.workerName === target.cloudflareProviderExecutor?.workerName &&
    proof.activeVersionId === inspection.versionId &&
    proof.activeDeploymentId === inspection.deploymentId &&
    proof.previousVersionId === inspection.previousVersionId &&
    proof.selectedSourceCommit === inspection.commit &&
    proof.selectedModuleDigestHex === inspection.moduleDigestHex &&
    proof.predecessorVersionId === inspection.previousVersionId &&
    /^[0-9a-f]{40}$/u.test(proof.predecessorSourceCommit) &&
    /^[0-9a-f]{64}$/u.test(proof.observedNonCodeDigestHex)
  );
}

export interface WorkerProviderExecutorQualification {
  read(phase: "preflight" | "verification"): Promise<ProviderExecutorInspection>;
}
