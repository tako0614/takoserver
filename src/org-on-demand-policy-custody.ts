import { canonicalJson } from "./json.ts";
import { MoneyError, minorToMicros } from "./money.ts";
import {
  policyInstant as instant,
  orgCashCapPeriod,
  parseStripeOnDemandConsentEnvelope,
  policyFail,
  type StripeOnDemandConsentEnvelope,
} from "./org-on-demand-consent-envelope.ts";
import {
  type Clock,
  type Row,
  type Sql,
  SqlError,
  type SqlParam,
  type SqlStatement,
} from "./ports.ts";

export type OrgOnLimit = "stop" | "prepaid" | "postpaid" | "on-demand";

export interface ChangeOrgLimitPolicy {
  readonly organizationId: string;
  /** Canonical authenticated actor kind + exact payment principal, supplied by control. */
  readonly authorizedPrincipal: string;
  readonly reference: string;
  readonly onLimit: OrgOnLimit;
  readonly cashCapMinor?: number;
  readonly consentRevision?: string;
  readonly termsRevision?: string;
  readonly paymentMethodId?: string;
  readonly setupIntentId?: string;
}

export interface ChangeOrgOnDemandPolicy extends ChangeOrgLimitPolicy {
  readonly onLimit: "on-demand";
  readonly cashCapMinor: number;
  readonly consentRevision: string;
  readonly termsRevision: string;
  readonly paymentMethodId: string;
}

/** Stored original consent data; this reader never supplies native charge authority. */
export type OrgOnDemandConsent = StripeOnDemandConsentEnvelope & {
  readonly organizationId: string;
  readonly reference: string;
  readonly fingerprint: string;
};

export function reference(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value))
    policyFail("invalid_reference", 400);
}

export function principal(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 512 ||
    Array.from(value).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    policyFail("invalid_payment_principal", 400);
}

export function safeAmount(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    policyFail("billing_policy_unavailable", 503);
}

export function cashAmount(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    policyFail("invalid_cash_cap", 400);
  try {
    minorToMicros(value);
  } catch (error) {
    if (error instanceof MoneyError) policyFail("invalid_cash_cap", 400);
    throw error;
  }
}

export function guard(id: string, condition: string, params: readonly SqlParam[]): SqlStatement {
  return {
    sql: `INSERT INTO wallet_allocation_guards (id, valid) VALUES (?, CASE WHEN ${condition} THEN 1 ELSE 0 END)`,
    params: [id, ...params],
  };
}

export function cleanup(id: string): SqlStatement {
  return { sql: "DELETE FROM wallet_allocation_guards WHERE id = ?", params: [id] };
}

export function validateCommand(input: ChangeOrgLimitPolicy): void {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    policyFail("invalid_limit_policy", 400);
  for (const key of Reflect.ownKeys(input)) {
    const property = Object.getOwnPropertyDescriptor(input, key);
    if (typeof key !== "string" || !property || !("value" in property) || !property.enumerable)
      policyFail("invalid_limit_policy", 400);
  }
  reference(input.organizationId);
  reference(input.reference);
  principal(input.authorizedPrincipal);
  const allowed = new Set([
    "organizationId",
    "authorizedPrincipal",
    "reference",
    "onLimit",
    "cashCapMinor",
    "consentRevision",
    "termsRevision",
    "paymentMethodId",
    "setupIntentId",
  ]);
  if (Object.keys(input).some((key) => !allowed.has(key))) policyFail("invalid_limit_policy", 400);
  if (!["stop", "prepaid", "postpaid", "on-demand"].includes(input.onLimit))
    policyFail("invalid_limit_policy", 400);
  if (input.onLimit === "stop" || input.onLimit === "prepaid") {
    if (
      ["cashCapMinor", "consentRevision", "termsRevision", "paymentMethodId", "setupIntentId"].some(
        (field) => field in input,
      )
    )
      policyFail("invalid_limit_policy", 400);
  } else {
    cashAmount(input.cashCapMinor);
    principal(input.consentRevision);
  }
  if (
    input.onLimit === "postpaid" &&
    ["termsRevision", "paymentMethodId", "setupIntentId"].some((field) => field in input)
  )
    policyFail("invalid_limit_policy", 400);
}

