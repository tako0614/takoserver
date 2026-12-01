import { isEdgeFormsApiVersion } from "../form-ref.ts";
import { bytesDigest } from "../json.ts";
import type { TakoformArtifactReader } from "./artifacts/transport.ts";
import type { TakoformStoredRelation } from "./relations.ts";
import type { TakoformStore } from "./store.ts";
import type {
  InstalledTakoformForm,
  TakoformCondition,
  TakoformProviderExecutionAuthority,
  TakoformResourceDriver,
  TakoformSqliteMigration,
  TakoformSqliteMigrationIdentity,
  TakoformSqliteMigrationSelection,
  TakoformStoredResource,
} from "./types.ts";
import { TakoformHostError } from "./types.ts";

const SQLITE_APPLICATION = "SQLiteMigrationApplication";
const DATABASE_RELATION = "/database";
const SET_RELATION = "/migrationSet";

interface MigrationContext {
  readonly tenantId: string;
  readonly space: string;
  readonly form: InstalledTakoformForm;
  readonly relations: readonly TakoformStoredRelation[];
  readonly store: Pick<TakoformStore, "readResource">;
  readonly artifacts: TakoformArtifactReader;
  readonly driver: Pick<TakoformResourceDriver, "sqliteMigrations">;
}

interface MigrationPlan {
  readonly database: TakoformStoredResource;
  readonly desired: readonly TakoformSqliteMigrationIdentity[];
}

export interface PreparedSqliteMigrationApplication {
  readonly database: TakoformStoredResource;
  readonly desired: readonly TakoformSqliteMigration[];
}

export function isSqliteMigrationApplication(form: InstalledTakoformForm): boolean {
  return (
    isEdgeFormsApiVersion(form.identity.formRef.apiVersion) &&
    form.identity.formRef.kind === SQLITE_APPLICATION &&
    form.role === "attachment"
  );
}

/**
 * Resolves the immutable desired history before the saga crosses its provider
 * dispatch marker. No target-database mutation occurs in this phase.
 */
export async function prepareSqliteMigrationApplication(
  input: MigrationContext,
): Promise<PreparedSqliteMigrationApplication | null> {
  if (!isSqliteMigrationApplication(input.form)) return null;
  const executor = input.driver.sqliteMigrations;
  if (!executor) throw new TakoformHostError("unsupported_capability", 422);
  const plan = await migrationPlan(input);
  // Blob fetches are independent content-addressed reads; fan them out instead
  // of serializing one store/R2 round trip per migration file.
  const resolved = await Promise.all(
    plan.desired.map(async (migration) => ({
      migration,
      sql: await input.artifacts.resolveBlob(input.tenantId, migration.digest),
    })),
  );
  const desired: TakoformSqliteMigration[] = [];
  for (const { migration, sql } of resolved) {
    if (!sql) throw new TakoformHostError("artifact_missing", 404);
    if ((await bytesDigest(sql)) !== migration.digest) {
      throw new TakoformHostError("artifact_invalid", 400);
    }
    desired.push({ ...migration, sql: sql.slice() });
  }
  return { database: plan.database, desired };
}

/**
 * Reconciles only the exact unapplied suffix while the application Resource's
 * existing provider-mutation saga lease is held.
 */
export async function applySqliteMigrationApplication(input: {
  readonly tenantId: string;
  readonly operationId: string;
  readonly operationMode: "initial" | "recovery";
  readonly executionAuthority: TakoformProviderExecutionAuthority;
  readonly prepared: PreparedSqliteMigrationApplication | null;
  readonly driver: Pick<TakoformResourceDriver, "sqliteMigrations">;
  /** Every mutation carries its accepted apply or import snapshot. */
  readonly selection: TakoformSqliteMigrationSelection;
}): Promise<void> {
  if (!input.prepared) return;
  if (!input.selection) throw new TakoformHostError("resource_busy", 409);
  if (input.selection.kind !== "sqlite-migration") {
    throw new TakoformHostError("resource_busy", 409);
  }
  const executor = input.driver.sqliteMigrations;
  if (!executor) throw new TakoformHostError("unsupported_capability", 422);
  const desired = input.prepared.desired.map(({ path, digest }) => ({ path, digest }));
  const applied = await executor.readLedger({
    tenantId: input.tenantId,
    database: input.prepared.database,
    selection: input.selection,
  });
  requirePrefix(applied, desired);
  const migrations = input.prepared.desired.slice(applied.length);
  if (migrations.length > 0) {
    await executor.applySuffix({
      operationId: input.operationId,
      operationMode: input.operationMode,
      executionAuthority: input.executionAuthority,
      tenantId: input.tenantId,
      database: input.prepared.database,
      selection: input.selection,
      desired: input.prepared.desired,
      expectedPrefix: applied,
      migrations,
    });
  }
  const settled = await executor.readLedger({
    tenantId: input.tenantId,
    database: input.prepared.database,
    selection: input.selection,
  });
  if (!sameLedger(settled, desired)) throw new TakoformHostError("backend_unavailable", 503);
}

