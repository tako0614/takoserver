export type IdentityProvider = "takos-id" | "google" | "github";

/**
 * How a caller may sign in here, as the console needs to hear it.
 *
 * `method` is the part that matters: the same provider is reached one way when
 * a real OAuth client is configured and another way when the operator is still
 * vouching by signature. Advertising the provider without the method leaves a
 * console to guess, and it will guess the one that looks finished.
 */
export interface IdentityProviderDescriptor {
  readonly id: IdentityProvider;
  readonly displayName: string;
  readonly method: "oidc" | "operator-assertion";
  /** Public OAuth client id, present only for `oidc`. */
  readonly clientId?: string;
  /** Exact OIDC issuer, when discovery rather than a provider-specific SDK owns sign-in. */
  readonly issuer?: string;
}

export interface ExternalIdentityVerifier {
  verify(input: {
    readonly provider: IdentityProvider;
    readonly assertion: string;
    /** Which advertised method produced the assertion. */
    readonly method?: IdentityProviderDescriptor["method"] | undefined;
    /** The value the caller asked the provider to embed in the token. */
    readonly nonce?: string | undefined;
    /** Configured public Host origin, for credentials bound to one canonical audience. */
    readonly audience?: string | undefined;
  }): Promise<{
    readonly providerSubject: string;
    readonly email: string;
    readonly displayName: string;
    readonly organizations?: readonly {
      readonly id: string;
      readonly name: string;
      readonly role: "owner" | "member";
    }[];
    /**
     * Present when the credential may open at most one session. The session
     * exchange spends it before issuing a bearer; read-only proofs do not.
     */
    readonly singleUse?: SingleUseCredential;
  }>;
}

export interface SingleUseCredential {
  /** Owner of the key space; spent keys of one namespace never collide with another's. */
  readonly namespace: string;
  /** `sha256:` digest of the exact bytes the credential's signature covers. */
  readonly digest: `sha256:${string}`;
  /** After this instant the verifier refuses the credential anyway. */
  readonly expiresAtEpochSeconds: number;
}

export type AuthErrorCode = "unauthenticated" | "permission_denied" | "not_found" | "invalid";

export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode) {
    super(code);
    this.name = "AuthError";
  }
}

export const API_KEY_SCOPES = [
  "ai:invoke",
  "catalog:read",
  "resources:read",
  "resources:write",
  "wallet:read",
  "wallet:write",
  "payments:write",
  "reseller:write",
  "usage:read",
  "usage:write",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/**
 * Exact observed token backend data, without the bearer. This is neither a
 * credential class nor current Financial permission; final owning CAS is separate.
 */
export interface CapturedAuthTokenRow {
  readonly tokenId: string;
  readonly digest: `sha256:${string}`;
  readonly kind: "session" | "api_key";
  readonly principalId: string;
  readonly organizationId: string | null;
  readonly scopesJson: string;
  readonly scopes: readonly ApiKeyScope[];
  readonly createdAt: string;
  readonly expiresAt: string;
}
