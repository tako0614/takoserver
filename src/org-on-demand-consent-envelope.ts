import {
  type OrgOnDemandTerms,
  parseOrgOnDemandTerms,
  validateOrgOnDemandCashCap,
} from "./org-on-demand-terms.ts";
import type { StripeOnDemandCardProof } from "./stripe-on-demand-verification.ts";

const MAX_INSTANT_MS = 253402300799000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

export class OrgLimitPolicyError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = "OrgLimitPolicyError";
  }
}

export function policyFail(code: string, status: number): never {
  throw new OrgLimitPolicyError(code, status);
}

export function policyInstant(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    policyFail("billing_policy_unavailable", 503);
}

export function orgCashCapPeriod(value: string): {
  readonly periodStart: string;
  readonly periodEnd: string;
} {
  policyInstant(value);
  const periodStart = `${value.slice(0, 7)}-01T00:00:00.000Z`;
  const end = new Date(periodStart);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const periodEnd = end.toISOString();
  policyInstant(periodEnd);
  return { periodStart, periodEnd };
}

export class StripeOnDemandError extends Error {
  readonly status: 400 | 409 | 503;
  constructor(
    readonly code:
      | "invalid_argument"
      | "unqualified_origin"
      | "schema_unavailable"
      | "consent_required"
      | "reference_conflict"
      | "unavailable",
  ) {
    super(code);
    this.name = "StripeOnDemandError";
    this.status =
      code === "invalid_argument"
        ? 400
        : code === "consent_required" || code === "reference_conflict"
          ? 409
          : 503;
  }
}
type Code = StripeOnDemandError["code"];
export function fail(code: Code): never {
  throw new StripeOnDemandError(code);
}
export function exact(
  value: unknown,
  keys: readonly string[],
  code: Code,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(code);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(code);
  if (Reflect.ownKeys(value).length !== keys.length) fail(code);
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !("value" in property)) fail(code);
  }
  return value as Record<string, unknown>;
}
export function text(value: unknown, maximum: number, code: Code): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > maximum ||
    Array.from(value).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    fail(code);
  return value;
}
export function identifier(value: unknown, code: Code): string {
  if (typeof value !== "string" || !ID.test(value)) fail(code);
  return value;
}
export function processorId(value: unknown, prefix: string, code: Code): string {
  const result = text(value, 255, code);
  if (!result.startsWith(prefix) || !/^[A-Za-z0-9_]+$/u.test(result.slice(prefix.length)))
    fail(code);
  return result;
}
export function instant(value: unknown, code: Code): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) ||
    !Number.isSafeInteger(Date.parse(value)) ||
    Date.parse(value) > MAX_INSTANT_MS ||
    new Date(value).toISOString() !== value
  )
    fail(code);
  return value;
}
export function positive(value: unknown, code: Code): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) fail(code);
  return value;
}
export interface StripeOnDemandConsentEnvelope {
  readonly kind: "org-limit-policy-consent-v1";
  readonly version: 1;
  readonly publicResult: {
    readonly onLimit: "on-demand";
    readonly capabilities: {
      readonly stop: true;
      readonly prepaid: true;
      readonly postpaid: false;
      readonly "on-demand": true;
    };
    readonly consentRevision: string;
    readonly cashCapMinor: number;
    readonly periodStart: string;
    readonly periodEnd: string;
  };
  readonly policyVersion: number;
  readonly authorizedPrincipal: string;
  readonly acceptedAt: string;
  readonly acceptedTerms: OrgOnDemandTerms;
  readonly selectedCardProof: StripeOnDemandCardProof;
}

/** Closed persisted representation, not fresh native/card/actor authorization. */
export function parseStripeOnDemandConsentEnvelope(input: unknown): StripeOnDemandConsentEnvelope {
  const value = exact(
    input,
    [
      "kind",
      "version",
      "publicResult",
      "policyVersion",
      "authorizedPrincipal",
      "acceptedAt",
      "acceptedTerms",
      "selectedCardProof",
    ],
    "consent_required",
  );
  if (value.kind !== "org-limit-policy-consent-v1" || value.version !== 1) fail("consent_required");
  const policyVersion = positive(value.policyVersion, "consent_required");
  const authorizedPrincipal = text(value.authorizedPrincipal, 512, "consent_required");
  const acceptedAt = instant(value.acceptedAt, "consent_required");
  let acceptedTerms: OrgOnDemandTerms;
  try {
    acceptedTerms = parseOrgOnDemandTerms(value.acceptedTerms);
  } catch {
    fail("consent_required");
  }
  if (
    acceptedAt < acceptedTerms.validity.validFrom ||
    acceptedAt >= acceptedTerms.validity.validUntil
  )
    fail("consent_required");
  const view = exact(
    value.publicResult,
    ["onLimit", "capabilities", "consentRevision", "cashCapMinor", "periodStart", "periodEnd"],
    "consent_required",
  );
  const capabilities = exact(
    view.capabilities,
    ["stop", "prepaid", "postpaid", "on-demand"],
    "consent_required",
  );
  if (
    view.onLimit !== "on-demand" ||
    capabilities.stop !== true ||
    capabilities.prepaid !== true ||
    capabilities.postpaid !== false ||
    capabilities["on-demand"] !== true ||
    view.consentRevision !== acceptedTerms.consentRevision
  )
    fail("consent_required");
  let cashCapMinor: number;
  try {
    cashCapMinor = validateOrgOnDemandCashCap(acceptedTerms, view.cashCapMinor as number);
  } catch {
    fail("consent_required");
  }
  const period = orgCashCapPeriod(acceptedAt);
  if (view.periodStart !== period.periodStart || view.periodEnd !== period.periodEnd)
    fail("consent_required");
  const proof = exact(
    value.selectedCardProof,
    [
      "kind",
      "organizationId",
      "customerId",
      "paymentMethodId",
      "setupIntentId",
      "accountId",
      "mode",
      "financialRealm",
      "billingAuthority",
      "verifiedAt",
    ],
    "consent_required",
  );
  if (proof.kind !== "stripe-saved-card" || proof.mode !== "test") fail("consent_required");
  const verifiedAt = instant(proof.verifiedAt, "consent_required");
  if (verifiedAt > acceptedAt || verifiedAt < acceptedTerms.validity.validFrom)
    fail("consent_required");
  const selectedCardProof: StripeOnDemandCardProof = Object.freeze({
    kind: "stripe-saved-card",
    mode: "test",
    organizationId: identifier(proof.organizationId, "consent_required"),
    customerId: processorId(proof.customerId, "cus_", "consent_required"),
    paymentMethodId: processorId(proof.paymentMethodId, "pm_", "consent_required"),
    setupIntentId:
      proof.setupIntentId === null
        ? null
        : processorId(proof.setupIntentId, "seti_", "consent_required"),
    accountId: processorId(proof.accountId, "acct_", "consent_required"),
    financialRealm: text(proof.financialRealm, 256, "consent_required"),
    billingAuthority: text(proof.billingAuthority, 256, "consent_required"),
    verifiedAt,
  });
  return Object.freeze({
    kind: "org-limit-policy-consent-v1",
    version: 1,
    publicResult: Object.freeze({
      onLimit: "on-demand",
      capabilities: Object.freeze({
        stop: true,
        prepaid: true,
        postpaid: false,
        "on-demand": true,
      }),
      consentRevision: acceptedTerms.consentRevision,
      cashCapMinor,
      ...period,
    }),
    policyVersion,
    authorizedPrincipal,
    acceptedAt,
    acceptedTerms,
    selectedCardProof,
  });
}
