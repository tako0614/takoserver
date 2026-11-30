import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  MONEY_CUTOVER_AUTHORIZED_EPOCH_DDL,
  MONEY_CUTOVER_AUTHORIZED_EPOCH_TABLE,
  MONEY_CUTOVER_FINANCIAL_TABLES,
  MONEY_CUTOVER_FREEZE_DDL,
  MONEY_CUTOVER_PERMIT_DDL,
  MONEY_CUTOVER_PERMIT_EPOCH_GUARD_DDL,
  MONEY_CUTOVER_PERMIT_TABLE,
  moneyCutoverClassificationTriggerSql,
  moneyCutoverFinancialTriggerSql,
} from "../../src/money-cutover-sql.ts";
import { frameHostMigrationSql } from "../../src/sqlite-migration-policy.ts";
import { applicationSchemaMatches, canonicalApplicationShape } from "./application-schema-shape.ts";
import { memoByContent } from "./compile-memo.ts";
import { buildD1MigrationImport } from "./d1-migration-import.ts";
import { preflightError } from "./errors.ts";
import {
  canonicalSchemaShape,
  type D1SchemaState,
  sha256 as digest,
  type MigrationFile,
} from "./migrations.ts";

export const SOURCE_0092 =
  "sha256:6f7c1016b7ffeeb7c02006cdb8e55dc7919bfc2aeaf04c090001dcf423454be2";
const SOURCE_0093_FILE = "0093_wallet_credit_classification_proofs.sql";
const SOURCE_0094_FILE = "0094_wallet_usd_micros.sql";
const SOURCE_0093_SHA = "sha256:fc0307e23ee2f80e3eb96da21db7ea065ba7a04d5c582191c34bdf9d4afc3037";
const SOURCE_0094_SHA = "sha256:7ce85b52626f6cbef6e06484e9cddb5052fab76f9718fea279108e2db6da8e44";
export const SOURCE_0098 =
  "sha256:9ba4b09b53f531b787f38b9b65155e12850d05345a432e7ed25ac8841b4fb1f7";

/** Every predecessor table through which the public Host can start or finish a financial mutation. */
export const MONEY_FENCE_TABLES_0092 = MONEY_CUTOVER_FINANCIAL_TABLES;
export const CLASSIFICATION_TABLE = "wallet_credit_lot_classification_proofs";
export const FENCE_TABLE = "money_cutover_freeze";
export const FENCE_DDL = MONEY_CUTOVER_FREEZE_DDL;
export const MONEY_FENCE_VERBS = Object.freeze(["INSERT", "UPDATE", "DELETE"] as const);

export type MoneySchemaPhase =
  | "0092"
  | "0092-fenced"
  | "0093"
  | "0093-fenced"
  | "0094"
  | "0094-fenced"
  | "0098"
  | "0098-fenced";

export function sourcePrefixDigest(files: readonly MigrationFile[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    const bytes = readFileSync(file.path);
    if (bytes.length !== file.bytes || digest(bytes) !== file.digest) {
      throw preflightError("money cutover migration source changed after inventory");
    }
    hash.update(file.name).update("\0").update(String(bytes.length)).update("\0").update(bytes);
  }
  return `sha256:${hash.digest("hex")}`;
}

/** The reviewed prefix bytes; callers select 92, 93 or 94 explicitly. */
export function moneyUnitCutoverSourcePrefixDigest(
  files: readonly MigrationFile[],
  through: 92 | 93 | 94,
): string {
  assertMoneyCutoverSource(files);
  return sourcePrefixDigest(files.slice(0, through));
}

/** 0095 may be present in the audited inventory; it cannot enter this fixed wave. */
export function assertMoneyCutoverSource(files: readonly MigrationFile[]): void {
  if (
    files.length < 94 ||
    files[91]?.name !== "0092_org_wallet_lifecycle.sql" ||
    sourcePrefixDigest(files.slice(0, 92)) !== SOURCE_0092 ||
    files[92]?.name !== SOURCE_0093_FILE ||
    files[92].digest !== SOURCE_0093_SHA ||
    files[93]?.name !== SOURCE_0094_FILE ||
    files[93].digest !== SOURCE_0094_SHA
  ) {
    throw preflightError("money cutover requires the fixed audited 0092/0093/0094 source prefix");
  }
  sourcePrefixDigest(files.slice(92, 94));
}

