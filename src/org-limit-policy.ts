import { canonicalJson } from "./json.ts";
import {
  policyFail as fail,
  policyInstant as instant,
  orgCashCapPeriod,
  parseStripeOnDemandConsentEnvelope,
  type StripeOnDemandConsentEnvelope,
} from "./org-on-demand-consent-envelope.ts";
import {
  type ChangeOrgLimitPolicy,
  cashAmount,
  cleanup,
  consentCommand,
  guard,
  type OrgOnLimit,
  principal,
  readOrgOnDemandConsent,
  reference,
  safeAmount,
  validateCommand,
  validateOnDemandCommand,
} from "./org-on-demand-policy-custody.ts";

export { OrgLimitPolicyError, orgCashCapPeriod } from "./org-on-demand-consent-envelope.ts";
export {
  type ChangeOrgLimitPolicy,
  type ChangeOrgOnDemandPolicy,
  createOrgCashExposureReservations,
  type OrgCashExposureInput,
  type OrgCashExposureReceipt,
  type OrgCashExposureReservationPlan,
  type OrgOnDemandConsent,
  type OrgOnLimit,
  readOrgOnDemandConsent,
} from "./org-on-demand-policy-custody.ts";

import { MoneyError, parseUnsignedMicros } from "./money.ts";
import { parseOrgOnDemandTerms, validateOrgOnDemandCashCap } from "./org-on-demand-terms.ts";
import type { OrgUsageSummary } from "./org-usage-summary.ts";
import { type Clock, type Row, type Sql, SqlError, type SqlStatement } from "./ports.ts";
import { assertStripeOnDemandService, type StripeOnDemandService } from "./stripe-on-demand.ts";

/** The enum is broader than the qualified execution capability. */
export interface OrgLimitCapabilities {
  readonly stop: true;
  readonly prepaid: true;
  readonly postpaid: false;
  readonly "on-demand": boolean;
}
export const ORG_LIMIT_CAPABILITIES: OrgLimitCapabilities = Object.freeze({
  stop: true,
  prepaid: true,
  postpaid: false,
  "on-demand": false,
});
export const PREPAID_CONSENT_REVISION = "prepaid-usage-v1";

/**
 * Operator-only launch gate. Shouta's launch decision is still open and no
 * postpaid execution has qualified; a flag alone never supplies that proof.
 * Composition calls this before constructing SQL/clock/payment dependencies.
 */
export function assertOrgPostpaidLaunchGate(postpaidEnabled: unknown): void {
  if (postpaidEnabled !== undefined && typeof postpaidEnabled !== "boolean")
    fail("invalid_postpaid_enabled", 503);
  if (postpaidEnabled === true) fail("postpaid_not_qualified", 503);
}

export interface OrgLimitPolicyView {
  readonly onLimit: OrgOnLimit;
  readonly capabilities: OrgLimitCapabilities;
  readonly consentRevision: string | null;
  readonly cashCapMinor: number | null;
  /** UTC cash-cap month, independently of the allowance's invoice period. */
  readonly periodStart: string;
  readonly periodEnd: string;
}

export interface OrgLimitAdmission {
  readonly onLimit: "stop" | "prepaid" | "on-demand";
  readonly policyVersion: number;
  readonly consentRevision: string | null;
  readonly allowPurchasedCredit: boolean;
  /** Include both statements in the same atomic batch as the new debit/hold. */
  readonly guard: SqlStatement;
  readonly cleanup: SqlStatement;
}

export interface OrgUsageWarning {
  readonly organizationId: string;
  readonly periodKind: "free" | "paid";
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly thresholdBasisPoints: 8000 | 9500;
  readonly effectiveIncludedMicros: string;
  readonly usedMicros: string;
  readonly heldMicros: string;
  readonly nextResetAt: string;
}

export interface OrgUsageWarningTransport {
  /** Must deduplicate this immutable key across retries, including a lost ACK. */
  deliver(
    warning: OrgUsageWarning,
    idempotencyKey: string,
  ): Promise<{ readonly deliveryReference: string }>;
}

