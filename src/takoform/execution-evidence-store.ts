import { canonicalJson } from "../json.ts";
import type { Row, Sql, SqlParam, SqlStatement } from "../ports.ts";
import {
  RESOURCE_EXECUTION_EVIDENCE_FORMAT,
  type ResourceExecutionCommit,
  type ResourceExecutionEvidenceResponse,
} from "../resource-execution-evidence.ts";
import type { TakoformStoredRelation } from "./relations.ts";
import {
  exactResourceDigests,
  integerColumn,
  recordValue,
  resourceAttestationFormRef,
  text,
} from "./stored-values.ts";
import { type ResourceAddress, TakoformHostError, type TakoformStoredResource } from "./types.ts";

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

/** Logical Resource facts used by the evidence statement planner. */
interface ResourceExecutionEvidenceMutation {
  readonly kind: "write" | "delete";
  readonly resourceUid: string;
  readonly address: ResourceAddress;
  readonly expectedRevision: string | null;
  readonly resource?: TakoformStoredResource;
  readonly relations?: readonly TakoformStoredRelation[];
  readonly preserveClaims?: true;
}

/**
 * The public execution ledger is derived only from the logical commit input.
 * It never accepts a caller-supplied evidence object and never copies opaque
 * provider receipt/effect data into its durable or public shape.
 */
export function resourceExecutionEvidenceSql(input: {
  readonly tenantId: string;
  readonly operationId: string;
  readonly mutation: ResourceExecutionEvidenceMutation;
  readonly committedAt: number;
  readonly fenceDeleteRevision: boolean;
}): {
  readonly fence: string;
  readonly fenceParams: readonly SqlParam[];
  readonly statements: readonly SqlStatement[];
} {
  const { mutation } = input;
  const identityNoOp =
    mutation.kind === "write" &&
    mutation.preserveClaims === true &&
    mutation.expectedRevision !== null &&
    mutation.resource?.metadata.revision === mutation.expectedRevision;
  const identity = resourceExecutionAttestationFence(input.tenantId, mutation);
  const predecessor = resourceExecutionPredecessorFence(
    input.tenantId,
    mutation,
    identityNoOp,
    input.fenceDeleteRevision,
  );
  if (identityNoOp) {
    // A successful identity-preserving apply is useful replay evidence, but it
    // did not commit a new Resource version and must not advance this ledger.
    // It still must not borrow an operation id that already proves a different
    // committed mutation: the absence of a new row is not permission to bypass
    // the ledger's tenant-scoped operation identity.
    return {
      fence: `(${identity.sql}) AND (${predecessor.sql}) AND NOT EXISTS (
          SELECT 1 FROM tf_resource_execution_evidence
          WHERE tenant_id = ? AND operation_id = ?
        ) AND NOT EXISTS (
          SELECT 1 FROM tf_operations WHERE id = ?
        )`,
      fenceParams: [
        ...identity.params,
        ...predecessor.params,
        input.tenantId,
        input.operationId,
        input.operationId,
      ],
      statements: [],
    };
  }
  const action =
    mutation.kind === "delete"
      ? ("delete" as const)
      : mutation.expectedRevision === null
        ? ("create" as const)
        : ("update" as const);
  const fence = `(${identity.sql}) AND NOT EXISTS (
    SELECT 1 FROM tf_resource_execution_evidence
    WHERE tenant_id = ? AND operation_id = ?
  ) AND NOT EXISTS (
    SELECT 1 FROM tf_operations WHERE id = ?
  ) AND (${predecessor.sql})`;
  const fenceParams: readonly SqlParam[] = [
    ...identity.params,
    input.tenantId,
    input.operationId,
    input.operationId,
    ...predecessor.params,
  ];
  const nextSequence = `(
    SELECT COALESCE(MAX(previous.sequence), 0) + 1
    FROM tf_resource_execution_evidence AS previous
    WHERE previous.tenant_id = ? AND previous.resource_uid = ?
  )`;
  const notRecorded = `NOT EXISTS (
    SELECT 1 FROM tf_resource_execution_evidence
    WHERE tenant_id = ? AND operation_id = ?
  ) AND NOT EXISTS (
    SELECT 1 FROM tf_operations WHERE id = ?
  )`;
  if (mutation.kind === "write") {
    const resource = mutation.resource;
    if (!resource) throw new TypeError("write commit requires a resource");
    return {
      fence,
      fenceParams,
      statements: [
        {
          sql: `INSERT INTO tf_resource_execution_evidence
                  (tenant_id, resource_uid, operation_id, sequence, action,
                   resource_generation, resource_revision, committed_at)
                SELECT ?, ?, ?, ${nextSequence}, ?, ?, ?, ?
                WHERE ${notRecorded}`,
          params: [
            input.tenantId,
            mutation.resourceUid,
            input.operationId,
            input.tenantId,
            mutation.resourceUid,
            action,
            resource.metadata.generation,
            resource.metadata.revision,
            input.committedAt,
            input.tenantId,
            input.operationId,
            input.operationId,
          ],
        },
      ],
    };
  }
  return {
    fence,
    fenceParams,
    statements: [
      {
        // Read the exact incarnation immediately before its DELETE statement.
        // The enclosing Resource fence and this SELECT are one serialized
        // batch, so the version cannot be substituted between proof and delete.
        sql: `INSERT INTO tf_resource_execution_evidence
                (tenant_id, resource_uid, operation_id, sequence, action,
                 resource_generation, resource_revision, committed_at)
              SELECT ?, ?, ?, ${nextSequence}, 'delete', resource.generation,
                     resource.revision, ?
              FROM tf_resources AS resource
              WHERE resource.tenant_id = ? AND resource.space = ?
                AND resource.api_version = ? AND resource.kind = ? AND resource.name = ?
                AND resource.uid = ? AND ${notRecorded}`,
        params: [
          input.tenantId,
          mutation.resourceUid,
          input.operationId,
          input.tenantId,
          mutation.resourceUid,
          input.committedAt,
          input.tenantId,
          mutation.address.space,
          mutation.address.apiVersion,
          mutation.address.kind,
          mutation.address.name,
          mutation.resourceUid,
          input.tenantId,
          input.operationId,
          input.operationId,
        ],
      },
    ],
  };
}

