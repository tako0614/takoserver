import type { Row, Sql } from "../ports.ts";
import {
  RESOURCE_EXECUTION_EVIDENCE_FORMAT,
  type ResourceExecutionCommit,
  type ResourceExecutionEvidenceResponse,
} from "../resource-execution-evidence.ts";
import { integerColumn, recordValue, resourceAttestationFormRef, text } from "./stored-values.ts";
import { TakoformHostError } from "./types.ts";

export interface ResourceExecutionEvidenceStore {
  /**
   * One immutable snapshot page of Takoserver-owned Resource commit evidence.
   * The deletion attestation owns identity even after the live Resource row is
   * gone; a cursor binds all later pages to the first page's maximum sequence.
   */
  readResourceExecutionEvidence(input: {
    readonly tenantId: string;
    readonly resourceUid: string;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<ResourceExecutionEvidenceResponse | null>;
}

export function createResourceExecutionEvidenceStore(
  sql: Pick<Sql, "query">,
): ResourceExecutionEvidenceStore {
  return {
    async readResourceExecutionEvidence(input) {
      const identityRows = await sql.query(
        `SELECT space, api_version, kind, name, form_ref_json
         FROM tf_resource_deletion_attestations
         WHERE tenant_id = ? AND resource_uid = ?
         LIMIT 2`,
        [input.tenantId, input.resourceUid],
      );
      if (identityRows.length === 0) return null;
      if (identityRows.length !== 1 || !identityRows[0]) {
        throw new TakoformHostError("backend_unavailable", 503);
      }
      const identity = identityRows[0];
      const formRef = resourceAttestationFormRef(identity.form_ref_json);

      const boundRows = await sql.query(
        `SELECT MAX(sequence) AS snapshot_fence
         FROM tf_resource_execution_evidence
         WHERE tenant_id = ? AND resource_uid = ?`,
        [input.tenantId, input.resourceUid],
      );
      if (boundRows.length !== 1) throw new TakoformHostError("backend_unavailable", 503);
      const currentFenceValue = boundRows[0]?.snapshot_fence;
      const currentFence =
        currentFenceValue === null ? 0 : positiveIntegerColumn(currentFenceValue);
      const cursor = decodeResourceExecutionEvidenceCursor(input.cursor);
      if (
        cursor &&
        (cursor.organizationId !== input.tenantId ||
          cursor.resourceUid !== input.resourceUid ||
          cursor.snapshotFence > currentFence ||
          cursor.beforeSequence > cursor.snapshotFence ||
          cursor.beforeSequence < 1)
      ) {
        throw new TakoformHostError("invalid_argument", 400);
      }
      const snapshotFence = cursor?.snapshotFence ?? currentFence;
      const page = Math.min(Math.max(input.limit, 1), 200);
      const rows =
        snapshotFence === 0
          ? []
          : await sql.query(
              `SELECT sequence, operation_id, action, resource_generation,
                      resource_revision, committed_at
               FROM tf_resource_execution_evidence
               WHERE tenant_id = ? AND resource_uid = ?
                 AND sequence <= ?
                 ${cursor ? "AND sequence < ?" : ""}
               ORDER BY sequence DESC
               LIMIT ?`,
              [
                input.tenantId,
                input.resourceUid,
                snapshotFence,
                ...(cursor ? [cursor.beforeSequence] : []),
                page + 1,
              ],
            );
      const expectedFirstSequence = cursor ? cursor.beforeSequence - 1 : snapshotFence;
      if (expectedFirstSequence === 0) {
        if (rows.length !== 0) throw new TakoformHostError("backend_unavailable", 503);
      } else {
        if (rows.length === 0) throw new TakoformHostError("backend_unavailable", 503);
        for (const [index, row] of rows.entries()) {
          if (positiveIntegerColumn(row.sequence) !== expectedFirstSequence - index) {
            throw new TakoformHostError("backend_unavailable", 503);
          }
        }
        if (rows.length <= page && positiveIntegerColumn(rows.at(-1)?.sequence) !== 1) {
          throw new TakoformHostError("backend_unavailable", 503);
        }
      }
      const visible = rows.slice(0, page).map(resourceExecutionCommit);
      const last = visible[visible.length - 1];
      const firstActionRows =
        snapshotFence === 0
          ? []
          : await sql.query(
              `SELECT action
               FROM tf_resource_execution_evidence
               WHERE tenant_id = ? AND resource_uid = ? AND sequence = 1
               LIMIT 2`,
              [input.tenantId, input.resourceUid],
            );
      const firstAction = firstActionRows[0]?.action;
      if (
        (snapshotFence === 0 && firstActionRows.length !== 0) ||
        (snapshotFence > 0 &&
          (firstActionRows.length !== 1 ||
            (firstAction !== "create" && firstAction !== "update" && firstAction !== "delete")))
      ) {
        throw new TakoformHostError("backend_unavailable", 503);
      }
      const coverage = firstAction === "create" ? "complete" : "partial";
      return {
        executionEvidence: {
          format: RESOURCE_EXECUTION_EVIDENCE_FORMAT,
          organizationId: input.tenantId,
          resource: {
            uid: input.resourceUid,
            address: {
              space: text(identity.space),
              apiVersion: text(identity.api_version),
              kind: text(identity.kind),
              name: text(identity.name),
            },
            formRef,
          },
          coverage,
          snapshotFence,
          commits: visible,
        },
        ...(rows.length > page && last
          ? {
              cursor: encodeResourceExecutionEvidenceCursor({
                organizationId: input.tenantId,
                resourceUid: input.resourceUid,
                snapshotFence,
                beforeSequence: last.sequence,
              }),
            }
          : {}),
      };
    },
  };
}

function positiveIntegerColumn(value: unknown): number {
  const parsed = integerColumn(value);
  if (parsed < 1) throw new TakoformHostError("backend_unavailable", 503);
  return parsed;
}

function resourceExecutionCommit(row: Row): ResourceExecutionCommit {
  const action = text(row.action);
  if (action !== "create" && action !== "update" && action !== "delete") {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const committedAt = integerColumn(row.committed_at);
  const timestamp = new Date(committedAt);
  if (!Number.isFinite(timestamp.getTime())) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  return {
    sequence: positiveIntegerColumn(row.sequence),
    operationId: text(row.operation_id),
    action,
    outcome: "committed",
    resourceVersion: {
      generation: numericTextColumn(row.resource_generation),
      revision: numericTextColumn(row.resource_revision),
    },
    committedAt: timestamp.toISOString(),
  };
}

function numericTextColumn(value: unknown): string {
  const parsed = text(value);
  if (!/^[0-9]+$/u.test(parsed)) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  return parsed;
}

interface ResourceExecutionEvidenceCursor {
  readonly organizationId: string;
  readonly resourceUid: string;
  readonly snapshotFence: number;
  readonly beforeSequence: number;
}

function encodeResourceExecutionEvidenceCursor(cursor: ResourceExecutionEvidenceCursor): string {
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      kind: "takoserver.resource-execution-evidence-cursor/v1",
      organizationId: cursor.organizationId,
      resourceUid: cursor.resourceUid,
      snapshotFence: cursor.snapshotFence,
      beforeSequence: cursor.beforeSequence,
    }),
  );
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeResourceExecutionEvidenceCursor(
  value: string | undefined,
): ResourceExecutionEvidenceCursor | null {
  if (value === undefined) return null;
  if (value.length < 1 || value.length > 1_024 || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new TakoformHostError("invalid_argument", 400);
  }
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
    ) as unknown;
    if (
      !recordValue(parsed) ||
      JSON.stringify(Object.keys(parsed).sort()) !==
        JSON.stringify([
          "beforeSequence",
          "kind",
          "organizationId",
          "resourceUid",
          "snapshotFence",
        ]) ||
      parsed.kind !== "takoserver.resource-execution-evidence-cursor/v1" ||
      typeof parsed.organizationId !== "string" ||
      parsed.organizationId.length < 1 ||
      parsed.organizationId.length > 255 ||
      typeof parsed.resourceUid !== "string" ||
      parsed.resourceUid.length < 3 ||
      parsed.resourceUid.length > 128 ||
      typeof parsed.snapshotFence !== "number" ||
      !Number.isSafeInteger(parsed.snapshotFence) ||
      parsed.snapshotFence < 1 ||
      typeof parsed.beforeSequence !== "number" ||
      !Number.isSafeInteger(parsed.beforeSequence) ||
      parsed.beforeSequence < 2
    ) {
      throw new Error("invalid cursor");
    }
    return {
      organizationId: parsed.organizationId,
      resourceUid: parsed.resourceUid,
      snapshotFence: parsed.snapshotFence,
      beforeSequence: parsed.beforeSequence,
    };
  } catch {
    throw new TakoformHostError("invalid_argument", 400);
  }
}
