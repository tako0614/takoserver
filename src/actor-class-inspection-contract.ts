export type ActorClassHandler = (...args: never[]) => unknown;
export type ActorClassConstructor = new (...args: never[]) => object;

/** The class and prototype data shared by inspection and execution. */
export interface ActorClassInspection {
  readonly exportName: string;
  readonly constructor: ActorClassConstructor;
  readonly prototype: object;
  readonly handlers: Readonly<{
    readonly fetch: ActorClassHandler;
    readonly alarm: ActorClassHandler;
    readonly socketMessage: ActorClassHandler;
    readonly socketClose: ActorClassHandler;
    readonly socketError?: ActorClassHandler;
    readonly start?: ActorClassHandler;
  }>;
}
