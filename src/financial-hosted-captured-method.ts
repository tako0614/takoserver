/** Invoke a captured port method with its original receiver and exact argument tuple. */
export function invokeCaptured<Method extends (...args: never[]) => unknown>(
  method: Method,
  receiver: object,
  args: Parameters<Method>,
): ReturnType<Method> {
  return Reflect.apply(method, receiver, args) as ReturnType<Method>;
}
