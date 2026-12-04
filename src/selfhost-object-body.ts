/** Private ObjectBucket body limits, streaming and errors shared by storage and transport. */
export const MAX_SELFHOST_OBJECT_BYTES = 5_368_709_120;
const OBJECT_FRAME_HEADER_BYTES = 4;
/** Each positive frame carries at least one payload byte; add one EOF marker. */
export const MAX_SELFHOST_OBJECT_BODY_WIRE_BYTES =
  MAX_SELFHOST_OBJECT_BYTES * (1 + OBJECT_FRAME_HEADER_BYTES) + OBJECT_FRAME_HEADER_BYTES;

export type SelfhostObjectErrorCode =
  | "invalid_key"
  | "invalid_body"
  | "value_too_large"
  | "precondition_failed"
  | "range_not_satisfiable"
  | "invalid_cursor"
  | "invalid_part"
  | "upload_not_found"
  | "backend_unavailable";

export class SelfhostObjectError extends Error {
  constructor(readonly code: SelfhostObjectErrorCode) {
    super(code);
    this.name = "SelfhostObjectError";
  }
}

/** Internal stage consumer: await the sink before pulling another byte chunk. */
export async function consumeSelfhostObjectBody(
  body: ReadableStream<Uint8Array>,
  options: {
    readonly maximum: number;
    readonly contentLength?: number | undefined;
    readonly overflow: "value_too_large" | "invalid_body";
  },
  write: (chunk: Uint8Array) => Promise<void>,
): Promise<number> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let received = 0;
  try {
    if (
      Object.hasOwn(options, "contentLength") &&
      (!Number.isSafeInteger(options.contentLength) || (options.contentLength as number) < 0)
    ) {
      throw new SelfhostObjectError("invalid_body");
    }
    const expected = options.contentLength;
    // Preserve the existing refusal for an explicitly oversized declaration.
    if (expected !== undefined && expected > options.maximum) {
      throw new SelfhostObjectError("value_too_large");
    }
    reader = body.getReader();
    for (;;) {
      let next: Awaited<ReturnType<typeof reader.read>>;
      try {
        next = await reader.read();
      } catch {
        throw new SelfhostObjectError("backend_unavailable");
      }
      if (next.done) break;
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array)) throw new SelfhostObjectError("invalid_body");
      if (expected !== undefined && chunk.byteLength > expected - received) {
        throw new SelfhostObjectError("invalid_body");
      }
      if (chunk.byteLength > options.maximum - received) {
        throw new SelfhostObjectError(options.overflow);
      }
      await write(chunk);
      received += chunk.byteLength;
    }
    if (expected !== undefined && received !== expected) {
      throw new SelfhostObjectError("invalid_body");
    }
    return received;
  } catch (error) {
    // A producer's cancellation promise must not hold a failed private stage.
    // Request cancellation, suppress transport diagnostics, and release custody.
    try {
      void (reader ? reader.cancel() : body.cancel()).catch(() => undefined);
    } catch {
      // Preserve the operation error when the producer refuses cancellation.
    }
    throw error instanceof SelfhostObjectError
      ? error
      : new SelfhostObjectError("backend_unavailable");
  } finally {
    reader?.releaseLock();
  }
}

/**
 * Host-private byte-chunks-v1: bounded big-endian length records, followed by
 * 0xffffffff only after the sender validated source EOF. HTTP EOF alone cannot
 * publish an unknown-length producer: a transport may hide a producer error.
 */
export function decodeSelfhostObjectBodyFrames(
  source: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let buffered: Uint8Array | undefined;
  let offset = 0;
  let remaining = 0;
  let terminated = false;
  function abort() {
    if (terminated) return;
    terminated = true;
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      // Do not reveal private transport diagnostics or await a hostile cancel.
    }
    reader.releaseLock();
  }
  async function take(maximum: number): Promise<Uint8Array | null> {
    for (;;) {
      if (buffered && offset < buffered.byteLength) {
        const size = Math.min(maximum, buffered.byteLength - offset);
        const value = buffered.subarray(offset, offset + size);
        offset += size;
        return value;
      }
      const next = await reader.read();
      if (next.done) return null;
      if (!(next.value instanceof Uint8Array)) {
        throw new SelfhostObjectError("backend_unavailable");
      }
      buffered = next.value;
      offset = 0;
    }
  }
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          if (remaining === 0) {
            const header = new Uint8Array(OBJECT_FRAME_HEADER_BYTES);
            let filled = 0;
            while (filled < OBJECT_FRAME_HEADER_BYTES) {
              const bytes = await take(OBJECT_FRAME_HEADER_BYTES - filled);
              if (terminated) return;
              if (!bytes) throw new SelfhostObjectError("backend_unavailable");
              header.set(bytes, filled);
              filled += bytes.byteLength;
            }
            const size = new DataView(header.buffer).getUint32(0);
            if (size === 0xffff_ffff) {
              // A terminal marker is valid only at the end of the wire body.
              if (await take(1)) throw new SelfhostObjectError("backend_unavailable");
              if (terminated) return;
              terminated = true;
              reader.releaseLock();
              controller.close();
              return;
            }
            if (size === 0 || size > 65_536) throw new SelfhostObjectError("backend_unavailable");
            remaining = size;
          }
          const bytes = await take(remaining);
          if (terminated) return;
          if (!bytes) throw new SelfhostObjectError("backend_unavailable");
          remaining -= bytes.byteLength;
          controller.enqueue(bytes);
        } catch {
          abort();
          controller.error(new SelfhostObjectError("backend_unavailable"));
        }
      },
      cancel() {
        abort();
      },
    },
    { highWaterMark: 0 },
  );
}
