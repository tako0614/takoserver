import type {
  ExternalIdentityVerifier,
  IdentityProvider,
  SingleUseCredential,
} from "./auth-contract.ts";
import { base64UrlDecode } from "./json.ts";
import type { FundingSettlementVerifier } from "./ledger.ts";
import type { Clock } from "./ports.ts";

/**
 * Sign-in and funding, backed by the operator's own signature.
 *
 * Takoserver needs two facts it cannot determine for itself: who a caller is,
 * and how much money arrived. In a finished product those come from an identity
 * provider and a payment provider. Neither is configured yet, and inventing a
 * stub that answers "yes" would be worse than having nothing — it would look
 * like a working product while accepting anyone and crediting any amount.
 *
 * These verifiers are the honest interim: the operator signs an assertion
 * offline with a key whose public half is configured here, and Takoserver
 * accepts exactly what that signature says. It is not an identity provider and
 * it is not a payment provider; it is the operator vouching, in a form the
 * server can check and a third party cannot forge.
 *
 * Assertions are short-lived and single-purpose. A sign-in assertion names its
 * canonical Host audience, so it cannot be replayed at another deployment, and
 * it opens at most one session at this one: the verifier names the signed
 * payload as a single-use key and the session exchange spends it. A funding
 * assertion names its organization, so one cannot be redirected at another,
 * and its funding reference makes the ledger credit it exactly once no matter
 * how many times it is presented.
 */

const MAX_ASSERTION_BYTES = 8 * 1_024;

export interface OperatorCredentialOptions {
  /** Public half of the operator key, as an Ed25519 JWK. */
  readonly publicKeyJwk: { readonly kty: string; readonly crv: string; readonly x: string };
  readonly clock?: Clock;
  /** Longest an assertion may remain valid after it was issued. */
  readonly maxLifetimeSeconds?: number;
}

export interface OperatorIdentityCredentialOptions extends OperatorCredentialOptions {
  /** Exact bare Host origin this sign-in assertion must name and address. */
  readonly audience: string;
}

export class OperatorAssertionError extends Error {
  constructor(
    readonly code:
      | "malformed"
      | "invalid_signature"
      | "expired"
      | "wrong_purpose"
      | "wrong_audience",
  ) {
    super(code);
    this.name = "OperatorAssertionError";
  }
}

interface Verified {
  readonly purpose: string;
  readonly claims: Record<string, unknown>;
  /** The exact signed bytes; the signature covers this string and nothing else. */
  readonly signedPayload: string;
  readonly expiresAtEpochSeconds: number;
}

/**
 * Where a spent sign-in assertion is remembered until it expires.
 *
 * The key is the digest of the signed payload, not of the whole string: the
 * signature covers exactly that payload, and canonical base64url decoding
 * leaves no second spelling of either half.
 */
export const OPERATOR_SIGN_IN_SINGLE_USE_NAMESPACE = "operator-sign-in";

export interface OperatorPurposeVerifier {
  verify(assertion: string, purpose: string): Promise<Readonly<Record<string, unknown>>>;
}

/** Verifies one bounded offline operator assertion without granting product sign-in/funding. */
export function createOperatorPurposeVerifier(
  options: OperatorCredentialOptions,
): OperatorPurposeVerifier {
  const verify = createVerifier(options);
  return {
    async verify(assertion, purpose) {
      return structuredClone((await verify(assertion, purpose)).claims);
    },
  };
}

