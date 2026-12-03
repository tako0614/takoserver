type SchedulerComposition = {
  readonly sql: unknown;
  readonly custody: unknown;
  readonly workerComposition?: { readonly restoreOwners: unknown };
};

/** Read each delivery member only when its validation step requires it. */
export function validateQueueSchedulerComposition(
  options: SchedulerComposition,
  readDeliverOnce: () => unknown,
  readRecovery: () => unknown,
): void {
  if (!options.sql || !options.custody || typeof readDeliverOnce() !== "function")
    throw new TypeError("v2 Queue scheduler needs SQL, custody and native delivery");
  const recovering = typeof readRecovery() === "function";
  if (recovering !== (typeof options.workerComposition?.restoreOwners === "function"))
    throw new TypeError("v2 Queue delivery requires exact native-owner restore and recovery");
}
