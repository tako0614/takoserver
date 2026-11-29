import { canonicalJson } from "../../json.ts";
import type { Sql } from "../../ports.ts";
import type { V2Execution } from "../types.ts";

const DB_NOW_MS =
  "(CAST(strftime('%s', 'now') AS INTEGER) * 1000 + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER))";

export interface V2QueueClaim {
  readonly operationId: string;
  readonly leaseToken: string;
  readonly resourceUid: string;
  readonly principal: string;
  readonly form: string;
  readonly space: string;
  readonly name: string;
  readonly backendId: string;
  readonly targetKey: string;
  readonly backendKey: string;
  readonly action: V2Execution["action"];
  readonly generation: number;
  readonly specJson: string;
}

export function snapshotV2QueueClaim(execution: V2Execution): V2QueueClaim {
  return {
    operationId: execution.operationId,
    leaseToken: execution.leaseToken,
    resourceUid: execution.resourceUid,
    principal: execution.principal,
    form: execution.form,
    space: execution.space,
    name: execution.name,
    backendId: execution.backendId,
    targetKey: execution.targetKey,
    backendKey: execution.backendKey,
    action: execution.action,
    generation: execution.generation,
    specJson: canonicalJson(execution.spec),
  };
}

/**
 * SQL predicate embedded in each v2 Queue lifecycle write. A JS pre-read is
 * insufficient: the DB clock and accepted spec/lease are rechecked by the
 * same statement that mutates messages or consumer custody.
 */
export const V2_QUEUE_CLAIM_SQL = `EXISTS (
  SELECT 1 FROM tf_v2_operations op
  JOIN tf_v2_resources resource ON resource.uid = op.resource_uid
  WHERE op.id = ? AND op.lease_token = ? AND op.resource_uid = ?
    AND op.principal = ? AND op.backend_id = ? AND op.target_key = ?
    AND op.backend_key = ? AND op.action = ? AND op.generation = ?
    AND op.accepted_spec_json = ? AND op.status = 'reconciling'
    AND op.dispatch_possible = 1 AND op.lease_until_ms > ${DB_NOW_MS}
    AND resource.uid = ? AND resource.principal = ? AND resource.form_url = ?
    AND resource.space = ? AND resource.name = ?
    AND resource.backend_id = ? AND resource.target_key = ?
    AND resource.generation = op.generation AND resource.spec_json = op.accepted_spec_json
    AND resource.last_operation = op.id AND resource.busy_operation = op.id
    AND resource.deleted_at IS NULL
)`;

export function v2QueueClaimParams(claim: V2QueueClaim): (string | number)[] {
  return [
    claim.operationId,
    claim.leaseToken,
    claim.resourceUid,
    claim.principal,
    claim.backendId,
    claim.targetKey,
    claim.backendKey,
    claim.action,
    claim.generation,
    claim.specJson,
    claim.resourceUid,
    claim.principal,
    claim.form,
    claim.space,
    claim.name,
    claim.backendId,
    claim.targetKey,
  ];
}

export async function ownsV2QueueClaim(sql: Sql, claim: V2QueueClaim): Promise<boolean> {
  const rows = await sql.query(`SELECT 1 WHERE ${V2_QUEUE_CLAIM_SQL}`, v2QueueClaimParams(claim));
  return rows.length === 1;
}