/** Derived readiness follows the target database's authoritative ledger. */
export async function sqliteMigrationCondition(
  input: MigrationContext,
): Promise<TakoformCondition | null> {
  if (!isSqliteMigrationApplication(input.form)) return null;
  const executor = input.driver.sqliteMigrations;
  if (!executor) {
    return condition("UnsupportedCapability", "SQLite migration execution is unavailable");
  }
  try {
    const plan = await migrationPlan(input);
    const applied = await executor.readLedger({
      tenantId: input.tenantId,
      database: plan.database,
    });
    if (sameLedger(applied, plan.desired)) return null;
    return condition(
      "Reconciling",
      `migration application declares ${plan.desired.length} entries while database ledger has ${applied.length}`,
    );
  } catch (error) {
    if (error instanceof TakoformHostError && error.code === "migration_required") {
      return condition("SpecDrift", "database migration history is not an exact prefix");
    }
    return condition("DependencyMissing", "migration application dependency is unavailable");
  }
}

async function migrationPlan(
  input: Pick<MigrationContext, "tenantId" | "space" | "relations" | "store" | "artifacts">,
): Promise<MigrationPlan> {
  const [database, set] = await Promise.all([
    relationTarget(input, DATABASE_RELATION),
    relationTarget(input, SET_RELATION),
  ]);
  const digest = set.spec.manifestDigest;
  if (typeof digest !== "string") throw new TakoformHostError("artifact_missing", 404);
  const manifest = await input.artifacts.resolveManifest(input.tenantId, digest);
  if (manifest?.kind !== "MigrationBundle" || !manifest.files?.length) {
    throw new TakoformHostError(
      manifest ? "artifact_invalid" : "artifact_missing",
      manifest ? 400 : 404,
    );
  }
  const desired = manifest.files.map((file) => {
    if (file.mediaType !== "application/sql") throw new TakoformHostError("artifact_invalid", 400);
    return { path: file.path, digest: file.digest };
  });
  return { database, desired };
}

async function relationTarget(
  input: Pick<MigrationContext, "tenantId" | "space" | "relations" | "store">,
  pointer: string,
): Promise<TakoformStoredResource> {
  const relation = input.relations.find((candidate) => candidate.relation === pointer);
  if (!relation) throw new TakoformHostError("resource_not_found", 404, { pointer });
  const resource = await input.store.readResource({
    tenantId: input.tenantId,
    space: input.space,
    apiVersion: relation.targetApiVersion,
    kind: relation.targetKind,
    name: relation.targetName,
  });
  if (
    !resource ||
    resource.metadata.uid !== relation.targetUid ||
    resource.form.formRef.definitionVersion !== relation.targetFormRef.definitionVersion ||
    resource.form.formRef.schemaDigest !== relation.targetFormRef.schemaDigest
  ) {
    throw new TakoformHostError("resource_not_found", 404, { pointer });
  }
  return resource;
}

function requirePrefix(
  applied: readonly TakoformSqliteMigrationIdentity[],
  desired: readonly TakoformSqliteMigrationIdentity[],
): void {
  if (
    applied.length > desired.length ||
    applied.some(
      (migration, index) =>
        migration.path !== desired[index]?.path || migration.digest !== desired[index]?.digest,
    )
  ) {
    throw new TakoformHostError("migration_required", 409);
  }
}

function sameLedger(
  left: readonly TakoformSqliteMigrationIdentity[],
  right: readonly TakoformSqliteMigrationIdentity[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (migration, index) =>
        migration.path === right[index]?.path && migration.digest === right[index]?.digest,
    )
  );
}

function condition(reason: TakoformCondition["reason"], hostReason: string): TakoformCondition {
  return {
    type: "Ready",
    status: "False",
    reason,
    hostReason,
    lastTransitionTime: "",
  };
}