export interface OrgLimitPolicy {
  read(organizationId: string): Promise<OrgLimitPolicyView>;
  change(input: ChangeOrgLimitPolicy): Promise<OrgLimitPolicyView>;
  prepareAdmission(organizationId: string): Promise<OrgLimitAdmission>;
  observeUsageSummary(summary: OrgUsageSummary): Promise<void>;
  /** Append after allocation/settlement in the same atomic money batch. */
  warningStatements(input: {
    readonly organizationId: string;
    readonly instant: string;
    readonly summaryRead: SqlStatement;
  }): readonly SqlStatement[];
  /** Resolve the transport before calling this; absence is an explicit failure before any claim. */
  dispatchWarnings(transport: OrgUsageWarningTransport, limit?: number): Promise<number>;
}

export async function assertOrgLimitPolicySchema(sql: Sql): Promise<void> {
  const tables = await sql.query(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN
    ('org_wallet_limit_policies', 'org_wallet_limit_policy_commands', 'org_wallet_cash_cap_buckets',
      'org_wallet_cash_exposures', 'org_wallet_usage_warnings')`);
  if (tables.length !== 5) fail("billing_schema_not_ready", 503);
  const columns: Record<string, readonly string[]> = {
    org_wallet_limit_policies: [
      "policy_version",
      "on_limit",
      "consent_revision",
      "cash_cap_minor",
      "authorized_principal",
    ],
    org_wallet_limit_policy_commands: ["authorized_principal", "fingerprint", "result_json"],
    org_wallet_cash_cap_buckets: ["period_start", "period_end"],
    org_wallet_cash_exposures: [
      "period_start",
      "period_end",
      "policy_version",
      "consent_revision",
      "amount_minor",
      "status",
      "source_ref",
    ],
    org_wallet_usage_warnings: [
      "payload_json",
      "threshold_basis_points",
      "claim_token",
      "claim_until",
      "delivered_at",
    ],
  };
  for (const [table, required] of Object.entries(columns)) {
    const present = new Set(
      (await sql.query(`PRAGMA table_info(${table})`)).map((row) => row.name),
    );
    if (required.some((column) => !present.has(column))) fail("billing_schema_not_ready", 503);
  }
  const durableObjects = await sql.query(`SELECT name FROM sqlite_schema WHERE
    (type = 'trigger' AND name IN ('org_wallet_limit_policy_version', 'org_wallet_limit_policies_no_delete',
      'org_wallet_limit_policy_commands_no_update', 'org_wallet_limit_policy_commands_no_delete',
      'org_wallet_cash_cap_buckets_no_update', 'org_wallet_cash_cap_buckets_no_delete',
      'org_wallet_cash_exposures_bucket_insert', 'org_wallet_cash_exposures_immutable', 'org_wallet_cash_exposures_no_delete',
      'org_wallet_usage_warnings_immutable', 'org_wallet_usage_warnings_no_delete'))
    OR (type = 'index' AND name = 'org_wallet_cash_exposures_paid_source')`);
  if (durableObjects.length !== 12) fail("billing_schema_not_ready", 503);
}

function view(
  row: Row | undefined,
  at: string,
  capabilities = ORG_LIMIT_CAPABILITIES,
): OrgLimitPolicyView {
  if (row) {
    safeAmount(row.policy_version);
    if (row.policy_version < 1) fail("billing_policy_unavailable", 503);
    // An unsupported stored mode is a conformance gap, never a silent stop/prepaid fallback.
    if (
      row.on_limit !== "stop" &&
      row.on_limit !== "prepaid" &&
      !(row.on_limit === "on-demand" && capabilities["on-demand"])
    )
      fail("limit_mode_unavailable", 409);
    if (
      (row.on_limit !== "on-demand" && row.cash_cap_minor !== null) ||
      (row.on_limit === "stop" && row.consent_revision !== null) ||
      (row.on_limit === "prepaid" && row.consent_revision !== PREPAID_CONSENT_REVISION)
    )
      fail("billing_policy_unavailable", 503);
    if (row.on_limit === "on-demand") {
      try {
        cashAmount(row.cash_cap_minor);
        principal(row.consent_revision);
      } catch {
        fail("billing_policy_unavailable", 503);
      }
    }
  }
  return {
    onLimit:
      row?.on_limit === "on-demand"
        ? "on-demand"
        : row?.on_limit === "prepaid"
          ? "prepaid"
          : "stop",
    capabilities,
    consentRevision: row ? (row.consent_revision as string | null) : null,
    cashCapMinor: row?.on_limit === "on-demand" ? Number(row.cash_cap_minor) : null,
    ...orgCashCapPeriod(at),
  };
}

/** Hosted composition opts into this policy; independent/self-host legacy wallets do not. */
export function createOrgLimitPolicy(input: {
  readonly sql: Sql;
  readonly clock?: Clock;
  readonly postpaidEnabled?: boolean | undefined;
  readonly onDemand?: StripeOnDemandService;
}): OrgLimitPolicy {
  assertOrgPostpaidLaunchGate(input.postpaidEnabled);
  const { sql, clock = () => new Date(), onDemand } = input;
  const qualified = () => {
    if (onDemand === undefined) return false;
    try {
      assertStripeOnDemandService(onDemand, { sql, clock });
    } catch {
      fail("billing_policy_unavailable", 503);
    }
    return true;
  };
  qualified();
  const capabilities = (): OrgLimitCapabilities =>
    qualified()
      ? Object.freeze({ ...ORG_LIMIT_CAPABILITIES, "on-demand": true })
      : ORG_LIMIT_CAPABILITIES;
  const now = () => {
    const value = clock().toISOString();
    instant(value);
    return value;
  };
  const policy = async (org: string) =>
    (await sql.query("SELECT * FROM org_wallet_limit_policies WHERE org_id = ?", [org]))[0];
  const command = async (org: string, ref: string, fingerprint: string) => {
    const row = (
      await sql.query(
        "SELECT * FROM org_wallet_limit_policy_commands WHERE org_id = ? AND ref = ?",
        [org, ref],
      )
    )[0];
    if (!row) return null;
    if (row.fingerprint !== fingerprint) fail("reference_conflict", 409);
    let result: OrgLimitPolicyView;
    try {
      const raw = JSON.parse(String(row.result_json));
      if (raw?.kind === "org-limit-policy-consent-v1") {
        if (!qualified()) fail("limit_mode_unavailable", 409);
        return consentCommand(row, org).publicResult;
      }
      result = raw as OrgLimitPolicyView;
    } catch {
      return fail("billing_policy_unavailable", 503);
    }
    if (!result || typeof result !== "object") fail("billing_policy_unavailable", 503);
    if (
      (result.onLimit !== "stop" && result.onLimit !== "prepaid") ||
      result.capabilities?.postpaid !== false ||
      (result.capabilities?.["on-demand"] !== false &&
        !(result.capabilities?.["on-demand"] === true && qualified()))
    )
      fail("limit_mode_unavailable", 409);
    return result;
  };

  return {
    async read(org) {
      reference(org);
      const row = await policy(org),
        available = capabilities();
      if (row?.on_limit === "on-demand" && available["on-demand"])
        await readOrgOnDemandConsent({ sql, organizationId: org });
      return view(row, now(), available);
    },
    async change(change) {
      validateCommand(change);
      change = Object.freeze({ ...change });
      // Unsupported execution stays unavailable even if an old command exists.
      const available = capabilities();
      if (!available[change.onLimit]) fail("limit_mode_unavailable", 409);
      if (change.onLimit === "on-demand") validateOnDemandCommand(change);
      const org = change.organizationId;
      const fingerprint = canonicalJson(change);
      const replay = await command(org, change.reference, fingerprint);
      if (replay) return replay;
      let at = now();
      const original = await policy(org);
      const originalVersion = original ? Number(original.policy_version) : 0;
      safeAmount(originalVersion);
      if (originalVersion === Number.MAX_SAFE_INTEGER) fail("billing_policy_unavailable", 503);
      const version = originalVersion + 1;
      if (
        (change.onLimit !== "stop" || !onDemand) &&
        (
          await sql.query(
            "SELECT 1 FROM org_wallet_cash_exposures WHERE org_id=? AND status='reserved' LIMIT 1",
            [org],
          )
        ).length
      )
        fail("limit_policy_conflict", 409);
      const consent =
        change.onLimit === "prepaid"
          ? PREPAID_CONSENT_REVISION
          : change.onLimit === "on-demand"
            ? (change.consentRevision as string)
            : null;
      let accepted: Awaited<ReturnType<StripeOnDemandService["verifyConsent"]>> | undefined;
      if (change.onLimit === "on-demand") {
        validateOnDemandCommand(change);
        if (!onDemand) fail("limit_mode_unavailable", 409);
        if (!(await sql.query("SELECT 1 FROM orgs WHERE id=?", [org])).length)
          fail("not_found", 404);
        let terms: ReturnType<typeof parseOrgOnDemandTerms>;
        try {
          terms = parseOrgOnDemandTerms(onDemand.terms);
        } catch {
          fail("billing_policy_unavailable", 503);
        }
        try {
          validateOrgOnDemandCashCap(terms, change.cashCapMinor);
        } catch {
          fail("invalid_cash_cap", 400);
        }
        if (
          terms.termsRevision !== change.termsRevision ||
          terms.consentRevision !== change.consentRevision
        )
          fail("invalid_limit_policy", 400);
        try {
          accepted = await onDemand.verifyConsent({
            organizationId: org,
            authorizedPrincipal: change.authorizedPrincipal,
            termsRevision: change.termsRevision,
            consentRevision: change.consentRevision,
            cashCapMinor: change.cashCapMinor,
            paymentMethodId: change.paymentMethodId,
            ...(change.setupIntentId === undefined ? {} : { setupIntentId: change.setupIntentId }),
          });
        } catch {
          fail("billing_policy_unavailable", 503);
        }
      }
      at = now();
      const result: OrgLimitPolicyView = {
        onLimit: change.onLimit,
        capabilities: available,
        consentRevision: consent,
        cashCapMinor: change.onLimit === "on-demand" ? (change.cashCapMinor as number) : null,
        ...orgCashCapPeriod(at),
      };
      let persisted: OrgLimitPolicyView | StripeOnDemandConsentEnvelope = result;
      if (accepted) {
        try {
          persisted = parseStripeOnDemandConsentEnvelope({
            kind: "org-limit-policy-consent-v1",
            version: 1,
            publicResult: result,
            policyVersion: version,
            authorizedPrincipal: change.authorizedPrincipal,
            acceptedAt: at,
            acceptedTerms: accepted.acceptedTerms,
            selectedCardProof: accepted.selectedCardProof,
          });
        } catch {
          fail("billing_policy_unavailable", 503);
        }
      }
      if (accepted)
        consentCommand(
          {
            org_id: org,
            ref: change.reference,
            authorized_principal: change.authorizedPrincipal,
            fingerprint,
            result_json: canonicalJson(persisted),
            created_at: at,
          },
          org,
        );
      const id = `guard_${crypto.randomUUID()}`;
      const statements: SqlStatement[] = [
        guard(
          id,
          `COALESCE((SELECT policy_version FROM org_wallet_limit_policies WHERE org_id = ?), 0) = ?
            AND (?=1 OR NOT EXISTS (SELECT 1 FROM org_wallet_cash_exposures WHERE org_id = ? AND status = 'reserved'))`,
          [org, originalVersion, Number(change.onLimit === "stop" && onDemand !== undefined), org],
        ),
        {
          sql: "INSERT INTO org_wallet_limit_policy_commands (org_id, ref, authorized_principal, fingerprint, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          params: [
            org,
            change.reference,
            change.authorizedPrincipal,
            fingerprint,
            canonicalJson(persisted),
            at,
          ],
        },
        {
          sql: `INSERT INTO org_wallet_limit_policies (org_id, on_limit, policy_version, consent_revision, cash_cap_minor, authorized_principal, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (org_id) DO UPDATE SET on_limit = excluded.on_limit,
            policy_version = excluded.policy_version, consent_revision = excluded.consent_revision,
            cash_cap_minor = excluded.cash_cap_minor, authorized_principal = excluded.authorized_principal,
            updated_at = excluded.updated_at`,
          params: [
            org,
            change.onLimit,
            version,
            consent,
            result.cashCapMinor,
            change.authorizedPrincipal,
            at,
          ],
        },
        // Version zero has no policy or prepared cash command to withdraw.
        ...(change.onLimit === "stop" && onDemand && originalVersion > 0
          ? onDemand.prepareWithdrawalStatements({
              organizationId: org,
              fromVersion: originalVersion,
              toVersion: version,
              instant: at,
            })
          : []),
        cleanup(id),
      ];
      try {
        await sql.batch(statements);
      } catch (error) {
        if (!(error instanceof SqlError)) throw error;
        const committed = await command(org, change.reference, fingerprint);
        if (committed) return committed;
        if (error.code === "constraint") fail("limit_policy_conflict", 409);
        fail("billing_policy_unavailable", 503);
      }
      return result;
    },
    async prepareAdmission(org) {
      reference(org);
      const row = await policy(org);
      const available = capabilities();
      if (row?.on_limit === "on-demand" && available["on-demand"])
        await readOrgOnDemandConsent({ sql, organizationId: org });
      const current = view(row, now(), available);
      const version = row ? Number(row.policy_version) : 0;
      const id = `guard_${crypto.randomUUID()}`;
      return {
        onLimit: current.onLimit as "stop" | "prepaid" | "on-demand",
        policyVersion: version,
        consentRevision: current.consentRevision,
        allowPurchasedCredit: current.onLimit === "prepaid" || current.onLimit === "on-demand",
        guard: guard(
          id,
          "COALESCE((SELECT policy_version FROM org_wallet_limit_policies WHERE org_id = ?), 0) = ?",
          [org, version],
        ),
        cleanup: cleanup(id),
      };
    },
    async observeUsageSummary(summary) {
      const warnings = usageWarnings(summary);
      if (!warnings.length) return;
      const at = now();
      await sql.batch(
        warnings.map((warning) => ({
          sql: `INSERT INTO org_wallet_usage_warnings
          (org_id, period_start, period_end, threshold_basis_points, payload_json, state, claim_token, claim_until, created_at, delivered_at)
          VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, NULL)
          ON CONFLICT (org_id, period_start, period_end, threshold_basis_points) DO NOTHING`,
          params: [
            warning.organizationId,
            warning.periodStart,
            warning.periodEnd,
            warning.thresholdBasisPoints,
            canonicalJson(warning),
            at,
          ],
        })),
      );
    },
    warningStatements: prepareUsageWarningStatements,
    async dispatchWarnings(transport, limit = 20) {
      // Resolve a concrete transport before querying or claiming. No optional no-op callback.
      if (!transport || typeof transport.deliver !== "function")
        fail("warning_transport_unavailable", 503);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail("invalid_limit", 400);
      const at = now();
      const due = await sql.query(
        `SELECT * FROM org_wallet_usage_warnings WHERE state = 'pending'
          OR (state = 'dispatching' AND claim_until <= ?)
          ORDER BY created_at, org_id, period_start, threshold_basis_points LIMIT ?`,
        [at, limit],
      );
      let delivered = 0;
      for (const row of due) {
        const warning = decodeWarning(row);
        const token = `warning_${crypto.randomUUID()}`;
        const claimedAt = now();
        const until = new Date(Date.parse(claimedAt) + 60_000).toISOString();
        const keyParams = [
          warning.organizationId,
          warning.periodStart,
          warning.periodEnd,
          warning.thresholdBasisPoints,
        ];
        const claim = await sql.run(
          `UPDATE org_wallet_usage_warnings SET state = 'dispatching', claim_token = ?, claim_until = ?
          WHERE org_id = ? AND period_start = ? AND period_end = ? AND threshold_basis_points = ?
            AND (state = 'pending' OR (state = 'dispatching' AND claim_until <= ?))`,
          [token, until, ...keyParams, claimedAt],
        );
        if (claim.changes !== 1) continue;
        const acknowledgement = await transport.deliver(warning, warningKey(warning));
        if (
          !acknowledgement ||
          typeof acknowledgement.deliveryReference !== "string" ||
          !acknowledgement.deliveryReference
        )
          fail("warning_delivery_unacknowledged", 503);
        const finished = await sql.run(
          `UPDATE org_wallet_usage_warnings SET state = 'delivered', claim_token = NULL, claim_until = NULL, delivered_at = ?
          WHERE org_id = ? AND period_start = ? AND period_end = ? AND threshold_basis_points = ?
            AND state = 'dispatching' AND claim_token = ?`,
          [now(), ...keyParams, token],
        );
        if (finished.changes === 1) delivered += 1;
      }
      return delivered;
    },
  };
}

/**
 * Read the post-mutation entitlement inside the caller's batch. In particular,
 * a hold which crosses 80% and is released before the next GET still records
 * the original warning. A missing current grant during old-period terminal
 * settlement does not manufacture an entitlement or block that settlement.
 */
function prepareUsageWarningStatements(input: {
  readonly organizationId: string;
  readonly instant: string;
  readonly summaryRead: SqlStatement;
}): readonly SqlStatement[] {
  reference(input.organizationId);
  instant(input.instant);
  const period = orgCashCapPeriod(input.instant);
  const freeRef = `free:${input.organizationId}:${input.instant.slice(0, 7)}`;
  const params = input.summaryRead.params ?? [];
  if (params.length + 5 > 100) fail("billing_policy_unavailable", 503);
  return [
    {
      sql: `WITH raw_summary AS (${input.summaryRead.sql}),
      warning_context AS (SELECT ? AS org, ? AS month_start, ? AS month_end, ? AS free_ref, ? AS instant),
      entitlement AS (
        SELECT r.*, c.instant,
          CASE WHEN paid_count = 1 THEN paid_amount ELSE snapshot_amount END AS original,
          CASE WHEN paid_count = 1 THEN paid_revoked ELSE 0 END AS revoked,
          CASE WHEN paid_count = 1 THEN paid_start ELSE month_start END AS period_start,
          CASE WHEN paid_count = 1 THEN paid_end ELSE month_end END AS period_end,
          CASE WHEN paid_count = 1 THEN 'paid' ELSE 'free' END AS period_kind
        FROM raw_summary r CROSS JOIN warning_context c
        WHERE (SELECT COUNT(*) FROM raw_summary) = 1
          AND org_id = c.org AND snapshot_ref = c.free_ref AND snapshot_policy = 'usd-micros-v2'
          AND typeof(paid_count) = 'integer' AND paid_count IN (0, 1) AND pending_fence = 0
          AND typeof(snapshot_amount) = 'integer' AND snapshot_amount BETWEEN 0 AND 9007199254740991
          AND snapshot_amount = tariff_amount AND snapshot_revision = tariff_revision
          AND snapshot_end = month_end AND tariff_end = month_end
          AND (additional_min IS NULL OR (typeof(additional_min) = 'integer' AND additional_min >= 0))
          AND typeof(purchased_available) = 'integer' AND purchased_available BETWEEN 0 AND 9007199254740991
          AND typeof(direct_available) = 'integer' AND direct_available BETWEEN 0 AND 9007199254740991
          AND (paid_count = 0 OR (paid_kind = 'plan-included' AND paid_class = 'subscription' AND typeof(paid_ref) = 'text'))
      ),
      checked AS (
        SELECT *, original - revoked AS net FROM entitlement
        WHERE typeof(original) = 'integer' AND original BETWEEN 0 AND 9007199254740991
          AND typeof(revoked) = 'integer' AND revoked BETWEEN 0 AND original
          AND typeof(used_micros) = 'integer' AND used_micros BETWEEN 0 AND original
          AND typeof(held_micros) = 'integer' AND held_micros BETWEEN 0 AND original - used_micros
          AND period_start <= instant AND period_end > instant AND period_start < period_end
          AND strftime('%Y-%m-%dT%H:%M:%fZ', period_start) = period_start
          AND strftime('%Y-%m-%dT%H:%M:%fZ', period_end) = period_end
          AND ((original = 0 AND lot_amount IS NULL) OR
            (original > 0 AND lot_kind = 'plan-included' AND lot_amount = original AND lot_end = period_end
              AND lot_class = CASE WHEN paid_count = 1 THEN 'subscription' ELSE 'free' END))
      ),
      thresholds(basis_points, numerator, denominator) AS (VALUES (8000, 4, 5), (9500, 19, 20))
      INSERT INTO org_wallet_usage_warnings
        (org_id, period_start, period_end, threshold_basis_points, payload_json, state,
         claim_token, claim_until, created_at, delivered_at)
      SELECT org_id, period_start, period_end, basis_points,
        json_object('organizationId', org_id, 'periodKind', period_kind,
          'periodStart', period_start, 'periodEnd', period_end, 'thresholdBasisPoints', basis_points,
          'effectiveIncludedMicros', CAST(net AS TEXT), 'usedMicros', CAST(used_micros AS TEXT),
          'heldMicros', CAST(held_micros AS TEXT), 'nextResetAt', period_end),
        'pending', NULL, NULL, instant, NULL
      FROM checked CROSS JOIN thresholds
      WHERE net > 0 AND used_micros + held_micros >=
        (net / denominator) * numerator + ((net % denominator) * numerator + denominator - 1) / denominator
      ON CONFLICT (org_id, period_start, period_end, threshold_basis_points) DO NOTHING`,
      params: [
        ...params,
        input.organizationId,
        period.periodStart,
        period.periodEnd,
        freeRef,
        input.instant,
      ],
    },
  ];
}

function usageWarnings(summary: OrgUsageSummary): OrgUsageWarning[] {
  if (summary.currency !== "USD" || summary.unit !== "USD-micros")
    fail("billing_policy_unavailable", 503);
  reference(summary.organizationId);
  instant(summary.periodStart);
  instant(summary.periodEnd);
  instant(summary.nextResetAt);
  if (summary.periodStart >= summary.periodEnd || !["free", "paid"].includes(summary.periodKind))
    fail("billing_policy_unavailable", 503);
  safeAmount(summary.effectiveIncludedMicros);
  safeAmount(summary.usedMicros);
  safeAmount(summary.heldMicros);
  if (summary.effectiveIncludedMicros === 0) return [];
  const exposure = BigInt(summary.usedMicros) + BigInt(summary.heldMicros);
  if (exposure > BigInt(Number.MAX_SAFE_INTEGER)) fail("billing_policy_unavailable", 503);
  return ([8000, 9500] as const)
    .filter(
      (threshold) =>
        exposure * 10_000n >= BigInt(summary.effectiveIncludedMicros) * BigInt(threshold),
    )
    .map((thresholdBasisPoints) => ({
      organizationId: summary.organizationId,
      periodKind: summary.periodKind,
      periodStart: summary.periodStart,
      periodEnd: summary.periodEnd,
      thresholdBasisPoints,
      effectiveIncludedMicros: String(summary.effectiveIncludedMicros),
      usedMicros: String(summary.usedMicros),
      heldMicros: String(summary.heldMicros),
      nextResetAt: summary.nextResetAt,
    }));
}

function decodeWarning(row: Row): OrgUsageWarning {
  let warning: OrgUsageWarning;
  try {
    warning = JSON.parse(String(row.payload_json)) as OrgUsageWarning;
  } catch {
    return fail("billing_policy_unavailable", 503);
  }
  if (
    !warning ||
    typeof warning !== "object" ||
    warning.organizationId !== row.org_id ||
    warning.periodStart !== row.period_start ||
    warning.periodEnd !== row.period_end ||
    warning.thresholdBasisPoints !== row.threshold_basis_points
  )
    fail("billing_policy_unavailable", 503);
  reference(warning.organizationId);
  instant(warning.periodStart);
  instant(warning.periodEnd);
  instant(warning.nextResetAt);
  if (
    warning.periodStart >= warning.periodEnd ||
    (warning.periodKind !== "free" && warning.periodKind !== "paid") ||
    (warning.thresholdBasisPoints !== 8000 && warning.thresholdBasisPoints !== 9500)
  )
    fail("billing_policy_unavailable", 503);
  try {
    parseUnsignedMicros(warning.effectiveIncludedMicros);
    parseUnsignedMicros(warning.usedMicros);
    parseUnsignedMicros(warning.heldMicros);
  } catch (error) {
    if (error instanceof MoneyError) fail("billing_policy_unavailable", 503);
    throw error;
  }
  return warning;
}

function warningKey(warning: OrgUsageWarning): string {
  return canonicalJson([
    "org-usage-warning-v1",
    warning.organizationId,
    warning.periodStart,
    warning.periodEnd,
    warning.thresholdBasisPoints,
  ]);
}