function createVerifier(options: OperatorCredentialOptions) {
  const clock = options.clock ?? (() => new Date());
  const maxLifetime = options.maxLifetimeSeconds ?? 900;
  let imported: Promise<CryptoKey> | null = null;

  const key = (): Promise<CryptoKey> => {
    imported ??= crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", x: options.publicKeyJwk.x, key_ops: ["verify"], ext: true },
      "Ed25519",
      false,
      ["verify"],
    );
    return imported;
  };

  return async function verify(assertion: string, purpose: string): Promise<Verified> {
    if (typeof assertion !== "string" || assertion.length > MAX_ASSERTION_BYTES) {
      throw new OperatorAssertionError("malformed");
    }
    const [payloadPart, signaturePart, ...rest] = assertion.split(".");
    if (!payloadPart || !signaturePart || rest.length > 0) {
      throw new OperatorAssertionError("malformed");
    }
    const payloadBytes = base64UrlDecode(payloadPart);
    const signature = base64UrlDecode(signaturePart);
    if (!payloadBytes || !signature) throw new OperatorAssertionError("malformed");

    const verified = await crypto.subtle
      .verify(
        "Ed25519",
        await key(),
        signature as unknown as BufferSource,
        new TextEncoder().encode(payloadPart),
      )
      .catch(() => false);
    if (!verified) throw new OperatorAssertionError("invalid_signature");

    let claims: unknown;
    try {
      claims = JSON.parse(new TextDecoder().decode(payloadBytes));
    } catch {
      throw new OperatorAssertionError("malformed");
    }
    if (typeof claims !== "object" || claims === null || Array.isArray(claims)) {
      throw new OperatorAssertionError("malformed");
    }
    const record = claims as Record<string, unknown>;
    if (record.purpose !== purpose) throw new OperatorAssertionError("wrong_purpose");

    const issuedAt = record.iat;
    const expiresAt = record.exp;
    if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)) {
      throw new OperatorAssertionError("malformed");
    }
    const now = Math.floor(clock().getTime() / 1_000);
    if (
      (expiresAt as number) <= now ||
      (issuedAt as number) > now + 30 ||
      (expiresAt as number) <= (issuedAt as number) ||
      (expiresAt as number) - (issuedAt as number) > maxLifetime
    ) {
      throw new OperatorAssertionError("expired");
    }
    return {
      purpose,
      claims: record,
      signedPayload: payloadPart,
      expiresAtEpochSeconds: expiresAt as number,
    };
  };
}

/** Accepts a sign-in the operator vouched for. */
export function createOperatorIdentity(
  options: OperatorIdentityCredentialOptions,
): ExternalIdentityVerifier {
  const verify = createVerifier(options);
  const audience = canonicalOperatorAudience(options.audience);
  return {
    async verify({ provider, assertion, audience: requestAudience }) {
      const { claims, signedPayload, expiresAtEpochSeconds } = await verify(assertion, "sign-in");
      if (requestAudience !== audience || claims.aud !== audience) {
        throw new OperatorAssertionError("wrong_audience");
      }
      if (claims.provider !== provider) throw new OperatorAssertionError("wrong_purpose");
      const providerSubject = claims.subject;
      const email = claims.email;
      const displayName = claims.displayName;
      if (
        typeof providerSubject !== "string" ||
        typeof email !== "string" ||
        typeof displayName !== "string"
      ) {
        throw new OperatorAssertionError("malformed");
      }
      return {
        providerSubject,
        email,
        displayName,
        singleUse: {
          namespace: OPERATOR_SIGN_IN_SINGLE_USE_NAMESPACE,
          digest: await sha256Hex(signedPayload),
          expiresAtEpochSeconds,
        },
      };
    },
  };
}

/** The one purpose an operator signs to run the payment reconcile pass now. */
export const OPERATOR_PAYMENTS_RECONCILE_PURPOSE = "payments-reconcile";

/** Where spent reconcile assertions are remembered, apart from sign-in's. */
export const OPERATOR_PAYMENTS_RECONCILE_SINGLE_USE_NAMESPACE = "operator-payments-reconcile";

/**
 * The assertion is signed immediately before it is presented, so it lives a
 * minute, like the integration bootstrap proof signed by the same key.
 */
export const OPERATOR_PAYMENTS_RECONCILE_MAX_LIFETIME_SECONDS = 60;

const OPERATOR_PAYMENTS_RECONCILE_CLAIMS = ["aud", "exp", "iat", "jti", "purpose"] as const;
const OPERATOR_ASSERTION_NONCE = /^[A-Za-z0-9_-]{16,128}$/u;

export interface OperatorPaymentsReconcileVerifier {
  /** The verified assertion's single-use key; the caller spends it before acting. */
  verify(assertion: string): Promise<SingleUseCredential>;
}

