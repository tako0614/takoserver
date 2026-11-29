export const V2_QUEUE_ID_PREFIX = "takoform-v2-queue:";
const RESOURCE_UID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** A private physical namespace, pinned only to the accepted Resource UID. */
export function v2QueueId(queueUid: string): string {
  if (!RESOURCE_UID.test(queueUid)) {
    throw new TypeError("Queue Resource UID is invalid");
  }
  return `${V2_QUEUE_ID_PREFIX}${queueUid}`;
}

export function isV2QueueId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(V2_QUEUE_ID_PREFIX) &&
    RESOURCE_UID.test(value.slice(V2_QUEUE_ID_PREFIX.length))
  );
}
