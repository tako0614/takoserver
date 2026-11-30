/** Serialized input shared by the business driver and offline evidence verification. */

const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const SHA = /^sha256:[0-9a-f]{64}$/u;
export const HEAD = /^[0-9a-f]{40}$/u;
const INPUT_KIND = "takoserver.hosted-billing-business-e2e-input@v1";

export type ObjectValue = Record<string, unknown>;

export interface BusinessInput {
  readonly kind: typeof INPUT_KIND;
  readonly sourceHead: string;
  readonly targetSha256: string;
  readonly usage: {
    readonly reference: string;
    readonly meter: string;
    readonly quantityUnit: string;
    readonly quantity: string;
    readonly periodStart: string;
    readonly periodEnd: string;
    readonly pricingRevision: string;
    readonly expectedMicros: string;
    readonly measurementFingerprint: string;
    readonly workspaceRef: string;
  };
  readonly subscription: { readonly reference: string; readonly planKey: string };
  readonly topup: { readonly reference: string; readonly amountMinor: number };
}

export function object(value: unknown): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid input object");
  return value as ObjectValue;
}

export function keys(value: ObjectValue, expected: readonly string[]): void {
  if (Object.keys(value).sort().join("\0") !== [...expected].sort().join("\0"))
    throw new Error("input has missing or unexpected fields");
}

export function string(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("invalid input string");
  return value;
}

export function reference(value: unknown): string {
  const result = string(value);
  if (!REFERENCE.test(result)) throw new Error("invalid billing reference");
  return result;
}

export function parseBusinessInput(raw: string): BusinessInput {
  const input = object(JSON.parse(raw));
  keys(input, ["kind", "sourceHead", "targetSha256", "usage", "subscription", "topup"]);
  if (
    input.kind !== INPUT_KIND ||
    !HEAD.test(string(input.sourceHead)) ||
    !SHA.test(string(input.targetSha256))
  )
    throw new Error("invalid input identity");
  const usage = object(input.usage);
  keys(usage, [
    "reference",
    "meter",
    "quantityUnit",
    "quantity",
    "periodStart",
    "periodEnd",
    "pricingRevision",
    "expectedMicros",
    "measurementFingerprint",
    "workspaceRef",
  ]);
  reference(usage.reference);
  reference(usage.workspaceRef);
  if (!/^[a-z][a-z0-9.-]{0,127}$/u.test(string(usage.meter)) || string(usage.meter).includes(".."))
    throw new Error("invalid meter");
  if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/u.test(string(usage.quantityUnit)))
    throw new Error("invalid quantity unit");
  if (
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{0,17}[1-9])?$/u.test(string(usage.quantity)) ||
    string(usage.quantity).length > 256
  )
    throw new Error("invalid quantity");
  for (const field of ["periodStart", "periodEnd"] as const) {
    const instant = string(usage[field]);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(instant) ||
      !Number.isFinite(Date.parse(instant)) ||
      new Date(instant).toISOString() !== instant
    )
      throw new Error(`invalid ${field}`);
  }
  if (string(usage.periodStart) >= string(usage.periodEnd))
    throw new Error("usage period is not closed");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(string(usage.pricingRevision)))
    throw new Error("invalid pricing revision");
  if (
    string(usage.measurementFingerprint).length > 256 ||
    Array.from(string(usage.measurementFingerprint)).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code <= 0x1f || code === 0x7f;
    })
  )
    throw new Error("invalid measurement fingerprint");
  if (
    !/^(0|[1-9][0-9]*)$/u.test(string(usage.expectedMicros)) ||
    string(usage.expectedMicros).length > 16
  )
    throw new Error("invalid expected micros");
  const subscription = object(input.subscription);
  keys(subscription, ["reference", "planKey"]);
  reference(subscription.reference);
  string(subscription.planKey);
  const topup = object(input.topup);
  keys(topup, ["reference", "amountMinor"]);
  reference(topup.reference);
  if (!Number.isSafeInteger(topup.amountMinor) || (topup.amountMinor as number) <= 0)
    throw new Error("invalid top-up amount");
  return input as unknown as BusinessInput;
}
