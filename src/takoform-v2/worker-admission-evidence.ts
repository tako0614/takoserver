import { canonicalJson } from "../json.ts";
import type { JsonObject, Row, Sql, SqlParam } from "../ports.ts";
import {
  TakoformV2Error,
  type V2AdmissionPredicate,
  type V2ReferenceRequirement,
} from "./types.ts";

export type WorkerAdmissionEvidence = {
  readonly table: string;
  readonly key: readonly string[];
  readonly rows: Row[];
};

export const busy = () => new TakoformV2Error("resource_busy", 409);

export const readOneAdmissionRow = async (
  sql: Pick<Sql, "query">,
  query: string,
  params: readonly SqlParam[],
): Promise<Row> => {
  const rows = await sql.query(query, params);
  if (rows.length !== 1 || !rows[0]) throw busy();
  return rows[0];
};
export const isSettledAdmissionResource = (resource: Row, operation: Row): boolean =>
  resource.deleted_at === null &&
  resource.phase === "idle" &&
  resource.busy_operation === null &&
  resource.generation === resource.observed_generation &&
  resource.last_operation === operation.id &&
  operation.resource_uid === resource.uid &&
  operation.principal === resource.principal &&
  operation.backend_id === resource.backend_id &&
  operation.target_key === resource.target_key &&
  operation.generation === resource.generation &&
  operation.action !== "delete" &&
  operation.status === "succeeded" &&
  operation.effect === "complete" &&
  operation.accepted_spec_json === resource.spec_json;

export function exactAdmissionRows(evidence: WorkerAdmissionEvidence): V2AdmissionPredicate {
  const columns = Object.keys(evidence.rows[0] ?? {});
  if (
    !/^[a-z_][a-z_0-9]*$/u.test(evidence.table) ||
    evidence.key.some((column) => !columns.includes(column)) ||
    columns.some((column) => !/^[a-z_][a-z_0-9]*$/u.test(column))
  )
    throw busy();
  if (evidence.rows.length === 0) return { sql: "1", params: [] };
  // A left-deep AND over every captured column exceeds D1's expression depth
  // in the Host INSERT. Row-value IS retains exact null-safe column equality.
  const actual = columns.map((column) => `actual."${column}"`);
  const expected = columns.map((column) => `json_extract(expected.value, '$."${column}"')`);
  const compare =
    columns.length === 1
      ? `${actual[0]} IS ${expected[0]}`
      : `(${actual.join(", ")}) IS (${expected.join(", ")})`;
  const keys = evidence.key
    .map((column) => `actual."${column}" = json_extract(expected.value, '$."${column}"')`)
    .join(" AND ");
  return {
    sql: `NOT EXISTS (SELECT 1 FROM json_each(?) expected WHERE NOT EXISTS
      (SELECT 1 FROM ${evidence.table} actual WHERE ${keys} AND ${compare}))`,
    params: [JSON.stringify(evidence.rows)],
  };
}

/** Capture one Actor or Workflow admission's exact Core evidence. */
export function createWorkerAdmissionEvidence(
  sql: Pick<Sql, "query">,
  input: {
    readonly principal: string;
    readonly space: string;
    readonly targetKey: string;
  },
) {
  const evidence = new Map<string, WorkerAdmissionEvidence>();
  const add = (table: string, key: readonly string[], row: Row) => {
    const current = evidence.get(table) ?? { table, key, rows: [] };
    const id = key.map((column) => String(row[column])).join("\0");
    const existing = current.rows.find(
      (item) => key.map((column) => String(item[column])).join("\0") === id,
    );
    if (existing && canonicalJson(existing as JsonObject) !== canonicalJson(row as JsonObject))
      throw busy();
    if (!existing) current.rows.push(row);
    evidence.set(table, current);
  };
  const resource = async (uid: string, form: string): Promise<Row> => {
    const row = await readOneAdmissionRow(sql, "SELECT * FROM tf_v2_resources WHERE uid = ?", [
      uid,
    ]);
    if (
      row.form_url !== form ||
      row.principal !== input.principal ||
      row.space !== input.space ||
      row.target_key !== input.targetKey ||
      row.deleted_at !== null
    )
      throw busy();
    add("tf_v2_resources", ["uid"], row);
    return row;
  };
  const operation = async (id: string): Promise<Row> => {
    const row = await readOneAdmissionRow(sql, "SELECT * FROM tf_v2_operations WHERE id = ?", [id]);
    add("tf_v2_operations", ["id"], row);
    return row;
  };
  const references = async (
    operationId: string,
    referrerUid: string,
    expected: readonly V2ReferenceRequirement[],
  ): Promise<void> => {
    const set = await readOneAdmissionRow(
      sql,
      "SELECT * FROM tf_v2_operation_reference_sets WHERE operation_id = ?",
      [operationId],
    );
    if (set.sealed !== 1) throw busy();
    add("tf_v2_operation_reference_sets", ["operation_id"], set);
    const actual = await sql.query(
      "SELECT * FROM tf_v2_operation_references WHERE operation_id = ? ORDER BY target_uid",
      [operationId],
    );
    if (actual.length !== expected.length) throw busy();
    for (const requirement of expected) {
      const row = actual.find((candidate) => candidate.target_uid === requirement.resourceUid);
      const path = requirement.targetSpecMatch
        ? `$.${requirement.targetSpecMatch.path.join(".")}`
        : null;
      if (
        !row ||
        row.form_url !== requirement.formUrl ||
        row.readiness !== requirement.readiness ||
        row.target_spec_path !== path ||
        row.target_spec_equals !== (requirement.targetSpecMatch?.equals ?? null)
      )
        throw busy();
      add("tf_v2_operation_references", ["operation_id", "target_uid"], row);
      const edge = await readOneAdmissionRow(
        sql,
        "SELECT * FROM tf_v2_resource_references WHERE target_uid = ? AND referrer_uid = ?",
        [requirement.resourceUid, referrerUid],
      );
      add("tf_v2_resource_references", ["target_uid", "referrer_uid"], edge);
    }
  };

  const snapshot = () =>
    [...evidence.values()].map((item) => ({
      ...item,
      rows: [...item.rows].sort((a, b) =>
        item.key
          .map((column) => String(a[column]))
          .join("\0")
          .localeCompare(item.key.map((column) => String(b[column])).join("\0")),
      ),
    }));
  return { add, resource, operation, references, snapshot };
}