/** Only the immutable existing suffix; this validates source bytes, never a realm or applied state. */
export function assertMoneyPost94Source(files: readonly MigrationFile[]): void {
  assertMoneyCutoverSource(files);
  if (
    files.length < 98 ||
    files.slice(94, 98).some((file, index) => !file.name.startsWith(`00${95 + index}_`)) ||
    sourcePrefixDigest(files.slice(0, 98)) !== SOURCE_0098
  )
    throw preflightError("money suffix requires the exact immutable fixed0098 source prefix");
}

function fenceTables(phase: MoneySchemaPhase): readonly string[] {
  return phase.startsWith("0092")
    ? MONEY_FENCE_TABLES_0092
    : [...MONEY_FENCE_TABLES_0092, CLASSIFICATION_TABLE];
}

export function moneyFenceTriggerName(
  table: string,
  verb: (typeof MONEY_FENCE_VERBS)[number],
): string {
  return `money_cutover_fence_${table}_${verb.toLowerCase()}`;
}

export function fenceTriggerSql(table: string, verb: (typeof MONEY_FENCE_VERBS)[number]): string {
  return table === CLASSIFICATION_TABLE
    ? moneyCutoverClassificationTriggerSql(verb)
    : moneyCutoverFinancialTriggerSql(table, verb);
}

export function moneyFenceInstallSql(phase: MoneySchemaPhase): string {
  return fenceTables(phase)
    .flatMap((table) => MONEY_FENCE_VERBS.map((verb) => `${fenceTriggerSql(table, verb)};`))
    .join("\n");
}

export function moneyFenceDropSql(phase: MoneySchemaPhase): string {
  return fenceTables(phase)
    .flatMap((table) =>
      MONEY_FENCE_VERBS.map((verb) => `DROP TRIGGER ${moneyFenceTriggerName(table, verb)};`),
    )
    .join("\n");
}

let expectedShapeCache: {
  readonly prefixDigest: string;
  readonly shapes: ReadonlyMap<MoneySchemaPhase, string>;
} | null = null;

