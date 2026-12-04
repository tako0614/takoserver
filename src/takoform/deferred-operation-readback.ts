import type { Row, Sql } from "../ports.ts";
import {
  type AcceptedAuthoritySummary,
  assertAcceptedAuthorityRecord,
  parseAcceptedAuthority,
} from "./accepted-authority.ts";
import { text } from "./stored-values.ts";
import type { TakoformV1Alpha3FormRef } from "./types.ts";

export const DEFERRED_OPERATION_TABLE = "tf_deferred_operations_selection_v1";
export const LEGACY_DEFERRED_OPERATION_TABLE = "tf_deferred_operations";

const ACTIVE_DEFERRED_OPERATION = "phase IN ('pending', 'committing') OR expires_at > ?";

export type DeferredOperationPhase =
  | "pending"
  | "committing"
  | "succeeded"
  | "failed"
  | "cancelled";

/**
 * A resumable Host mutation. Only portable desired-state bytes and the closed
 * lifecycle headers are retained; authentication, cookies, probe headers, and
 * resolved service credentials never cross this storage boundary.
 */
export interface DeferredOperationRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly principalId: string;
  readonly operation: "apply" | "import" | "delete";
  readonly phase: DeferredOperationPhase;
  readonly requestPath: string;
  readonly requestQuery: string;
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly requestBody?: string;
  readonly fingerprint: string;
  readonly replayKey: string;
  readonly target: {
    readonly space: string;
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly formRef: TakoformV1Alpha3FormRef;
  };
  /** Closed authority accepted with a future deferred apply; absent only on legacy rows. */
  readonly acceptedAuthority?: AcceptedAuthoritySummary;
  readonly acceptedUid?: string;
  readonly acceptedGeneration?: string;
  readonly acceptedRevision?: string;
  readonly resourceUid: string;
  readonly workerEndpointOriginReservationId?: string;
  readonly pollsRemaining: number;
  readonly leaseToken?: string;
  readonly leaseUntil?: number;
  readonly terminalJson?: string;
  readonly committedUid?: string;
  readonly createdAt: string;
}

export function createDeferredOperationReadback(sql: Sql, now: () => number) {
  const readDeferredBy = async (
    lookup: { replayKey: string } | { tenantId: string; principalId: string; id: string },
  ): Promise<DeferredOperationRecord | null> => {
    const [predicate, parameters] =
      "replayKey" in lookup
        ? (["replay_key = ?", [lookup.replayKey]] as const)
        : ([
            "tenant_id = ? AND principal_id = ? AND id = ?",
            [lookup.tenantId, lookup.principalId, lookup.id],
          ] as const);
    const current = await sql.query(
      `SELECT * FROM ${DEFERRED_OPERATION_TABLE}
       WHERE ${predicate} AND (${ACTIVE_DEFERRED_OPERATION}) LIMIT 2`,
      [...parameters, now()],
    );
    const selected = decodeSelectedDeferredOperation(current);
    if (selected) return selected;
    const legacy = await sql.query(
      `SELECT * FROM ${LEGACY_DEFERRED_OPERATION_TABLE} WHERE ${predicate} LIMIT 2`,
      parameters,
    );
    if (legacy.length > 1) throw new Error("legacy_deferred_operation_ambiguous");
    return legacy[0] ? decodeDeferredOperation(legacy[0]) : null;
  };

  return {
    async readDeferredOperation(tenantId: string, principalId: string, id: string) {
      return await readDeferredBy({ tenantId, principalId, id });
    },

    async deferredOperationExists(id: string) {
      const rows = await sql.query(
        `SELECT 1 AS found FROM ${DEFERRED_OPERATION_TABLE}
         WHERE id = ? AND (${ACTIVE_DEFERRED_OPERATION})
         UNION ALL
         SELECT 1 AS found FROM ${LEGACY_DEFERRED_OPERATION_TABLE} WHERE id = ?
         LIMIT 2`,
        [id, now(), id],
      );
      return rows.length > 0;
    },

    async readDeferredOperationByReplay(replayKey: string) {
      return await readDeferredBy({ replayKey });
    },

    queryDeferredOperationAfterInsert(record: Pick<DeferredOperationRecord, "replayKey">) {
      return sql.query(`SELECT * FROM ${DEFERRED_OPERATION_TABLE} WHERE replay_key = ? LIMIT 2`, [
        record.replayKey,
      ]);
    },
  };
}

