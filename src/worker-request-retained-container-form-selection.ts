import { CONTAINER_CONTRACT, V2_CONTAINER_F2_FORM } from "./container-contract.ts";

/** The canonical Container Forms a retained-Container origin may hold only as retained. */
const RETAINED_CONTAINER_FORM_URLS: readonly string[] = Object.freeze([
  CONTAINER_CONTRACT.formUrl,
  V2_CONTAINER_F2_FORM,
]);

export interface WorkerRetainedContainerFormSelection {
  readonly forms: Readonly<Record<string, unknown>>;
  readonly retainedForms: Readonly<Record<string, unknown>>;
}

function plainFormMap(value: unknown): value is object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Validate and snapshot a code-composed retained-Container Form selection
 * without invoking getters. Every canonical Container Form is absent from the
 * admitted map and at least one is retained, so fresh Container CREATE/UPDATE
 * stays refused. The frozen snapshot is what the application reads. Grants nothing.
 */
export function captureWorkerRetainedContainerFormSelection(
  selection: unknown,
): WorkerRetainedContainerFormSelection {
  const refusal =
    "retained Container Worker requires canonical Container Forms only in retainedForms";
  if (!plainFormMap(selection)) throw new TypeError(refusal);
  const keys = Reflect.ownKeys(selection);
  if (keys.length !== 2 || !keys.includes("forms") || !keys.includes("retainedForms"))
    throw new TypeError(refusal);
  const snapshot = (name: "forms" | "retainedForms"): Readonly<Record<string, unknown>> => {
    const descriptor = Object.getOwnPropertyDescriptor(selection, name);
    if (!descriptor?.enumerable || !("value" in descriptor) || !plainFormMap(descriptor.value))
      throw new TypeError(refusal);
    const source = descriptor.value;
    const copy = Object.create(null) as Record<string, unknown>;
    for (const url of Reflect.ownKeys(source)) {
      const entry = Object.getOwnPropertyDescriptor(source, url);
      if (typeof url !== "string" || !entry?.enumerable || !("value" in entry))
        throw new TypeError(refusal);
      copy[url] = entry.value;
    }
    return Object.freeze(copy);
  };
  const forms = snapshot("forms");
  const retainedForms = snapshot("retainedForms");
  if (
    RETAINED_CONTAINER_FORM_URLS.some((url) => Object.hasOwn(forms, url)) ||
    !RETAINED_CONTAINER_FORM_URLS.some((url) => Object.hasOwn(retainedForms, url))
  )
    throw new TypeError(refusal);
  return Object.freeze({ forms, retainedForms });
}
