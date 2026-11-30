import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { PAYMENT_SETTING_VARIABLES } from "../../src/payment-settings.ts";
import type { PublicFormImplementationIdentity } from "../../src/public-worker-implementation.ts";
import {
  AUTH103_NATIVE_DEFINE,
  AUTH103_NATIVE_PROFILE_DEFINE,
  type Auth103NativeBuildSource,
  readAuth103NativeBuildDefine,
  readAuth103NativeBuildProfileDefine,
} from "./auth103-native-source.ts";
import { preflightError } from "./errors.ts";
import { REPOSITORY } from "./process.ts";
import { type DeployTarget, isArtifactBlobIoQuiescedTarget } from "./target.ts";

/**
 * A legacy Hosted edge is intentionally not part of `DeployTarget`.  Retirement
 * reads this opaque service identity from the authoritative predecessor and
 * carries it only through the named transition profile.
 */
export interface LegacyHostServiceBinding {
  readonly service: string;
  readonly entrypoint: string;
}

export interface WorkerConfigOptions {
  readonly path: string;
  readonly main: string;
  readonly commit: string;
  /** Checkout that owns the neutral wrangler.jsonc base. */
  readonly sourceRepositoryRoot?: string;
  /** Original checked build handle; a JSON/ref-shaped clone is not accepted. */
  readonly auth103NativeSource?: Auth103NativeBuildSource;
  readonly signingKeyId?: string;
  /**
   * Explicit immutable Version authority profile. JIT-enabled targets must
   * select either historical-pre-jit or provenance-bound-jit; no profile is
   * inferred from annotations or a target clone.
   */
  readonly authorityProfile?: WorkerVersionAuthorityProfile;
  /** Build-derived semantic identity embedded into the outer Worker bytes. */
  readonly formImplementationIdentity?: PublicFormImplementationIdentity;
  /** Exact final outer Worker artifact, kept separate from semantic identity. */
  readonly workerArtifactDigest?: `sha256:${string}`;
  /**
   * Transition-only legacy service binding.  Ordinary target realization never
   * supplies this field; it exists solely for the reviewed L→C profile.
   */
  readonly transitionServiceBinding?: LegacyHostServiceBinding;
  /**
   * Transition-only secret inventory override.  This keeps retirement able to
   * prove the observed legacy token without putting retired fields on the
   * normal target descriptor.
   */
  readonly transitionExpectedSecrets?: readonly string[];
  /**
   * `version-only` realizes only immutable Worker resources. It deliberately
   * omits routes, custom domains, workers.dev toggles and triggers so the
   * versions API cannot change topology during routine non-production work.
   */
  readonly topology?: WorkerConfigTopology;
}

export type WorkerConfigTopology = "normal" | "version-only";

export interface PublicWorkerProvenance {
  readonly sourceCommit: string;
  readonly artifactDigest: `sha256:${string}`;
}

/**
 * Exact immutable-Worker authority shape used by live inspectors. Historical
 * Versions may explicitly prove the absence of the five JIT bindings; current
 * Versions must carry their source/artifact provenance.
 */
export type WorkerVersionAuthorityProfile =
  | { readonly kind: "historical-pre-jit" }
  | { readonly kind: "provenance-bound-jit"; readonly provenance: PublicWorkerProvenance };

/**
 * Caller-selected authority shape for live inspection. A JIT selection may
 * omit provenance while the inspector binds it to the Version's canonical
 * annotation; upload/config realization always uses the concrete profile
 * above and therefore requires provenance.
 */
export type WorkerVersionAuthoritySelection =
  | { readonly kind: "historical-pre-jit" }
  | { readonly kind: "provenance-bound-jit"; readonly provenance?: PublicWorkerProvenance };

/**
 * Realizes one target into a caller-owned temporary path. The caller seals the
 * resulting config beside the exact bundle; this module never writes mutable
 * deploy state into the repository.
 */
