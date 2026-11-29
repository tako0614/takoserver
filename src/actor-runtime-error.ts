const SafeError = Error;
const SafeObjectCreate = Object.create;
const SafeObjectDefineProperty = Object.defineProperty;
const SafeReflectApply = Reflect.apply;
const SafeWeakSet = WeakSet;
const SafeWeakSetAdd = WeakSet.prototype.add;
const SafeWeakSetHas = WeakSet.prototype.has;

export type ActorRuntimeErrorCode =
  | "backend_unavailable"
  | "request_too_large"
  | "invalid_upgrade"
  | "connection_limit_exceeded"
  | "message_too_large"
  | "attachment_too_large"
  | "transport_overloaded"
  | "socket_closed"
  | "invalid_close"
  | "request_aborted"
  | "response_aborted";

const runtimeErrors = new SafeWeakSet<object>();

function remember<T extends object>(value: T): T {
  SafeReflectApply(SafeWeakSetAdd, runtimeErrors, [value]);
  return value;
}

function remembered(value: unknown): boolean {
  return (typeof value === "object" && value !== null) || typeof value === "function"
    ? SafeReflectApply(SafeWeakSetHas, runtimeErrors, [value])
    : false;
}

function dataDescriptor(
  value: unknown,
  enumerable: boolean,
  writable: boolean,
  configurable: boolean,
): PropertyDescriptor {
  const descriptor = SafeObjectCreate(null) as PropertyDescriptor;
  descriptor.value = value;
  descriptor.enumerable = enumerable;
  descriptor.writable = writable;
  descriptor.configurable = configurable;
  return descriptor;
}

/** Stable private/runtime error. `name` and `code` intentionally share a value. */
export class ActorRuntimeError extends SafeError {
  declare readonly name: ActorRuntimeErrorCode;
  declare readonly code: ActorRuntimeErrorCode;

  constructor(code: ActorRuntimeErrorCode, message: string = code) {
    super(message);
    SafeObjectDefineProperty(this, "name", dataDescriptor(code, false, false, false));
    SafeObjectDefineProperty(this, "code", dataDescriptor(code, false, false, false));
    remember(this);
  }
}

export function isActorRuntimeError(value: unknown): value is ActorRuntimeError {
  return remembered(value);
}