export function moneyUnitCutoverExpectedShape(
  files: readonly MigrationFile[],
  phase: MoneySchemaPhase,
): string {
  if (phase === "0098" || phase === "0098-fenced") return moneyPost94ExpectedShape(files);
  assertMoneyCutoverSource(files);
  const prefixDigest = sourcePrefixDigest(files.slice(0, 94));
  const cached =
    expectedShapeCache?.prefixDigest === prefixDigest
      ? expectedShapeCache.shapes.get(phase)
      : undefined;
  if (cached !== undefined) return cached;
  const database = new Database(":memory:");
  try {
    const shapes = new Map<MoneySchemaPhase, string>();
    const shape = (): string => {
      const rows = database
        .query(
          "SELECT type, name, tbl_name, COALESCE(sql, '') AS sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .all() as Record<string, unknown>[];
      return canonicalSchemaShape(rows);
    };
    for (const [index, file] of files.slice(0, 94).entries()) {
      database.exec(readFileSync(file.path, "utf8"));
      const count = index + 1;
      if (count !== 92 && count !== 93 && count !== 94) continue;
      const plain = `00${count}` as MoneySchemaPhase;
      const fenced = `${plain}-fenced` as MoneySchemaPhase;
      if (count === 94) {
        database.exec(
          `${FENCE_DDL};\n${MONEY_CUTOVER_AUTHORIZED_EPOCH_DDL};\n${MONEY_CUTOVER_PERMIT_DDL};\n${MONEY_CUTOVER_PERMIT_EPOCH_GUARD_DDL};\n${moneyFenceInstallSql("0094-fenced")}`,
        );
      }
      shapes.set(plain, shape());
      database.exec("SAVEPOINT money_cutover_expected_fence");
      if (count !== 94) {
        database.exec(
          `${FENCE_DDL};\n${MONEY_CUTOVER_AUTHORIZED_EPOCH_DDL};\n${MONEY_CUTOVER_PERMIT_DDL};\n${MONEY_CUTOVER_PERMIT_EPOCH_GUARD_DDL};\n${moneyFenceInstallSql(fenced)}`,
        );
      }
      shapes.set(fenced, shape());
      database.exec(
        "ROLLBACK TO money_cutover_expected_fence; RELEASE money_cutover_expected_fence",
      );
    }
    if (shapes.size !== 6 || !shapes.has(phase)) {
      throw preflightError("money cutover expected schema reconstruction is incomplete");
    }
    expectedShapeCache = { prefixDigest, shapes };
    return shapes.get(phase) as string;
  } finally {
    database.close();
  }
}

/** Exact source-owned persistent objects that the Money suffix preserves. */
export function moneyPost94GuardDefinitions(): readonly (readonly [string, string])[] {
  return [
    [FENCE_TABLE, FENCE_DDL],
    [MONEY_CUTOVER_AUTHORIZED_EPOCH_TABLE, MONEY_CUTOVER_AUTHORIZED_EPOCH_DDL],
    [MONEY_CUTOVER_PERMIT_TABLE, MONEY_CUTOVER_PERMIT_DDL],
    ["money_cutover_permit_epoch_guard", MONEY_CUTOVER_PERMIT_EPOCH_GUARD_DDL],
    ...fenceTables("0098-fenced").flatMap((table) =>
      MONEY_FENCE_VERBS.map(
        (verb) => [moneyFenceTriggerName(table, verb), fenceTriggerSql(table, verb)] as const,
      ),
    ),
  ];
}

let post94ExpectedShapeCache: { readonly sourceDigest: string; readonly shape: string } | null =
  null;

export function moneyPost94ExpectedShape(files: readonly MigrationFile[]): string {
  assertMoneyPost94Source(files);
  if (post94ExpectedShapeCache?.sourceDigest === SOURCE_0098) return post94ExpectedShapeCache.shape;
  const database = new Database(":memory:");
  try {
    database.exec(buildD1MigrationImport(files.slice(0, 94), { freshLedger: true }).sql);
    database.exec(
      `${FENCE_DDL};\n${MONEY_CUTOVER_AUTHORIZED_EPOCH_DDL};\n${MONEY_CUTOVER_PERMIT_DDL};\n${MONEY_CUTOVER_PERMIT_EPOCH_GUARD_DDL};\n${moneyFenceInstallSql("0094-fenced")}`,
    );
    database.exec(buildD1MigrationImport(files.slice(94, 98), { freshLedger: false }).sql);
    // 0095 removes the original money guards. Restore the same owned definitions;
    // schema equality says nothing about freeze rows, epochs or Financial mode eligibility.
    const definitions = moneyPost94GuardDefinitions();
    for (const [name, sql] of definitions) {
      if (name === undefined || sql === undefined)
        throw preflightError("money suffix guard definition is incomplete");
      const existing = database.query("SELECT sql FROM sqlite_schema WHERE name = ?").get(name) as {
        sql: string;
      } | null;
      if (existing === null) database.exec(sql);
      else if (existing.sql !== sql)
        throw preflightError("money suffix changes an existing owned guard definition");
    }
    const canonicalShape = canonicalSchemaShape(
      database
        .query(
          "SELECT type, name, tbl_name, COALESCE(sql, '') AS sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .all() as Record<string, unknown>[],
    );
    const shape = canonicalApplicationShape({
      applied: [],
      shape: canonicalShape,
      shapeDigest: digest(canonicalShape),
    });
    post94ExpectedShapeCache = { sourceDigest: SOURCE_0098, shape };
    return shape;
  } finally {
    database.close();
  }
}

/**
 * Exact candidate 103 application shape reached from the Money fenced98
 * lineage. The Auth103 owner must independently accept this precise preserved
 * Money union and verify its own source/installation receipts. Source replay
 * fails if 99–103 remove or rewrite a Money guard; nothing is silently healed.
 */
function moneyPostExpectedPreservedShape(
  files: readonly MigrationFile[],
  through: 100 | 103,
): string {
  assertMoneyPost94Source(files);
  if (
    files.length !== through ||
    files.some(
      (file, index) =>
        !new RegExp(`^${String(index + 1).padStart(4, "0")}_[-a-z0-9_]+\\.sql$`, "u").test(
          file.name,
        ),
    )
  )
    throw preflightError("money preserved shape requires the exact selected source inventory");
  // Reuse a replay only for files whose bytes match their recorded size and
  // digest on this call. Anything else replays as before, which refuses with
  // the original stage-specific error; the replay itself re-reads and checks
  // every file against the same metadata, so a result always belongs to its key.
  const contents: Buffer[] = [];
  for (const file of files) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(file.path);
    } catch {
      return replayMoneyPostExpectedPreservedShape(files, through);
    }
    if (bytes.length !== file.bytes || digest(bytes) !== file.digest)
      return replayMoneyPostExpectedPreservedShape(files, through);
    contents.push(Buffer.from(file.name, "utf8"), bytes);
  }
  return memoByContent(`money-preserved-shape@1:${through}`, contents, () =>
    replayMoneyPostExpectedPreservedShape(files, through),
  );
}

