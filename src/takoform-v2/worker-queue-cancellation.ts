import type { Sql, SqlAccess } from "../ports.ts";
import {
  V2_QUEUE_CLAIM_SQL,
  type V2QueueClaim,
  v2QueueClaimParams,
} from "./forms/queue-operation-claim.ts";

const DB_NOW_MS =
  "(CAST(strftime('%s', 'now') AS INTEGER) * 1000 + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER))";

const REFUSE_PRE_SEND_BATCH = `UPDATE queue_v2_batch_executions SET state = 'pre_effect_refused'
  WHERE state IN ('reserved','registered')`;

const REFUND_PRE_SEND_LEASE = `UPDATE selfhost_queue_messages
  SET visible_at_ms = ${DB_NOW_MS},
      deliveries = CASE WHEN deliveries > 0 THEN deliveries - 1 ELSE 0 END,
      lease_token = NULL, lease_expires_at_ms = NULL,
      lease_consumer_id = NULL, lease_generation = NULL,
      lease_max_retries = NULL, lease_retry_delay_seconds = NULL,
      lease_dead_letter_queue_id = NULL,
      lease_dead_letter_delivery_delay_seconds = NULL,
      lease_dead_letter_retention_seconds = NULL`;

const REFUSED_EXECUTION_LEASE = `execution.state = 'pre_effect_refused'
  AND execution.queue_id = selfhost_queue_messages.queue_id
  AND execution.consumer_uid = selfhost_queue_messages.lease_consumer_id
  AND execution.consumer_generation = selfhost_queue_messages.lease_generation
  AND execution.lease_token = selfhost_queue_messages.lease_token`;

/** Pre-send only; a sent or retired execution cannot be canceled by a clock. */
export async function cancelV2QueueBatchBeforeSend(
  sql: Sql,
  input: {
    readonly batchId: string;
    readonly reservationToken: string;
  },
): Promise<boolean> {
  const batchId = input.batchId;
  const reservationToken = input.reservationToken;
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(batchId) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(reservationToken)
  )
    return false;
  try {
    await sql.batch([
      {
        sql: `${REFUSE_PRE_SEND_BATCH} AND batch_id = ? AND reservation_token = ?`,
        params: [batchId, reservationToken],
      },
      {
        sql: `${REFUND_PRE_SEND_LEASE}
          WHERE EXISTS (SELECT 1 FROM queue_v2_batch_executions execution
            WHERE execution.batch_id = ? AND execution.reservation_token = ?
              AND ${REFUSED_EXECUTION_LEASE})`,
        params: [batchId, reservationToken],
      },
    ]);
  } catch {
    /* Reopen the exact pre-send cancellation after a lost SQL ACK. */
  }
  const rows = await sql.query(
    `SELECT state FROM queue_v2_batch_executions
     WHERE batch_id = ? AND reservation_token = ? LIMIT 2`,
    [batchId, reservationToken],
  );
  return rows.length === 1 && rows[0]?.state === "pre_effect_refused";
}

/**
 * A busy Consumer cannot authorize an older batch. Refuse pre-send work and
 * refund one bounded page, including leases a previous Operation left after
 * refusal. Both writes require the current Operation lease independently.
 */
export async function cancelV2QueueConsumerBatchesBeforeSend(
  sql: Pick<SqlAccess, "run">,
  claim: V2QueueClaim,
): Promise<number> {
  await sql.run(`${REFUSE_PRE_SEND_BATCH} AND consumer_uid = ? AND ${V2_QUEUE_CLAIM_SQL}`, [
    claim.resourceUid,
    ...v2QueueClaimParams(claim),
  ]);
  const refunded = await sql.run(
    `${REFUND_PRE_SEND_LEASE}
     WHERE rowid IN (SELECT selfhost_queue_messages.rowid FROM selfhost_queue_messages
       JOIN queue_v2_batch_executions execution ON ${REFUSED_EXECUTION_LEASE}
       WHERE execution.consumer_uid = ? ORDER BY selfhost_queue_messages.rowid LIMIT 64)
       AND ${V2_QUEUE_CLAIM_SQL}`,
    [claim.resourceUid, ...v2QueueClaimParams(claim)],
  );
  return refunded.changes;
}

/** An expired reservation releases capacity only before send authorization. */
export async function refuseExpiredV2QueueBatchReservations(
  sql: Pick<SqlAccess, "run">,
  consumerUid: string,
): Promise<void> {
  await sql.run(
    `${REFUSE_PRE_SEND_BATCH} AND consumer_uid = ? AND reservation_until_ms <= ${DB_NOW_MS}`,
    [consumerUid],
  );
}