export function writeWorkerConfig(target: DeployTarget, options: WorkerConfigOptions): string {
  if (!/^[0-9a-f]{40}$/u.test(options.commit)) {
    throw preflightError("Worker config requires one exact commit");
  }
  const neutral = readNeutralConfig(
    resolve(options.sourceRepositoryRoot ?? REPOSITORY, "wrangler.jsonc"),
  );
  assertNeutral(neutral);
  const authorityProfile = options.authorityProfile;
  if (
    authorityProfile?.kind === "provenance-bound-jit" &&
    authorityProfile.provenance.sourceCommit !== options.commit
  ) {
    throw preflightError("Worker config provenance must match its exact commit");
  }
  if (target.integrationE2eCredentialAuthority !== undefined && authorityProfile === undefined) {
    throw preflightError("JIT-enabled Worker config requires an explicit authority profile");
  }
  const { $schema: _schema, ...neutralConfigWithTopology } = neutral;
  const neutralConfig =
    options.topology === "version-only"
      ? Object.fromEntries(
          Object.entries(neutralConfigWithTopology).filter(
            ([key]) => !VERSION_ONLY_TOPOLOGY_KEYS.has(key),
          ),
        )
      : neutralConfigWithTopology;
  const signingKeyId = options.signingKeyId ?? effectiveSigningKeyId(target);
  const services = [
    // The selected shared-auth profile's financial identity proofs come only
    // from its Accounts Worker's named entrypoint; without the profile no
    // binding exists and the RP proof stays default-deny.
    ...(target.auth103NativeProfile === undefined
      ? []
      : [{ binding: "ACCOUNTS_FINANCIAL_PROOF", ...SHARED_AUTH_STAGING_ACCOUNTS_FINANCIAL_PROOF }]),
    ...(target.hostedBrowserBillingRpc === undefined
      ? []
      : [{ binding: "HOSTED_BROWSER_BILLING_RPC", ...HOSTED_BROWSER_BILLING_STAGING_RPC }]),
    ...(target.cloudflareProviderExecutor === undefined || isArtifactBlobIoQuiescedTarget(target)
      ? []
      : [
          {
            binding: "CLOUDFLARE_PROVIDER_EXECUTOR",
            service: target.cloudflareProviderExecutor.workerName,
            entrypoint: "CloudflareProviderExecutor",
          },
        ]),
    ...(options.transitionServiceBinding === undefined
      ? []
      : [
          {
            binding: legacyServiceBindingName(),
            service: options.transitionServiceBinding.service,
            entrypoint: options.transitionServiceBinding.entrypoint,
          },
        ]),
  ];
  const nativeOriginal = options.auth103NativeSource;
  const nativeDefine =
    nativeOriginal === undefined
      ? undefined
      : Object.freeze({
          source: readAuth103NativeBuildDefine(
            nativeOriginal,
            target,
            options.commit,
            options.sourceRepositoryRoot ?? REPOSITORY,
          ),
          profile: readAuth103NativeBuildProfileDefine(
            nativeOriginal,
            target,
            options.commit,
            options.sourceRepositoryRoot ?? REPOSITORY,
          ),
        });
  if (
    nativeDefine !== undefined &&
    neutralConfig.define !== undefined &&
    !isRecord(neutralConfig.define)
  )
    throw preflightError("Worker build defines must be an object");
  const variables = deploymentVariables(target, signingKeyId, authorityProfile, {
    ...(options.formImplementationIdentity === undefined
      ? {}
      : { formImplementationIdentity: options.formImplementationIdentity }),
    ...(options.workerArtifactDigest === undefined
      ? {}
      : { workerArtifactDigest: options.workerArtifactDigest }),
  });
  if (nativeDefine !== undefined && nativeDefine.source !== "null") {
    if (!isRecord(variables.vars)) throw preflightError("Worker variables must be an object");
    variables.vars.TAKOSERVER_SOURCE_COMMIT = options.commit;
    if (options.workerArtifactDigest !== undefined)
      variables.vars.TAKOSERVER_WORKER_ARTIFACT_DIGEST = options.workerArtifactDigest;
  }
  const realized = {
    ...neutralConfig,
    // The registered source-install SQL is sealed beside worker.js for the
    // owning D1 importer. Wrangler otherwise discovers that .sql sibling as
    // a Text module during --no-bundle upload.
    ...(target.auth103NativeProfile === "root-shared-auth-staging-v1"
      ? { find_additional_modules: false }
      : {}),
    name: target.workerName,
    main: options.main,
    account_id: target.accountId,
    d1_databases: [
      {
        binding: "STATE_DB",
        database_name: target.d1.databaseName,
        database_id: target.d1.databaseId,
      },
    ],
    r2_buckets: [{ binding: "OBJECTS", bucket_name: target.r2.bucketName }],
    ...(options.topology === "version-only"
      ? {}
      : serviceAddress(target.publicOrigin, target.aliases ?? [])),
    ...variables,
    ...(options.formImplementationIdentity === undefined && nativeDefine === undefined
      ? {}
      : {
          define: {
            ...(nativeDefine === undefined
              ? {}
              : {
                  ...(isRecord(neutralConfig.define) ? neutralConfig.define : {}),
                  [AUTH103_NATIVE_DEFINE]: nativeDefine.source,
                  [AUTH103_NATIVE_PROFILE_DEFINE]: nativeDefine.profile,
                }),
            ...(options.formImplementationIdentity === undefined
              ? {}
              : {
                  TAKOSERVER_BUILD_FORM_IMPLEMENTATION_DIGEST: JSON.stringify(
                    options.formImplementationIdentity.implementationDigest,
                  ),
                  TAKOSERVER_BUILD_FORM_CAPABILITY_DIGEST: JSON.stringify(
                    options.formImplementationIdentity.capabilityDigest,
                  ),
                  TAKOSERVER_BUILD_FORM_IMPLEMENTATION_PAYLOAD_DIGEST: JSON.stringify(
                    options.formImplementationIdentity.implementationPayloadDigest,
                  ),
                }),
          },
        }),
    ...(services.length === 0 ? {} : { services }),
    secrets: {
      required: options.transitionExpectedSecrets ?? expectedWorkerSecrets(target),
    },
  };
  writeFileSync(options.path, `${JSON.stringify(realized, null, 2)}\n`, { mode: 0o600 });
  return options.path;
}