export function validateOnDemandCommand(
  input: ChangeOrgLimitPolicy,
): asserts input is ChangeOrgOnDemandPolicy {
  if (input.onLimit !== "on-demand") policyFail("invalid_limit_policy", 400);
  reference(input.termsRevision);
  if (
    typeof input.paymentMethodId !== "string" ||
    !/^pm_[A-Za-z0-9_]{1,240}$/u.test(input.paymentMethodId) ||
    ("setupIntentId" in input &&
      (typeof input.setupIntentId !== "string" ||
        !/^seti_[A-Za-z0-9_]{1,240}$/u.test(input.setupIntentId)))
  )
    policyFail("invalid_limit_policy", 400);
}

export function consentCommand(row: Row, organizationId: string): OrgOnDemandConsent {
  try {
    const envelope = parseStripeOnDemandConsentEnvelope(JSON.parse(String(row.result_json)));
    const payload = JSON.parse(String(row.fingerprint)) as ChangeOrgLimitPolicy;
    validateCommand(payload);
    validateOnDemandCommand(payload);
    const selected = envelope.selectedCardProof;
    if (
      payload.organizationId !== organizationId ||
      payload.reference !== row.ref ||
      payload.authorizedPrincipal !== row.authorized_principal ||
      envelope.authorizedPrincipal !== payload.authorizedPrincipal ||
      envelope.acceptedAt !== row.created_at ||
      selected.organizationId !== organizationId ||
      selected.paymentMethodId !== payload.paymentMethodId ||
      selected.setupIntentId !== (payload.setupIntentId ?? null) ||
      envelope.acceptedTerms.termsRevision !== payload.termsRevision ||
      envelope.acceptedTerms.consentRevision !== payload.consentRevision ||
      envelope.publicResult.cashCapMinor !== payload.cashCapMinor ||
      canonicalJson(payload) !== row.fingerprint
    )
      policyFail("billing_policy_unavailable", 503);
    return Object.freeze({
      ...envelope,
      organizationId,
      reference: String(row.ref),
      fingerprint: String(row.fingerprint),
    });
  } catch {
    policyFail("billing_policy_unavailable", 503);
  }
}

/** Pure retained consent lookup: expired terms and unavailable cards do not revoke already-paid spending. */
export async function readOrgOnDemandConsent(input: {
  readonly sql: Sql;
  readonly organizationId: string;
  readonly policyVersion?: number;
}): Promise<OrgOnDemandConsent | null> {
  reference(input.organizationId);
  const policy = (
    await input.sql.query("SELECT * FROM org_wallet_limit_policies WHERE org_id=?", [
      input.organizationId,
    ])
  )[0];
  if (policy?.on_limit !== "on-demand") return null;
  if (input.policyVersion !== undefined && policy.policy_version !== input.policyVersion)
    policyFail("limit_policy_conflict", 409);
  const rows = await input.sql.query(
    `SELECT * FROM org_wallet_limit_policy_commands WHERE org_id=? AND CASE WHEN json_valid(result_json) THEN json_extract(result_json,'$.kind')='org-limit-policy-consent-v1' AND json_extract(result_json,'$.version')=1 AND json_extract(result_json,'$.policyVersion')=? ELSE 0 END`,
    [input.organizationId, Number(policy.policy_version)],
  );
  if (rows.length !== 1) policyFail("billing_policy_unavailable", 503);
  const receipt = consentCommand(rows[0] as Row, input.organizationId);
  if (
    receipt.policyVersion !== policy.policy_version ||
    receipt.authorizedPrincipal !== policy.authorized_principal ||
    receipt.publicResult.consentRevision !== policy.consent_revision ||
    receipt.publicResult.cashCapMinor !== policy.cash_cap_minor ||
    receipt.acceptedAt !== policy.updated_at
  )
    policyFail("billing_policy_unavailable", 503);
  return receipt;
}