function replayMoneyPostExpectedPreservedShape(
  files: readonly MigrationFile[],
  through: 100 | 103,
): string {
  const database = new Database(":memory:", { strict: true });
  let stage = "prefix94";
  try {
    database.query("PRAGMA foreign_keys = ON").all();
    executeMoneyHostSql(
      database,
      buildD1MigrationImport(files.slice(0, 94), { freshLedger: true }).sql,
    );
    executeMoneyHostSql(
      database,
      `${FENCE_DDL};\n${MONEY_CUTOVER_AUTHORIZED_EPOCH_DDL};\n${MONEY_CUTOVER_PERMIT_DDL};\n${MONEY_CUTOVER_PERMIT_EPOCH_GUARD_DDL};\n${moneyFenceInstallSql("0094-fenced")}`,
    );
    stage = "suffix98";
    executeMoneyHostSql(
      database,
      buildD1MigrationImport(files.slice(94, 98), { freshLedger: false }).sql,
    );
    for (const [name, sql] of moneyPost94GuardDefinitions()) {
      const existing = database.query("SELECT sql FROM sqlite_schema WHERE name = ?").get(name) as {
        sql: string;
      } | null;
      if (existing === null) executeMoneyHostSql(database, `${sql};`);
      else if (existing.sql !== sql)
        throw preflightError("money post103 predecessor guard differs from owned98 source");
    }
    for (const [index, file] of files.slice(98, through).entries()) {
      stage = `successor${99 + index}`;
      const statements = frameHostMigrationSql(
        buildD1MigrationImport([file], { freshLedger: false }).sql,
      );
      for (const [statementIndex, statement] of statements.entries()) {
        try {
          database.exec(statement);
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          const category = message.includes("already exists")
            ? "existing-object"
            : message.includes("no such table")
              ? "missing-table"
              : message.includes("no such column")
                ? "missing-column"
                : message.includes("FOREIGN KEY")
                  ? "foreign-key"
                  : message.includes("syntax error")
                    ? "syntax"
                    : message.includes("constraint failed")
                      ? message.includes("UNIQUE")
                        ? message.includes("d1_migrations.name")
                          ? "migration-ledger-duplicate"
                          : message.includes("money_cutover")
                            ? "money-fence-trap"
                            : message.includes("tf_v2")
                              ? "container-identity"
                              : message.includes("auth103")
                                ? "auth-identity"
                                : "unique-constraint"
                        : message.includes("CHECK")
                          ? "check-constraint"
                          : message.includes("NOT NULL")
                            ? "not-null-constraint"
                            : "constraint"
                      : message.includes("is not allowed")
                        ? "not-allowed"
                        : message.includes("cannot")
                          ? "cannot"
                          : message.includes("not authorized")
                            ? "not-authorized"
                            : "sqlite-rejection";
          stage = `successor${99 + index}-statement${statementIndex}-${category}`;
          throw error;
        }
      }
    }
    stage = "preserved-guards";
    for (const [name, sql] of moneyPost94GuardDefinitions()) {
      const existing = database.query("SELECT sql FROM sqlite_schema WHERE name = ?").get(name) as {
        sql: string;
      } | null;
      if (existing?.sql !== sql)
        throw preflightError("money successor removed or changed an original guard");
    }
    stage = "canonical-shape";
    return canonicalApplicationShape(moneyLocalSchema(database));
  } catch {
    throw preflightError(`money exact preserved shape could not be reconstructed at ${stage}`);
  } finally {
    database.close();
  }
}