const VERSION_ONLY_TOPOLOGY_KEYS = new Set([
  "routes",
  "route",
  "triggers",
  "workers_dev",
  "workers_dev_subdomain",
  "preview_urls",
  "custom_domains",
  "domains",
]);

function legacyServiceBindingName(): string {
  return ["HOST", "RUNTIME", "MATERIALIZER"].join("_");
}

export function effectiveSigningKeyId(target: DeployTarget): string {
  // `nextKeyId` is a rotation proposal, never routine desired state. Only the
  // signing-rotation surface may pass it explicitly to writeWorkerConfig.
  return target.signing.currentKeyId;
}

/** Public per-deployment values. Secret bytes never enter this object. */
export function deploymentVariables(
  target: DeployTarget,
  signingKeyId = effectiveSigningKeyId(target),
  authorityProfile?: WorkerVersionAuthorityProfile,
  implementation: {
    readonly formImplementationIdentity?: PublicFormImplementationIdentity;
    readonly workerArtifactDigest?: `sha256:${string}`;
  } = {},
): Record<string, unknown> {
  const vars: Record<string, string> = {
    PUBLIC_ORIGIN: target.publicOrigin,
    TAKOSERVER_SIGNING_KEY_ID: signingKeyId,
  };
  if (target.takoformV2 !== undefined) {
    vars.TAKOSERVER_TAKOFORM_V2_CONFIG = target.takoformV2.config;
  }
  if (target.artifactBlobIoMode !== undefined) {
    vars.TAKOSERVER_ARTIFACT_BLOB_IO_MODE = target.artifactBlobIoMode;
  }
  if (target.schemaMaintenanceMode !== undefined) {
    vars.TAKOSERVER_SCHEMA_MAINTENANCE_MODE = target.schemaMaintenanceMode;
  }
  if (target.moneyCutoverWriterPolicy !== undefined) {
    if (target.moneyCutoverWriterEpoch === undefined)
      throw preflightError("selected money Writer epoch is missing");
    vars.TAKOSERVER_ENVIRONMENT = target.environment;
    vars.TAKOSERVER_MONEY_CUTOVER_WRITER_POLICY = target.moneyCutoverWriterPolicy;
    vars.TAKOSERVER_MONEY_CUTOVER_WRITER_EPOCH = target.moneyCutoverWriterEpoch;
  }
  if (target.consoleOrigin !== undefined) vars.TAKOSERVER_CONSOLE_ORIGIN = target.consoleOrigin;
  if (target.googleClientId !== undefined) vars.GOOGLE_CLIENT_ID = target.googleClientId;
  if (target.takosId !== undefined) {
    vars.TAKOS_ID_ISSUER = target.takosId.issuer;
    vars.TAKOS_ID_CLIENT_ID = target.takosId.clientId;
  }
  if (target.stripeCheckout === true) vars.TAKOSERVER_STRIPE_CHECKOUT_ENABLED = "1";
  if (target.stripeWebhook === true) vars.TAKOSERVER_STRIPE_WEBHOOK_ENABLED = "1";
  if (target.billingConfig !== undefined) {
    vars.TAKOSERVER_BILLING_CONFIG = JSON.stringify(target.billingConfig);
  }
  if (target.hostedPricing !== undefined) {
    vars.TAKOSERVER_HOSTED_PRICING = target.hostedPricing;
  }
  if (target.hostedBilling !== undefined) {
    vars.TAKOSERVER_HOSTED_BILLING = target.hostedBilling.selector;
    vars.TAKOSERVER_STRIPE_MODE = target.hostedBilling.stripeMode;
    vars.TAKOSERVER_HOSTED_BILLING_ACCOUNT_ID = target.hostedBilling.accountId;
    vars.TAKOSERVER_HOSTED_BILLING_AUTHORITY = target.hostedBilling.billingAuthority;
    if (target.hostedBilling.onDemand !== undefined) {
      vars.TAKOSERVER_HOSTED_BILLING_ON_DEMAND = JSON.stringify(target.hostedBilling.onDemand);
    }
  }
  for (const [setting, variable] of Object.entries(PAYMENT_SETTING_VARIABLES)) {
    const value = target.stripeSettings?.[setting as keyof typeof PAYMENT_SETTING_VARIABLES];
    if (value !== undefined) vars[variable] = String(value);
  }
  if (target.aiModels !== undefined) vars.TAKOSERVER_AI_MODELS = JSON.stringify(target.aiModels);
  if (target.objectBucketSupplies !== undefined) {
    vars.TAKOSERVER_OBJECT_BUCKET_SUPPLIES = JSON.stringify(target.objectBucketSupplies);
  }
  if (target.edgeSupplies !== undefined) {
    vars.TAKOSERVER_EDGE_SUPPLIES = JSON.stringify(target.edgeSupplies);
  }
  if (target.formAuthority !== undefined && implementation.workerArtifactDigest !== undefined) {
    vars.TAKOSERVER_WORKER_ARTIFACT_DIGEST = implementation.workerArtifactDigest;
  }
  if (target.cloudflareProviderExecutor !== undefined) {
    vars.TAKOSERVER_MANAGED_BASE_DOMAIN = target.cloudflareProviderExecutor.managedBaseDomain;
  }
  if (target.operatorIdentity !== undefined) {
    vars.OPERATOR_IDENTITY_PUBLIC_JWK = JSON.stringify(target.operatorIdentity.publicJwk);
  }
  if (
    target.integrationE2eCredentialAuthority !== undefined &&
    authorityProfile?.kind !== "historical-pre-jit"
  ) {
    if (target.environment !== "integration") {
      throw preflightError("integration E2E credential authority config is integration-only");
    }
    const exact = exactPublicWorkerProvenance(
      authorityProfile?.kind === "provenance-bound-jit" ? authorityProfile.provenance : undefined,
    );
    if (
      implementation.workerArtifactDigest !== undefined &&
      implementation.workerArtifactDigest !== exact.artifactDigest
    ) {
      throw preflightError("public Worker artifact identity differs from JIT provenance");
    }
    vars.TAKOSERVER_ENVIRONMENT = "integration";
    vars.TAKOSERVER_INTEGRATION_E2E_API_KEY_PUBLIC_JWK = JSON.stringify(
      target.integrationE2eCredentialAuthority.publicJwk,
    );
    vars.TAKOSERVER_INTEGRATION_E2E_ORGANIZATION_ID =
      target.integrationE2eCredentialAuthority.organizationId;
    vars.TAKOSERVER_SOURCE_COMMIT = exact.sourceCommit;
    vars.TAKOSERVER_WORKER_ARTIFACT_DIGEST = exact.artifactDigest;
  }
  return { vars };
}

