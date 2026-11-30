import type { HostedBillingComposition } from "./hosted-billing-composition.ts";
import type { Metering } from "./metering.ts";
import type { OrgBilling } from "./org-billing.ts";
import type { ProviderMeteringReport } from "./provider-metering.ts";
import type { Reseller } from "./reseller.ts";
import type { ResourceMigrationService } from "./resource-migrations.ts";
import type { RuntimeInputAuthority } from "./runtime-input-preparations.ts";
import type {
  ArtifactReconcileReport,
  ArtifactReconciler,
} from "./takoform/artifacts/reconciler.ts";
import type { TakoformStore } from "./takoform/store.ts";
import type { InstalledTakoformForm, TakoformHost } from "./takoform/types.ts";

export interface TickReport {
  readonly expiredReservations: number;
  readonly expiredWalletHolds: number;
  readonly expiredRuntimeInputPreparations: number;
  /**
   * Declarations pointing at a Form this deployment no longer installs. Any
   * number above zero means somebody's resource is unmanageable, so it is
   * surfaced rather than left to be met one 404 at a time.
   */
  readonly orphanedResources: readonly string[];
  /** Usage rows folded into ledger entries this tick. */
  readonly meteredRows: number;
  /** Provider observation windows made durable before this tick's rollup. */
  readonly providerMeterWindows: number;
  /** Deployment ids whose upstream usage could not be settled this pass. */
  readonly providerMeterFailures: readonly string[];
  /** Bounded SQL-only repair; external artifact deletion is always operator-explicit. */
  readonly artifactMaintenance: ArtifactReconcileReport;
  /** Dispatched Host provider commands automatically resumed under exact leases. */
  readonly providerRepairs: {
    readonly candidates: number;
    readonly acquired: number;
    readonly settled: number;
    readonly pending: number;
  };
}

interface AppMaintenanceDependencies {
  readonly takoformHost: Pick<TakoformHost, "maintenance">;
  readonly dispatchWarnings: HostedBillingComposition["dispatchWarnings"] | undefined;
  readonly reseller: Pick<Reseller, "reconcileDue" | "expireDue">;
  readonly migrations: Pick<ResourceMigrationService, "read">;
  readonly orgBilling: Pick<OrgBilling, "expireDue"> | undefined;
  readonly ports: {
    readonly runtimeInputs?: Pick<RuntimeInputAuthority, "maintenance">;
    readonly forms: readonly InstalledTakoformForm[];
  };
  readonly inventory: Pick<TakoformStore, "orphanedResources">;
  readonly providerMetering: {
    reconcile(limit: number): Promise<ProviderMeteringReport>;
  };
  readonly metering: Pick<Metering, "rollUp">;
  readonly artifactReconciler: Pick<ArtifactReconciler, "reconcile">;
}

/** Assemble one background maintenance pass over the application's services. */
export function createAppMaintenanceTick({
  takoformHost,
  dispatchWarnings,
  reseller,
  migrations,
  orgBilling,
  ports,
  inventory,
  providerMetering,
  metering,
  artifactReconciler,
}: AppMaintenanceDependencies): () => Promise<TickReport> {
  return async function tick(): Promise<TickReport> {
    // Legacy recovery remains independent of potentially slow v2 effects.
    let drainFailed = false;
    let drainFailure: unknown;
    let providerRepairs = {
      candidates: 0,
      acquired: 0,
      settled: 0,
      pending: 0,
    };
    try {
      providerRepairs =
        (await takoformHost.maintenance?.drainProviderRepairs(64)) ?? providerRepairs;
    } catch (error) {
      drainFailed = true;
      drainFailure = error;
    }
    // Deliver retained warnings before later money work can fail. A transport
    // failure stays visible while other maintenance and custody can proceed.
    let warningFailed = false;
    let warningFailure: unknown;
    try {
      if (dispatchWarnings) await dispatchWarnings();
    } catch (error) {
      warningFailed = true;
      warningFailure = error;
    }
    let report: TickReport;
    try {
      await reseller.reconcileDue(64, async (intent) => {
        if (!intent.authorityRef) return "ready";
        const migration = await migrations.read(intent.organizationId, intent.authorityRef);
        if (!migration) return "pending";
        if (migration.state === "completed") return "ready";
        if (migration.state === "failed" || migration.state === "rolled_back") {
          return "cancelled";
        }
        return "pending";
      });
      const expiredReservations = await reseller.expireDue(64);
      const expiredWalletHolds = await orgBilling?.expireDue(64);
      const expiredRuntimeInputPreparations = await ports.runtimeInputs?.maintenance.expireDue(64);
      const store = inventory;
      const installed = ports.forms.map((form) => form.identity.formRef.schemaDigest);
      const orphans = await store.orphanedResources(installed, 32);
      const providerUsage = await providerMetering.reconcile(32);
      const meteredRows = await metering.rollUp(500);
      const artifactMaintenance = await artifactReconciler.reconcile({
        limit: 32,
        deleteObjects: false,
      });
      const orphanedResources = orphans.map(
        (orphan) => `${orphan.space}/${orphan.kind}/${orphan.name}`,
      );
      if (orphanedResources.length > 0) {
        console.warn(
          JSON.stringify({
            event: "takoserver.resources.orphaned",
            count: orphanedResources.length,
            resources: orphanedResources,
            hint: "a Form schema changed without a new definitionVersion",
          }),
        );
      }
      report = {
        expiredReservations,
        expiredWalletHolds: expiredWalletHolds ?? 0,
        expiredRuntimeInputPreparations: expiredRuntimeInputPreparations ?? 0,
        orphanedResources,
        meteredRows,
        providerMeterWindows: providerUsage.windows,
        providerMeterFailures: providerUsage.failures,
        artifactMaintenance,
        providerRepairs,
      };
    } catch (error) {
      if (drainFailed || warningFailed)
        throw new AggregateError(
          [
            ...(drainFailed ? [drainFailure] : []),
            ...(warningFailed ? [warningFailure] : []),
            error,
          ],
          "app maintenance failed",
        );
      throw error;
    }
    if (drainFailed)
      throw new AggregateError(
        warningFailed ? [drainFailure, warningFailure] : [drainFailure],
        "legacy Takoform repair drain failed",
      );
    if (warningFailed)
      throw new AggregateError([warningFailure], "billing warning delivery failed");
    return report;
  };
}
