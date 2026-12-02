/** Capture an own function-valued port property without calling an accessor. */
export function captureOwnMethod<Receiver extends object, Name extends keyof Receiver>(
  receiver: Receiver,
  name: Name,
  unavailable: () => never,
): Receiver[Name] {
  const descriptor = Object.getOwnPropertyDescriptor(receiver, name);
  if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function")
    unavailable();
  return descriptor.value as Receiver[Name];
}

/** Invoke a captured port method with its original receiver and exact argument tuple. */
export function invokeCaptured<Method extends (...args: never[]) => unknown>(
  method: Method,
  receiver: object,
  args: Parameters<Method>,
): ReturnType<Method> {
  return Reflect.apply(method, receiver, args) as ReturnType<Method>;
}
