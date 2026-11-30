import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { AUTH103_NATIVE_CATALOG_QUERY } from "../../src/auth103-native-source-contract.ts";
import { frameHostMigrationSql } from "../../src/sqlite-migration-policy.ts";
import { applicationSchemaMatches } from "./application-schema-shape.ts";
import { readAuth103CanonicalMigrationSource } from "./auth103-canonical-migration-source.ts";
import { memoByContent } from "./compile-memo.ts";
import { preflightError } from "./errors.ts";
import { canonicalSchemaShape, sha256 as digest, type MigrationArtifact } from "./migrations.ts";
import {
  moneyPost100ExpectedPreservedShape,
  moneyPost103ExpectedPreservedShape,
} from "./money-schema-source.ts";

const failure = "Auth103 source registration inspection is unavailable";

export function compileAuth103NativeImportShapes(artifact: MigrationArtifact) {
  // Every file is read and verified on each call; only the replay result is reused.
  // As before, any read, drift or engine failure surfaces as one opaque refusal.
  let sources: Buffer[];
  try {
    sources = artifact.files.map((file) => {
      const bytes = readFileSync(file.path);
      if (bytes.byteLength !== file.bytes || digest(bytes) !== file.digest)
        throw preflightError("Auth103 source changed while compiling its expected shape");
      return bytes;
    });
  } catch {
    throw preflightError("Auth103 expected source compilation failed");
  }
  return memoByContent("auth103-native-import-shapes@1", sources, () =>
    replayAuth103NativeImportShapes(sources),
  );
}

function replayAuth103NativeImportShapes(sources: readonly Buffer[]) {
  const database = new Database(":memory:", { strict: true });
  try {
    database.query("PRAGMA foreign_keys=ON").all();
    let prefixShape = "";
    for (const [index, bytes] of sources.entries()) {
      database.query("BEGIN IMMEDIATE").all();
      try {
        for (const statement of frameHostMigrationSql(bytes.toString("utf8")))
          database.query(statement).all();
        database.query("COMMIT").all();
      } catch {
        database.query("ROLLBACK").all();
        throw preflightError("Auth103 expected source compilation failed");
      }
      if (index === 99) prefixShape = shape(database);
    }
    if (prefixShape.length === 0) throw preflightError(failure);
    return Object.freeze({
      prefixShape,
      postShape: shape(database),
      // Shared across callers through the content memo: freeze every row too.
      catalog: Object.freeze(
        database
          .query(AUTH103_NATIVE_CATALOG_QUERY)
          .all()
          .map((row) => Object.freeze(row)),
      ),
    });
  } catch {
    // Engine failures can contain an opaque predecessor SQL body.
    throw preflightError("Auth103 expected source compilation failed");
  } finally {
    database.close();
  }
}

/** Exact alternate source replay from Money's retained fenced98 lineage.
 * Its guard objects are compiled by the Money owner; the Auth owner still
 * checks the registered103 recipes and their independent catalog. */
export function compileAuth103MoneyPreservedImportShapes(artifact: MigrationArtifact) {
  if (artifact.files.length !== 103)
    throw preflightError("Auth103 Money-preserved source requires exactly 103 migrations");
  const ordinary = compileAuth103NativeImportShapes(artifact);
  const prefixShape = moneyPost100ExpectedPreservedShape(artifact.files.slice(0, 100));
  const postShape = moneyPost103ExpectedPreservedShape(artifact.files);
  if (prefixShape === ordinary.prefixShape || postShape === ordinary.postShape)
    throw preflightError("Auth103 Money-preserved source lost its distinct frozen guards");
  return Object.freeze({ prefixShape, postShape, catalog: ordinary.catalog });
}

function shape(database: Database): string {
  return canonicalSchemaShape(
    database
      .query<{ type: string; name: string; tbl_name: string; sql: string }, []>(
        "SELECT type,name,tbl_name,COALESCE(sql,'') AS sql FROM sqlite_schema " +
          "WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
      )
      .all(),
  );
}

const auth103CompiledShapeCache = new Map<
  string,
  ReturnType<typeof compileAuth103NativeImportShapes>
>();

/** Schema readiness DATA only. Native request qualification still requires the
 * actual platform binding and the source/RP/deployment originals and receipts. */
export function auth103SourceSchemaReady(
  input: {
    readonly local: readonly string[];
    readonly applied: readonly string[];
    readonly shape?: string;
    readonly shapeDigest?: string;
  },
  sourceRoot: string,
  mode: "maintenance" | "normal",
  profile: "ordinary" | "money-preserved" = "ordinary",
): boolean {
  try {
    if (input.shape === undefined || input.shapeDigest === undefined) return false;
    const source = readAuth103CanonicalMigrationSource(sourceRoot);
    try {
      if (JSON.stringify(input.local) !== JSON.stringify(source.physicalNames)) return false;
      // A physical post-Auth103 successor leaves it pending for a normal Host;
      // only the separate post-Auth103 readiness accepts exact104/exact105.
      if (mode === "normal" && source.physicalNames.length > 103) return false;
      const count = input.applied.length;
      if (
        (count !== 100 && count !== 103) ||
        (mode === "normal" && count !== 103) ||
        input.applied.some((name, index) => name !== source.artifact.names[index])
      )
        return false;
      const cacheKey = `${profile}:${source.artifact.digest}`;
      let expected = auth103CompiledShapeCache.get(cacheKey);
      if (expected === undefined) {
        expected =
          profile === "money-preserved"
            ? compileAuth103MoneyPreservedImportShapes(source.artifact)
            : compileAuth103NativeImportShapes(source.artifact);
        if (auth103CompiledShapeCache.size >= 4) auth103CompiledShapeCache.clear();
        auth103CompiledShapeCache.set(cacheKey, expected);
      }
      source.assertCurrent();
      return applicationSchemaMatches(
        { applied: input.applied, shape: input.shape, shapeDigest: input.shapeDigest },
        count === 100 ? expected.prefixShape : expected.postShape,
      );
    } finally {
      source.dispose();
    }
  } catch {
    return false;
  }
}