function exactPublicWorkerProvenance(
  value: PublicWorkerProvenance | undefined,
): PublicWorkerProvenance {
  if (
    value === undefined ||
    !/^[0-9a-f]{40}$/u.test(value.sourceCommit) ||
    !/^sha256:[0-9a-f]{64}$/u.test(value.artifactDigest)
  ) {
    throw preflightError(
      "integration E2E credential authority requires exact Worker source/artifact provenance",
    );
  }
  return value;
}

/** The Accounts Worker entrypoint behind `root-shared-auth-staging-v1` (same account). */
export const SHARED_AUTH_STAGING_ACCOUNTS_FINANCIAL_PROOF = Object.freeze({
  service: "takosumi-auth-staging",
  entrypoint: "AccountsFinancialProof",
} as const);

/** The optional Hosted browser billing supplier (same account, fixed entrypoint). */
export const HOSTED_BROWSER_BILLING_STAGING_RPC = Object.freeze({
  service: "takosumi-hosted-staging",
  entrypoint: "HostedBrowserBillingEntrypoint",
} as const);

/** Names only; Cloudflare never returns or receives secret bytes here. */
export function expectedWorkerSecrets(target: DeployTarget): readonly string[] {
  const names = new Set<string>(["TAKOSERVER_SIGNING_KEY"]);
  if (target.auth103NativeProfile === "root-shared-auth-staging-v1") {
    names.add("TAKOSERVER_SHARED_AUTH_CLIENT_SECRET");
    names.add("TAKOSERVER_SHARED_AUTH_SESSION_ENCRYPTION_KEY");
  }
  if (target.takoformV2 !== undefined) names.add("TAKOSERVER_TAKOFORM_V2_CURSOR_KEY");
  if (target.edgeSupplies !== undefined) {
    names.add("TAKOSERVER_RUNTIME_INPUT_SEAL_KEYRING");
  }
  if (target.stripeCheckout === true || target.hostedBilling !== undefined)
    names.add("STRIPE_SECRET_KEY");
  if (target.stripeWebhook === true || target.hostedBilling !== undefined)
    names.add("STRIPE_WEBHOOK_SECRET");
  return [...names].sort();
}