export function decodeSelectedDeferredOperation(
  rows: readonly Row[],
): DeferredOperationRecord | null {
  if (rows.length > 1) throw new Error("deferred_operation_ambiguous");
  return rows[0] ? decodeDeferredOperation(rows[0]) : null;
}

export function decodeDeferredOperation(row: Row): DeferredOperationRecord {
  const headers = JSON.parse(text(row.request_headers_json)) as unknown;
  const formRef = JSON.parse(text(row.target_form_ref_json)) as unknown;
  if (
    typeof headers !== "object" ||
    headers === null ||
    Array.isArray(headers) ||
    typeof formRef !== "object" ||
    formRef === null ||
    Array.isArray(formRef)
  ) {
    throw new TypeError("invalid stored deferred operation");
  }
  const phase = text(row.phase);
  if (!isDeferredPhase(phase)) throw new TypeError("invalid stored deferred operation phase");
  const operation = text(row.operation);
  if (operation !== "apply" && operation !== "import" && operation !== "delete") {
    throw new TypeError("invalid stored deferred operation kind");
  }
  const acceptedAuthority =
    typeof row.accepted_authority_json === "string"
      ? parseAcceptedAuthority(row.accepted_authority_json)
      : undefined;
  const acceptedUid = typeof row.accepted_uid === "string" ? row.accepted_uid : undefined;
  if (acceptedAuthority) {
    assertAcceptedAuthorityRecord({
      summary: acceptedAuthority,
      operation,
      formRef: formRef as unknown as TakoformV1Alpha3FormRef,
      ...(acceptedUid !== undefined ? { acceptedUid } : {}),
    });
  }
  return {
    id: text(row.id),
    tenantId: text(row.tenant_id),
    principalId: text(row.principal_id),
    operation,
    phase,
    requestPath: text(row.request_path),
    requestQuery: text(row.request_query),
    requestHeaders: headers as Readonly<Record<string, string>>,
    ...(typeof row.request_body_json === "string" ? { requestBody: row.request_body_json } : {}),
    fingerprint: text(row.fingerprint),
    replayKey: text(row.replay_key),
    target: {
      space: text(row.target_space),
      apiVersion: text(row.target_api_version),
      kind: text(row.target_kind),
      name: text(row.target_name),
      formRef: formRef as unknown as TakoformV1Alpha3FormRef,
    },
    ...(acceptedAuthority ? { acceptedAuthority } : {}),
    ...(acceptedUid !== undefined ? { acceptedUid } : {}),
    ...(typeof row.accepted_generation === "string"
      ? { acceptedGeneration: row.accepted_generation }
      : {}),
    ...(typeof row.accepted_revision === "string"
      ? { acceptedRevision: row.accepted_revision }
      : {}),
    resourceUid: text(row.resource_uid),
    ...(typeof row.worker_endpoint_origin_reservation_id === "string"
      ? { workerEndpointOriginReservationId: row.worker_endpoint_origin_reservation_id }
      : {}),
    pollsRemaining: Number(row.polls_remaining),
    ...(typeof row.lease_token === "string" ? { leaseToken: row.lease_token } : {}),
    ...(typeof row.lease_until === "number" ? { leaseUntil: row.lease_until } : {}),
    ...(typeof row.terminal_json === "string" ? { terminalJson: row.terminal_json } : {}),
    ...(typeof row.committed_uid === "string" ? { committedUid: row.committed_uid } : {}),
    createdAt: text(row.created_at),
  };
}

function isDeferredPhase(value: string): value is DeferredOperationPhase {
  return ["pending", "committing", "succeeded", "failed", "cancelled"].includes(value);
}
