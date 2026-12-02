const DB_NOW_MS =
  "(CAST(strftime('%s', 'now') AS INTEGER) * 1000 + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER))";

export interface V2QueueOperationClaim {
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
  readonly action: string;
  readonly generation: number;
  readonly specJson: string;
}

/**
 * SQL predicate shared by v2 Queue lifecycle writes and retirement. A JS pre-read is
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

export function v2QueueOperationClaimParams(claim: V2QueueOperationClaim): (string | number)[] {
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
