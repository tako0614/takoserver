import { canonicalJson } from "../../json.ts";
import type { Sql } from "../../ports.ts";
import {
  V2_QUEUE_CLAIM_SQL,
  type V2QueueOperationClaim,
  v2QueueOperationClaimParams,
} from "../../queue-v2-operation-claim.ts";
import type { V2Execution } from "../types.ts";

export { V2_QUEUE_CLAIM_SQL } from "../../queue-v2-operation-claim.ts";

export interface V2QueueClaim extends V2QueueOperationClaim {
  readonly action: V2Execution["action"];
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

export const v2QueueClaimParams: (claim: V2QueueClaim) => (string | number)[] =
  v2QueueOperationClaimParams;

export async function ownsV2QueueClaim(sql: Sql, claim: V2QueueClaim): Promise<boolean> {
  const rows = await sql.query(`SELECT 1 WHERE ${V2_QUEUE_CLAIM_SQL}`, v2QueueClaimParams(claim));
  return rows.length === 1;
}