/**
 * Accepts the operator's request to run the payment reconcile pass now.
 *
 * The pass is the scheduled one, run on demand. It credits only what the
 * processor itself reports as settled, through the same funding reference
 * every other path uses, so it needs no funding authority: the caller names
 * no organization, amount or reference. It does cross every organization,
 * which is why no session or API key may start it. The operator identity key
 * signs it, because that key already vouches for anyone's sign-in here; this
 * purpose adds no reach that key lacks.
 *
 * The assertion names this Host as its audience, carries a nonce and exactly
 * these claims, lives at most a minute, and is single-use: the verifier names
 * its signed payload as the key the route spends before the pass runs.
 */
export function createOperatorPaymentsReconcileVerifier(
  options: Omit<OperatorIdentityCredentialOptions, "maxLifetimeSeconds">,
): OperatorPaymentsReconcileVerifier {
  const verify = createVerifier({
    ...options,
    maxLifetimeSeconds: OPERATOR_PAYMENTS_RECONCILE_MAX_LIFETIME_SECONDS,
  });
  const audience = canonicalOperatorAudience(options.audience);
  return {
    async verify(assertion) {
      const { claims, signedPayload, expiresAtEpochSeconds } = await verify(
        assertion,
        OPERATOR_PAYMENTS_RECONCILE_PURPOSE,
      );
      if (claims.aud !== audience) throw new OperatorAssertionError("wrong_audience");
      const keys = Object.keys(claims).sort();
      if (
        keys.length !== OPERATOR_PAYMENTS_RECONCILE_CLAIMS.length ||
        keys.some((key, index) => key !== OPERATOR_PAYMENTS_RECONCILE_CLAIMS[index]) ||
        typeof claims.jti !== "string" ||
        !OPERATOR_ASSERTION_NONCE.test(claims.jti)
      ) {
        throw new OperatorAssertionError("malformed");
      }
      return {
        namespace: OPERATOR_PAYMENTS_RECONCILE_SINGLE_USE_NAMESPACE,
        digest: await sha256Hex(signedPayload),
        expiresAtEpochSeconds,
      };
    },
  };
}

async function sha256Hex(value: string): Promise<`sha256:${string}`> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function canonicalOperatorAudience(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("operator identity audience must be one canonical bare Host origin");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (
    url.origin !== value ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new TypeError("operator identity audience must be one canonical bare Host origin");
  }
  return value;
}

/** Accepts a wallet credit the operator vouched for. */
export function createOperatorSettlement(
  options: OperatorCredentialOptions,
): FundingSettlementVerifier {
  const verify = createVerifier(options);
  return {
    async verify({ organizationId, settlementProof }) {
      const { claims } = await verify(settlementProof, "funding");
      // The assertion names the organization it credits, so one cannot be
      // redirected at another wallet.
      if (claims.organizationId !== organizationId) {
        throw new OperatorAssertionError("wrong_purpose");
      }
      const fundingRef = claims.fundingRef;
      const amountMinor = claims.amountMinor;
      if (
        typeof fundingRef !== "string" ||
        fundingRef.length === 0 ||
        !Number.isSafeInteger(amountMinor) ||
        (amountMinor as number) <= 0 ||
        claims.currency !== "USD"
      ) {
        throw new OperatorAssertionError("malformed");
      }
      return { fundingRef, amountMinor: amountMinor as number, currency: "USD" };
    },
  };
}

/**
 * Every provider an operator assertion may vouch for.
 *
 * This is the one declaration of that set. The identity plane registers a
 * verifier for each entry and advertises exactly the same list, and the
 * organization API key surface refuses an operator identity naming anything
 * outside it. It used to be a constant nothing read while `resolveIdentity`
 * registered the literal `"google:operator-assertion"` alone, so an
 * organization whose owner principal signs in under `github` had no reachable
 * way in at all and the Worker answered its own missing verifier with a 500.
 */
export const OPERATOR_PROVIDERS = [
  "google",
  "github",
] as const satisfies readonly IdentityProvider[];

export type OperatorProvider = (typeof OPERATOR_PROVIDERS)[number];

/** Whether an operator assertion can vouch for this provider at all. */
export function isOperatorProvider(value: unknown): value is OperatorProvider {
  return (OPERATOR_PROVIDERS as readonly string[]).includes(value as string);
}