export interface OrgCashExposureInput {
  readonly organizationId: string;
  readonly reference: string;
  readonly policyVersion: number;
  readonly consentRevision: string;
  readonly amountMinor: number;
}

export interface OrgCashExposureReceipt extends OrgCashExposureInput {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly status: "reserved" | "paid" | "released";
  readonly sourceReference: string | null;
}

export interface OrgCashExposureReservationPlan {
  readonly receipt: OrgCashExposureReceipt;
  readonly statements: readonly SqlStatement[];
  readonly replay: boolean;
}

/**
 * Internal cash bookkeeping for a qualified off-session funding owner.
 * This does not activate a mode, authorize a card, fund a lot, or claim capability.
 * A prepared plan has no effect until the common owner commits it with its command.
 */
export function createOrgCashExposureReservations(input: {
  readonly sql: Sql;
  readonly clock?: Clock;
}) {
  const { sql, clock = () => new Date() } = input;
  const find = async (org: string, ref: string) => {
    const row = (
      await sql.query("SELECT * FROM org_wallet_cash_exposures WHERE org_id = ? AND ref = ?", [
        org,
        ref,
      ])
    )[0];
    return row ? exposureReceipt(row) : null;
  };
  const match = (stored: OrgCashExposureReceipt, request: OrgCashExposureInput) => {
    if (
      stored.policyVersion !== request.policyVersion ||
      stored.consentRevision !== request.consentRevision ||
      stored.amountMinor !== request.amountMinor
    )
      policyFail("reference_conflict", 409);
    return stored;
  };
  async function prepareReservation(
    request: OrgCashExposureInput,
    suppliedAt?: string,
  ): Promise<OrgCashExposureReservationPlan> {
    reference(request.organizationId);
    reference(request.reference);
    principal(request.consentRevision);
    safeAmount(request.policyVersion);
    if (request.policyVersion < 1) policyFail("invalid_limit_policy", 400);
    cashAmount(request.amountMinor);
    const stored = await find(request.organizationId, request.reference);
    if (stored) return { receipt: match(stored, request), statements: [], replay: true };
    const row = (
      await sql.query("SELECT * FROM org_wallet_limit_policies WHERE org_id = ?", [
        request.organizationId,
      ])
    )[0];
    if (
      row?.on_limit !== "on-demand" ||
      row.policy_version !== request.policyVersion ||
      row.consent_revision !== request.consentRevision
    )
      policyFail("off_session_consent_required", 409);
    cashAmount(row.cash_cap_minor);
    const at = suppliedAt ?? clock().toISOString();
    instant(at);
    const period = orgCashCapPeriod(at);
    const id = `guard_${crypto.randomUUID()}`;
    const org = request.organizationId;
    return {
      receipt: {
        organizationId: org,
        reference: request.reference,
        policyVersion: request.policyVersion,
        consentRevision: request.consentRevision,
        amountMinor: request.amountMinor,
        ...period,
        status: "reserved",
        sourceReference: null,
      },
      replay: false,
      statements: [
        guard(
          id,
          `EXISTS (SELECT 1 FROM org_wallet_limit_policies WHERE org_id = ?
            AND on_limit = 'on-demand' AND policy_version = ? AND consent_revision = ? AND cash_cap_minor = ?)
            AND NOT EXISTS (SELECT 1 FROM org_wallet_cash_exposures WHERE org_id = ? AND status = 'reserved')
            AND COALESCE((SELECT SUM(amount_minor) FROM org_wallet_cash_exposures
              WHERE org_id = ? AND period_start = ? AND status IN ('reserved', 'paid')), 0) <= ?`,
          [
            org,
            request.policyVersion,
            request.consentRevision,
            row.cash_cap_minor,
            org,
            org,
            period.periodStart,
            row.cash_cap_minor - request.amountMinor,
          ],
        ),
        {
          sql: "INSERT INTO org_wallet_cash_cap_buckets (org_id, period_start, period_end) VALUES (?, ?, ?) ON CONFLICT (org_id, period_start) DO NOTHING",
          params: [org, period.periodStart, period.periodEnd],
        },
        {
          sql: "INSERT INTO org_wallet_cash_exposures (org_id, ref, period_start, period_end, policy_version, consent_revision, amount_minor, status, source_ref, created_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved', NULL, ?, NULL)",
          params: [
            org,
            request.reference,
            period.periodStart,
            period.periodEnd,
            request.policyVersion,
            request.consentRevision,
            request.amountMinor,
            at,
          ],
        },
        cleanup(id),
      ],
    };
  }
  return {
    async read(
      organizationId: string,
      referenceKey: string,
    ): Promise<OrgCashExposureReceipt | null> {
      reference(organizationId);
      reference(referenceKey);
      return await find(organizationId, referenceKey);
    },
    async prepareReservation(
      request: OrgCashExposureInput,
      at: string,
    ): Promise<OrgCashExposureReservationPlan> {
      instant(at);
      return await prepareReservation(request, at);
    },
    async reserve(request: OrgCashExposureInput): Promise<OrgCashExposureReceipt> {
      const planned = await prepareReservation(request);
      if (planned.replay) return planned.receipt;
      const org = request.organizationId;
      try {
        await sql.batch(planned.statements);
      } catch (error) {
        if (!(error instanceof SqlError)) throw error;
        const committed = await find(org, request.reference);
        if (committed) return match(committed, request);
        if (error.code === "constraint") policyFail("cash_cap_or_exposure_conflict", 409);
        policyFail("billing_policy_unavailable", 503);
      }
      const committed = await find(org, request.reference);
      if (!committed) policyFail("billing_policy_unavailable", 503);
      return match(committed, request);
    },
    /** Only the funding owner's verified original-source readback supplies this outcome. */
    async resolve(request: {
      readonly organizationId: string;
      readonly reference: string;
      readonly status: "paid" | "released";
      readonly sourceReference: string;
    }): Promise<OrgCashExposureReceipt> {
      reference(request.organizationId);
      reference(request.reference);
      reference(request.sourceReference);
      if (request.status !== "paid" && request.status !== "released")
        policyFail("invalid_limit_policy", 400);
      const stored = await find(request.organizationId, request.reference);
      if (!stored) policyFail("cash_exposure_not_found", 404);
      if (stored.status !== "reserved") {
        if (stored.status !== request.status || stored.sourceReference !== request.sourceReference)
          policyFail("reference_conflict", 409);
        return stored;
      }
      try {
        await sql.run(
          "UPDATE org_wallet_cash_exposures SET status = ?, source_ref = ?, closed_at = ? WHERE org_id = ? AND ref = ? AND status = 'reserved'",
          [
            request.status,
            request.sourceReference,
            clock().toISOString(),
            request.organizationId,
            request.reference,
          ],
        );
      } catch (error) {
        if (!(error instanceof SqlError)) throw error;
        // Never undo a reservation because a processor or database acknowledgement was lost.
      }
      const final = await find(request.organizationId, request.reference);
      if (!final || final.status === "reserved") policyFail("billing_policy_unavailable", 503);
      if (final.status !== request.status || final.sourceReference !== request.sourceReference)
        policyFail("reference_conflict", 409);
      return final;
    },
  };
}

function exposureReceipt(row: Row): OrgCashExposureReceipt {
  safeAmount(row.amount_minor);
  safeAmount(row.policy_version);
  instant(row.period_start);
  instant(row.period_end);
  if (!["reserved", "paid", "released"].includes(String(row.status)))
    policyFail("billing_policy_unavailable", 503);
  return {
    organizationId: String(row.org_id),
    reference: String(row.ref),
    policyVersion: row.policy_version,
    consentRevision: String(row.consent_revision),
    amountMinor: row.amount_minor,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    status: row.status as OrgCashExposureReceipt["status"],
    sourceReference: row.source_ref === null ? null : String(row.source_ref),
  };
}