export function resourceExecutionEvidenceGuardStatement(
  token: string,
  evidence: {
    readonly fence: string;
    readonly fenceParams: readonly SqlParam[];
  },
): SqlStatement {
  const params: readonly SqlParam[] = [token, ...evidence.fenceParams];
  // D1 accepts at most 100 bound values per prepared statement. Keep this
  // proof in its own guard statement so declared Resource claims cannot consume
  // its headroom in the main commit guard.
  if (params.length > 100) throw new TypeError("resource execution evidence fence is too large");
  return {
    sql: `INSERT INTO tf_operation_commit_guards (token, valid)
          SELECT ?, CASE WHEN ${evidence.fence} THEN 1 ELSE 0 END`,
    params,
  };
}

function resourceExecutionAttestationFence(
  tenantId: string,
  mutation: ResourceExecutionEvidenceMutation,
): { readonly sql: string; readonly params: readonly SqlParam[] } {
  const address = mutation.address;
  const resource = mutation.kind === "write" ? mutation.resource : undefined;
  return {
    sql: `EXISTS (
      SELECT 1 FROM tf_resource_deletion_attestations AS attestation
      WHERE attestation.tenant_id = ? AND attestation.resource_uid = ?
        AND attestation.space = ? AND attestation.api_version = ?
        AND attestation.kind = ? AND attestation.name = ?
        ${resource ? "AND attestation.form_ref_json = ?" : ""}
    )`,
    params: [
      tenantId,
      mutation.resourceUid,
      address.space,
      address.apiVersion,
      address.kind,
      address.name,
      ...(resource ? [canonicalJson(resource.form.formRef)] : []),
    ],
  };
}