/** Exact original100 predecessor of the Money-preserved Auth103 transition. */
export function moneyPost100ExpectedPreservedShape(files: readonly MigrationFile[]): string {
  return moneyPostExpectedPreservedShape(files, 100);
}

/** Exact Money-preserved post103 shape, including source-owned guards. */
export function moneyPost103ExpectedPreservedShape(files: readonly MigrationFile[]): string {
  return moneyPostExpectedPreservedShape(files, 103);
}

/**
 * The same ordered replay as `moneyPost100ExpectedPreservedShape`, as Wrangler
 * import segments for a brand-new empty D1: 0001–0094 with a fresh ledger, the
 * `0094-fenced` freeze/epoch/permit DDL, 0095–0098, the owned post94 guards
 * 0095 removed, then 0099–0100. It writes no freeze, epoch, permit or realm
 * row. Pure source DATA: it reads only the audited migration bytes.
 */
export function moneyPost100PreservedFreshImportSegments(
  files: readonly MigrationFile[],
): readonly string[] {
  assertMoneyPost94Source(files);
  if (
    files.length !== 100 ||
    files.some(
      (file, index) =>
        !new RegExp(`^${String(index + 1).padStart(4, "0")}_[-a-z0-9_]+\\.sql$`, "u").test(
          file.name,
        ),
    )
  )
    throw preflightError("money preserved fresh import requires the exact 0001-0100 inventory");
  const prefix94 = buildD1MigrationImport(files.slice(0, 94), { freshLedger: true }).sql;
  const fence = `${FENCE_DDL};\n${MONEY_CUTOVER_AUTHORIZED_EPOCH_DDL};\n${MONEY_CUTOVER_PERMIT_DDL};\n${MONEY_CUTOVER_PERMIT_EPOCH_GUARD_DDL};\n${moneyFenceInstallSql("0094-fenced")}`;
  const suffix98 = buildD1MigrationImport(files.slice(94, 98), { freshLedger: false }).sql;
  const database = new Database(":memory:");
  const restore: string[] = [];
  try {
    executeMoneyHostSql(database, prefix94);
    executeMoneyHostSql(database, fence);
    executeMoneyHostSql(database, suffix98);
    for (const [name, sql] of moneyPost94GuardDefinitions()) {
      const existing = database.query("SELECT sql FROM sqlite_schema WHERE name = ?").get(name) as {
        sql: string;
      } | null;
      if (existing === null) restore.push(`${sql};`);
      else if (existing.sql !== sql)
        throw preflightError("money post103 predecessor guard differs from owned98 source");
    }
  } finally {
    database.close();
  }
  const successor100 = buildD1MigrationImport(files.slice(98, 100), { freshLedger: false }).sql;
  return Object.freeze([
    prefix94,
    fence,
    suffix98,
    ...(restore.length === 0 ? [] : [restore.join("\n")]),
    successor100,
  ]);
}

export function executeMoneyHostSql(database: Database, sql: string): void {
  for (const statement of frameHostMigrationSql(sql)) database.exec(statement);
}

export function moneyLocalSchema(database: Database): D1SchemaState {
  const applied = (
    database.query("SELECT name FROM d1_migrations ORDER BY id").all() as { name: string }[]
  ).map((row) => row.name);
  const shape = canonicalSchemaShape(
    database
      .query(
        "SELECT type, name, tbl_name, COALESCE(sql, '') AS sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name",
      )
      .all() as Record<string, unknown>[],
  );
  return { applied, shape, shapeDigest: digest(shape) };
}

/** Exact application schema, including owned persistent freeze metadata and every abort trigger. */
export function moneyUnitCutoverSchemaMatches(
  state: D1SchemaState,
  sourceFiles: readonly MigrationFile[],
  phase: MoneySchemaPhase,
): boolean {
  try {
    assertMoneyCutoverSource(sourceFiles);
    const count = Number(phase.slice(0, 4));
    if (
      state.applied.length !== count ||
      !state.applied.every((name, index) => name === sourceFiles[index]?.name)
    )
      return false;
    return applicationSchemaMatches(state, moneyUnitCutoverExpectedShape(sourceFiles, phase));
  } catch {
    return false;
  }
}
