import type { TakoformV1Alpha3FormRef } from "../form-ref.ts";
import type { TakoformBindingRef } from "../interface-ref.ts";
import { isJsonObject, isSha256Digest } from "../json.ts";
import type { ProviderOffering } from "../provider-port.ts";

const MAX_OFFERING_ITEMS = 128;
type InvalidSelection = () => never;

/** The technical offering grammar shared by durable apply and import selections. */
export function validateTechnicalOffering(
  value: unknown,
  invalid: InvalidSelection,
): asserts value is ProviderOffering {
  if (!isJsonObject(value)) invalid();
  exactKeys(
    value,
    [
      "bindingRefs",
      "capabilities",
      "displayName",
      "form",
      "id",
      "kind",
      "providedInterfaces",
      "regions",
    ],
    invalid,
  );
  boundedString(value.id, 1, 4096, invalid);
  boundedString(value.kind, 1, 128, invalid);
  boundedString(value.displayName, 1, 512, invalid);
  validateFormRef(value.form, invalid);
  stringArray(value.capabilities, invalid, ["create", "update", "delete", "import", "observe"]);
  if (value.regions !== undefined) stringArray(value.regions, invalid);
  if (
    !Array.isArray(value.providedInterfaces) ||
    value.providedInterfaces.length > MAX_OFFERING_ITEMS
  )
    invalid();
  for (const item of value.providedInterfaces) validateInterfaceRef(item, invalid);
  if (!Array.isArray(value.bindingRefs) || value.bindingRefs.length > MAX_OFFERING_ITEMS) invalid();
  for (const item of value.bindingRefs) validateBindingRef(item, invalid);
}

export function validateFormRef(
  value: unknown,
  invalid: InvalidSelection,
): asserts value is TakoformV1Alpha3FormRef {
  if (!isJsonObject(value)) invalid();
  exactKeys(value, ["apiVersion", "definitionVersion", "kind", "schemaDigest"], invalid);
  boundedString(value.apiVersion, 1, 320, invalid);
  boundedString(value.definitionVersion, 1, 128, invalid);
  boundedString(value.kind, 1, 128, invalid);
  if (!isSha256Digest(value.schemaDigest)) invalid();
}

function validateInterfaceRef(value: unknown, invalid: InvalidSelection): void {
  if (!isJsonObject(value)) invalid();
  exactKeys(value, ["apiVersion", "name", "schemaDigest", "version"], invalid);
  if (value.apiVersion !== "interfaces.takoform.com/v1alpha1") invalid();
  boundedString(value.name, 1, 255, invalid);
  boundedString(value.version, 1, 128, invalid);
  if (!isSha256Digest(value.schemaDigest)) invalid();
}

export function validateBindingRef(
  value: unknown,
  invalid: InvalidSelection,
): asserts value is TakoformBindingRef {
  if (!isJsonObject(value)) invalid();
  exactKeys(value, ["apiVersion", "name", "schemaDigest", "version"], invalid);
  if (
    value.apiVersion !== "bindings.takoform.com/v1alpha1" &&
    value.apiVersion !== "bindings.takoform.com/v1alpha2"
  )
    invalid();
  boundedString(value.name, 1, 255, invalid);
  boundedString(value.version, 1, 128, invalid);
  if (!isSha256Digest(value.schemaDigest)) invalid();
}

function stringArray(value: unknown, invalid: InvalidSelection, allowed?: readonly string[]): void {
  if (!Array.isArray(value) || value.length > MAX_OFFERING_ITEMS) invalid();
  for (const item of value) {
    boundedString(item, 1, 255, invalid);
    if (allowed && !allowed.includes(item)) invalid();
  }
}

function boundedString(
  value: unknown,
  minimum: number,
  maximum: number,
  invalid: InvalidSelection,
): asserts value is string {
  if (typeof value !== "string" || value.length < minimum || value.length > maximum) invalid();
}

function exactKeys(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  invalid: InvalidSelection,
): void {
  const expected = keys.filter((key) => value[key] !== undefined).sort();
  const actual = Object.keys(value).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    invalid();
  }
}