function resourceExecutionPredecessorFence(
  tenantId: string,
  mutation: ResourceExecutionEvidenceMutation,
  identityNoOp: boolean,
  fenceDeleteRevision: boolean,
): { readonly sql: string; readonly params: readonly SqlParam[] } {
  const address = mutation.address;
  if (mutation.kind === "write" && mutation.expectedRevision === null) {
    const resource = mutation.resource;
    if (!resource) throw new TypeError("write commit requires a resource");
    return {
      sql: `EXISTS (
          SELECT 1 FROM tf_resource_deletion_attestations AS attestation
          WHERE attestation.tenant_id = ? AND attestation.resource_uid = ?
            AND attestation.space = ? AND attestation.api_version = ?
            AND attestation.kind = ? AND attestation.name = ?
            AND attestation.state = 'live' AND attestation.form_ref_json = ?
        ) AND NOT EXISTS (
          SELECT 1 FROM tf_resources AS current
          WHERE current.tenant_id = ? AND current.space = ?
            AND current.api_version = ? AND current.kind = ? AND current.name = ?
        )`,
      params: [
        tenantId,
        mutation.resourceUid,
        address.space,
        address.apiVersion,
        address.kind,
        address.name,
        canonicalJson(resource.form.formRef),
        tenantId,
        address.space,
        address.apiVersion,
        address.kind,
        address.name,
      ],
    };
  }

  const resource = mutation.kind === "write" ? mutation.resource : undefined;
  const exactContent =
    identityNoOp && resource
      ? (() => {
          const [packageDigest, implementationDigest] = exactResourceDigests(resource);
          return {
            sql: `AND current.resource_json = ? AND current.relations_json = ?
                    AND current.package_digest IS ? AND current.implementation_digest IS ?`,
            params: [
              JSON.stringify(resource),
              JSON.stringify(mutation.relations ?? []),
              packageDigest,
              implementationDigest,
            ] as readonly SqlParam[],
          };
        })()
      : { sql: "", params: [] as readonly SqlParam[] };
  const state = mutation.kind === "delete" ? "IN ('live', 'pending')" : "= 'live'";
  const revisionFence =
    mutation.kind === "delete" && !fenceDeleteRevision
      ? { sql: "", params: [] as readonly SqlParam[] }
      : {
          sql: "AND current.revision = ?",
          params: [mutation.expectedRevision ?? ""] as readonly SqlParam[],
        };
  return {
    sql: `EXISTS (
      SELECT 1
      FROM tf_resources AS current
      INNER JOIN tf_resource_deletion_attestations AS attestation
        ON attestation.tenant_id = current.tenant_id
       AND attestation.resource_uid = current.uid
      WHERE current.tenant_id = ? AND current.space = ?
        AND current.api_version = ? AND current.kind = ? AND current.name = ?
        AND current.uid = ? ${revisionFence.sql}
        AND attestation.space = current.space
        AND attestation.api_version = current.api_version
        AND attestation.kind = current.kind AND attestation.name = current.name
        AND attestation.state ${state}
        AND json_extract(current.resource_json, '$.apiVersion') = current.api_version
        AND json_extract(current.resource_json, '$.kind') = current.kind
        AND json_extract(current.resource_json, '$.metadata.space') = current.space
        AND json_extract(current.resource_json, '$.metadata.name') = current.name
        AND json_extract(current.resource_json, '$.metadata.uid') = current.uid
        AND json_extract(current.resource_json, '$.metadata.generation') = current.generation
        AND json_extract(current.resource_json, '$.metadata.revision') = current.revision
        AND json_extract(current.resource_json, '$.form.formRef.apiVersion') =
            json_extract(attestation.form_ref_json, '$.apiVersion')
        AND json_extract(current.resource_json, '$.form.formRef.kind') =
            json_extract(attestation.form_ref_json, '$.kind')
        AND json_extract(current.resource_json, '$.form.formRef.definitionVersion') =
            json_extract(attestation.form_ref_json, '$.definitionVersion')
        AND json_extract(current.resource_json, '$.form.formRef.schemaDigest') =
            json_extract(attestation.form_ref_json, '$.schemaDigest')
        ${resource ? "AND attestation.form_ref_json = ?" : ""}
        ${exactContent.sql}
    )`,
    params: [
      tenantId,
      address.space,
      address.apiVersion,
      address.kind,
      address.name,
      mutation.resourceUid,
      ...revisionFence.params,
      ...(resource ? [canonicalJson(resource.form.formRef)] : []),
      ...exactContent.params,
    ],
  };
}