interface NeutralConfig extends Record<string, unknown> {
  readonly name: string;
}

function readNeutralConfig(path: string): NeutralConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw preflightError("wrangler.jsonc must stay comment-free JSON");
  }
  if (!isRecord(parsed) || typeof parsed.name !== "string") {
    throw preflightError("wrangler.jsonc must declare a string `name`");
  }
  return parsed as NeutralConfig;
}

function assertNeutral(neutral: Record<string, unknown>): void {
  for (const forbidden of [
    "account_id",
    "routes",
    "route",
    "vars",
    "services",
    "secrets",
    "annotations",
    "workers_dev_subdomain",
  ]) {
    if (forbidden in neutral) {
      throw preflightError(
        `wrangler.jsonc must stay target-neutral but declares ${JSON.stringify(forbidden)}`,
      );
    }
  }
  for (const [field, key] of [
    ["d1_databases", "database_id"],
    ["r2_buckets", "bucket_name"],
  ] as const) {
    const entries = neutral[field];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (isRecord(entry) && key in entry) {
        throw preflightError(`wrangler.jsonc must not pin ${field}[].${key}`);
      }
    }
  }
}

function serviceAddress(
  publicOrigin: string,
  aliases: readonly string[] = [],
): Record<string, unknown> {
  const { hostname } = new URL(publicOrigin);
  if (hostname.endsWith(".workers.dev")) {
    if (aliases.length > 0) {
      throw preflightError("a workers.dev origin cannot carry aliases; name a real origin first");
    }
    return { workers_dev: true, preview_urls: false };
  }
  return {
    workers_dev: false,
    preview_urls: false,
    routes: [hostname, ...aliases].map((pattern) => ({ pattern, custom_domain: true })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
