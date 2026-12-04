/** Exact portable contracts offered or accepted by a Takoform Resource. */
export interface TakoformInterfaceRef {
  readonly apiVersion: "interfaces.takoform.com/v1alpha1";
  readonly name: string;
  readonly version: string;
  readonly schemaDigest: `sha256:${string}`;
}

export interface TakoformBindingRef {
  readonly apiVersion: "bindings.takoform.com/v1alpha1" | "bindings.takoform.com/v1alpha2";
  readonly name: string;
  readonly version: string;
  readonly schemaDigest: `sha256:${string}`;
}

export function sameInterface(left: TakoformInterfaceRef, right: TakoformInterfaceRef): boolean {
  return (
    left.apiVersion === right.apiVersion &&
    left.name === right.name &&
    left.version === right.version &&
    left.schemaDigest === right.schemaDigest
  );
}
