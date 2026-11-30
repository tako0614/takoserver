import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createActorResourceGraphReader } from "../src/actor-resource-graph.ts";
import { createAppResourceStoreBundle } from "../src/app.ts";
import { artifactBlobObjectKey } from "../src/artifact-blob-key.ts";
import { buildEdgeForms } from "../src/edge-forms.ts";
import { canonicalDigest } from "../src/json.ts";
import { createFileObjectStore } from "../src/objects-fs.ts";
import type { ObjectStore, Sql } from "../src/ports.ts";
import type { Provider } from "../src/provider-port.ts";
import {
  openSelfhostActorPublicRuntime,
  type SelfhostActorPublicRuntime,
} from "../src/selfhost-actor-public-runtime.ts";
import {
  hasExactSelfhostActorClosure,
  SELFHOST_IDENTITY_CAPABILITY_KINDS,
  SELFHOST_TLS_ENVIRONMENT,
  selfhostWorkerEndpointScheme,
} from "../src/selfhost-composition.ts";
import { resolveSelfhostDataRoot, SELFHOST_DEFAULT_DATA_ROOT } from "../src/selfhost-data-root.ts";
import {
  createSelfhostProductionFormAuthorityComposition,
  deriveSelfhostFormAuthorityCatalog,
} from "../src/selfhost-form-authority-composition.ts";
import {
  selfhostImplicitActorRuntime,
  selfhostPrivateSocketRoot,
} from "../src/selfhost-socket-layout.ts";
import { prepareSelfhostSocketRoot } from "../src/selfhost-socket-root.ts";
import { createSqliteSql } from "../src/sql-sqlite.ts";
import {
  createStandaloneProviderComposition,
  resolveStandaloneProviderMode,
} from "../src/standalone-provider-composition.ts";
import { createTakoformArtifacts } from "../src/takoform/artifacts/transport.ts";
import { currentTakoformCandidates } from "../src/takoform/current-candidates.ts";
import {
  readReleasedCoreVerifierIdentity,
  type TakoformCoreVerifierContainerNamespace,
} from "../src/takoform/form-authority-verification.ts";
import type {
  FormAuthorityApplyResult,
  FormAuthorityPlan,
  FormAuthorityPlanRequest,
} from "../src/takoform/host-admission-coordinator.ts";
import type { FormAuthorityEndpointConfiguration } from "../src/takoform/host-admission-endpoint.ts";
import { selfhostLifecycleCapabilityManifest } from "../src/takoform/implementation-catalog.ts";
import { loadPublisherSetClosure } from "../src/takoform/publisher-set-closure.ts";
import { selectClosedGraphWorkerd } from "../src/workerd-artifact.ts";
import { createWorkerdRuntime } from "../src/workerd-runtime.ts";
import { takoformCoreVerifierArtifactDigest } from "./deploy/form-authority.ts";

/**
 * Self-host Form admission.
 *
 * A fresh Bun self-host reads the same durable admission chain as the
 * Cloudflare Worker but has no route-less authority Worker to write it, so it
 * serves zero Forms until an operator records the publisher, checkpoint,
 * install, support, and activation events. This command is that operator
 * path. It imports the exact embedded publisher set (all 17 packages), has
 * every raw package, policy, trusted root, and checkpoint re-verified by the
 * released Takoform Core verifier, and activates the implemented subset for
 * one organization and Space. It never invents a Form: the closure shipped in
 * the running Takoserver build is the only package source.
 *
 *   bun scripts/selfhost-form-admission.ts <organizationId> <space> [--apply]
 *     [--data-root .takoserver] [--host-id http://localhost:8787]
 *     [--core-verifier http://127.0.0.1:8080]
 *
 * Reads and plans only, until `--apply`. Stop the Takoserver process first:
 * the file object store admits one writer at a time and refuses a second.
 * The released Core verifier is the `services/takoform-core-verifier` binary
 * started with the exact artifact digest this checkout computes; the command
 * refuses any verifier whose live identity differs.
 */
export interface SelfhostFormAdmissionOptions {
  readonly organizationId: string;
  readonly space: string;
  readonly hostId: string;
  readonly coreVerifierUrl: string;
  readonly apply: boolean;
  /** Explicitly deactivate the selected Space before contracting support. */
  readonly deactivate?: boolean;
  readonly sql: Sql;
  readonly objects: ObjectStore;
  /**
   * The exact provider instance used by the self-host execution composition.
   * Its lifecycle methods are handler-presence evidence only, not native or
   * service availability qualification.
   */
  readonly provider: Provider;
  /** Actual restored native owner; never a configuration or feature flag. */
  readonly actorRuntime?: SelfhostActorPublicRuntime;
  readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

export interface SelfhostFormAdmissionResult {
  readonly plan: FormAuthorityPlan;
  readonly applied: FormAuthorityApplyResult | null;
}

export async function runSelfhostFormAdmission(
  options: SelfhostFormAdmissionOptions,
): Promise<SelfhostFormAdmissionResult> {
  requireIdentifier(options.organizationId, "organization id");
  requireIdentifier(options.space, "space");
  const coreUrl = new URL(options.coreVerifierUrl);
  if (coreUrl.protocol !== "http:" && coreUrl.protocol !== "https:") {
    throw new Error("core verifier URL must be http(s)");
  }
  const fetcher = options.fetch ?? fetch;
  const artifactDigest = takoformCoreVerifierArtifactDigest();
  const coreVerifier: TakoformCoreVerifierContainerNamespace = {
    idFromName: (name) => ({ toString: () => name, equals: () => true }),
    get: () => ({
      fetch: (input, init) => {
        const path = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        ).pathname;
        return fetcher(new URL(path, coreUrl).toString(), init);
      },
    }),
  };
  // Fail before touching durable state when the verifier is not the exact
  // released Core this checkout was built against.
  await readReleasedCoreVerifierIdentity({
    containers: coreVerifier,
    containerName: `selfhost:${options.hostId}`,
    artifactDigest,
  });

  // The self-host has no separately sealed Worker payload; its Form
  // implementation identity is the canonical digest of the capability manifest
  // it serves, recorded as provenance on every support and activation event.
  // Exactly the identity Forms this machine's composition realizes. That now
  // includes `ObjectBucket`: a self-host holds object bodies under its data
  // root and its Provider Pack owns both halves of the
  // `module-worker.object-bucket` materialization, so the Form is recorded with
  // the five operations it declares rather than with the empty set ADR 0007
  // describes for a Host without that supply (see its second rotation).
  const candidates = currentTakoformCandidates();
  const source = {
    provider: options.provider,
    stableForms: candidates.forms,
    stableBindings: candidates.bindings,
    ...(options.actorRuntime ? { actorRuntime: options.actorRuntime } : {}),
  };
  // An owned/restored Actor runtime provides management custody only. The
  // published Actor Form has no exact executable Host registration, so the
  // production admission profile remains the published base implementation.
  const capabilities = selfhostLifecycleCapabilityManifest(SELFHOST_IDENTITY_CAPABILITY_KINDS);
  const implementationPayloadDigest = await canonicalDigest({
    kind: "takoserver.selfhost-form-implementation@v1",
    capabilities,
  });
  const catalog = await deriveSelfhostFormAuthorityCatalog({
    implementationPayloadDigest,
    capabilities,
    source,
  });
  const configuration: FormAuthorityEndpointConfiguration = {
    environment: "production",
    hostId: options.hostId,
    workerArtifactDigest: implementationPayloadDigest,
    publicWorkerVersionId: "00000000-0000-4000-8000-000000000000",
    implementationPayloadDigest,
    implementationDigest: catalog.implementationDigest,
    capabilities,
    coreVerifierArtifactDigest: artifactDigest,
  };
  const live = {
    kind: "takoserver.public-host-identity@v2" as const,
    hostId: configuration.hostId,
    workerVersionId: configuration.publicWorkerVersionId,
    workerArtifactDigest: configuration.workerArtifactDigest,
    implementationPayloadDigest,
    capabilityDigest: catalog.capabilityDigest,
    implementationDigest: catalog.implementationDigest,
  };
  const composition = await createSelfhostProductionFormAuthorityComposition({
    configuration,
    source,
    bindings: {
      sql: options.sql,
      objects: options.objects,
      publicHostIdentity: {
        async identity() {
          return live;
        },
      },
      coreVerifier,
    },
  });
  const closure = await loadPublisherSetClosure();
  const request: FormAuthorityPlanRequest = {
    kind: "takoserver.form-authority-plan-request@v2",
    ...composition.identity,
    activation: {
      kind: "space",
      tenantId: options.organizationId,
      space: options.space,
      desiredActive: options.deactivate !== true,
    },
    evidence: closure.evidence,
    actor: "takoserver-selfhost-operator",
    reason: options.deactivate
      ? `self-host deactivation of ${closure.identity.setTag} for ${options.organizationId}/${options.space}`
      : `self-host admission of ${closure.identity.setTag} for ${options.organizationId}/${options.space}`,
  };
  const plan = await composition.endpoint.plan(request);
  if (!options.apply) return { plan, applied: null };
  const applied = await composition.endpoint.apply(plan);
  return { plan, applied };
}

function requireIdentifier(value: string, name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value)) {
    throw new Error(`${name} is invalid`);
  }
}

if (import.meta.main) {
  await runSelfhostFormAdmissionCli(process.argv.slice(2));
}

export async function runSelfhostFormAdmissionCli(args: readonly string[]): Promise<void> {
  const positional = args.filter((argument) => !argument.startsWith("--"));
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`);
    return index === -1 ? undefined : args[index + 1];
  };
  const [organizationId, space] = positional;
  if (!organizationId || !space) {
    process.stderr.write(
      "usage: selfhost-form-admission.ts <organizationId> <space> [--apply] [--deactivate] [--data-root DIR] [--host-id ORIGIN] [--core-verifier URL]\n",
    );
    process.exit(2);
  }
  // The same resolution as the Host entry, so both name one canonical root.
  const configuredDataRoot = flag("data-root") ?? process.env.TAKOSERVER_DATA_ROOT;
  const dataRoot = resolveSelfhostDataRoot(configuredDataRoot);
  const mode = resolveStandaloneProviderMode({
    retiredProviderMode: process.env.TAKOSERVER_RETIRED_PROVIDER_MODE,
    cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    cloudflareCredentialConfigured: Boolean(
      process.env.CLOUDFLARE_API_TOKEN?.trim() || process.env.TAKOSERVER_CF_TOKEN_FILE?.trim(),
    ),
    provisionerCredentialConfigured: Boolean(process.env.TAKOSERVER_PROVISIONER_TOKEN?.trim()),
    cloudflareZones: process.env.TAKOSERVER_ZONES,
    legacyEdgeForms: process.env.TAKOSERVER_EDGE_FORMS,
    workerEndpointSuffix: process.env.TAKOSERVER_WORKER_ENDPOINT_SUFFIX,
    suffixes: process.env.TAKOSERVER_SUFFIXES,
    workerdPort: process.env.TAKOSERVER_WORKERD_PORT,
  });
  if (mode !== "stable-selfhost") {
    throw new Error("self-host Form admission requires stable-selfhost, not recovery-only mode");
  }
  const databasePath = process.env.TAKOSERVER_DB ?? `${dataRoot}/control.sqlite`;
  if (dataRoot === ":memory:" || databasePath === ":memory:") {
    throw new Error("self-host Form admission requires durable local state");
  }
  const database = new Database(databasePath);
  let actorRuntime: SelfhostActorPublicRuntime | undefined;
  try {
    const sql = createSqliteSql(database);
    const objects = createFileObjectStore({ root: dataRoot });
    const workerdSelection = await selectClosedGraphWorkerd({
      binary: process.env.TAKOSERVER_WORKERD_BINARY,
      privateRoot: resolve(dataRoot, "runtime-probes"),
    });
    if (workerdSelection.diagnostic) process.stderr.write(`${workerdSelection.diagnostic}\n`);
    const workerdPort = process.env.TAKOSERVER_WORKERD_PORT
      ? Number(process.env.TAKOSERVER_WORKERD_PORT)
      : 8788;
    const tlsText = (name: string): string | undefined => {
      const value = process.env[name]?.trim();
      return value || undefined;
    };
    const tlsFile = (name: string): string | undefined => {
      const path = tlsText(name);
      if (!path) return undefined;
      try {
        return readFileSync(path, "utf8");
      } catch {
        throw new Error(`${name} could not be read: ${path}`);
      }
    };
    const certificate =
      tlsFile(SELFHOST_TLS_ENVIRONMENT.certificateFile) ??
      tlsText(SELFHOST_TLS_ENVIRONMENT.certificate);
    const privateKey =
      tlsFile(SELFHOST_TLS_ENVIRONMENT.privateKeyFile) ??
      tlsText(SELFHOST_TLS_ENVIRONMENT.privateKey);
    if (Boolean(certificate) !== Boolean(privateKey)) {
      throw new Error(
        `a Worker socket certificate needs both halves: set ${SELFHOST_TLS_ENVIRONMENT.certificateFile}` +
          ` and ${SELFHOST_TLS_ENVIRONMENT.privateKeyFile}, or ${SELFHOST_TLS_ENVIRONMENT.certificate}` +
          ` and ${SELFHOST_TLS_ENVIRONMENT.privateKey}`,
      );
    }
    const tls =
      certificate && privateKey ? { certificateChain: certificate, privateKey } : undefined;
    const endpoint = selfhostWorkerEndpointScheme({
      workerEndpointSuffix: process.env.TAKOSERVER_WORKER_ENDPOINT_SUFFIX,
      tlsConfigured: tls !== undefined,
    });
    const workerEndpointPort = process.env.TAKOSERVER_WORKER_ENDPOINT_PORT
      ? Number(process.env.TAKOSERVER_WORKER_ENDPOINT_PORT)
      : workerdPort;
    if (
      !Number.isSafeInteger(workerEndpointPort) ||
      workerEndpointPort < 1 ||
      workerEndpointPort > 65_535
    ) {
      throw new Error("TAKOSERVER_WORKER_ENDPOINT_PORT must be a TCP port between 1 and 65535");
    }
    const clock = () => new Date();
    const resourceStores = createAppResourceStoreBundle(sql, clock);
    const candidates = currentTakoformCandidates();
    // A partial package closure is a base self-host capability profile. Do
    // not construct an Actor owner that composition must later reject: the
    // admission plan still has to converge previously supported Actor Forms
    // back to unsupported when the exact sibling/Binding closure is absent.
    const actorForm = hasExactSelfhostActorClosure({
      stableForms: candidates.forms,
      stableBindings: candidates.bindings,
    })
      ? candidates.forms.find((form) => form.identity.formRef.kind === "ActorNamespace")
      : undefined;
    // The Host's own decision: a root, TMPDIR or socket directory that would
    // leave the Host without Actor admission leaves this plan without it too.
    const actorConfigured = workerdSelection.binary !== null && actorForm !== undefined;
    const socketRootProblem = actorConfigured ? prepareSelfhostSocketRoot(dataRoot) : undefined;
    const implicitActor = selfhostImplicitActorRuntime({
      configured: actorConfigured,
      dataRoot,
      temporaryDirectory: tmpdir(),
      ...(socketRootProblem ? { socketRootProblem } : {}),
    });
    if (implicitActor.diagnostic) process.stderr.write(`${implicitActor.diagnostic}\n`);
    if (implicitActor.open && workerdSelection.binary && actorForm) {
      try {
        actorRuntime = await openSelfhostActorPublicRuntime({
          dataRoot,
          runtimeRoot: dataRoot,
          socketParent: selfhostPrivateSocketRoot(dataRoot),
          binary: workerdSelection.binary,
          graph: createActorResourceGraphReader({
            store: resourceStores.inventory,
            form: actorForm,
          }),
          deployments: resourceStores.deployments,
          providerPackRef: "local",
          providerInstallationRef: "local.primary",
        });
      } catch {
        // An absent owner is a supported-empty Actor capability, not a
        // successful native qualification or a reason to mutate admission.
        process.stderr.write("self-host Actor owner unavailable; Actor support stays absent\n");
      }
    }
    const runtime = createWorkerdRuntime({
      root: dataRoot,
      binary: workerdSelection.binary,
      port: workerdPort,
      ...(tls ? { tls } : {}),
      ...(actorRuntime
        ? {
            actorForwardSockets: () => actorRuntime?.actorForwardSockets() ?? [],
            actorForwardLifecycle: actorRuntime.actorForwardLifecycle,
          }
        : {}),
    });
    if (actorRuntime) {
      try {
        // The stopped-server CLI validates the immutable publication graph
        // and broker map without starting a supervised workerd child. This
        // qualifies implemented support, never live serving readiness.
        await runtime.restore();
      } catch {
        actorRuntime.actorForwardLifecycle.uncertain();
        await actorRuntime.close();
        actorRuntime = undefined;
        process.stderr.write("self-host Actor restore unavailable; Actor support stays absent\n");
      }
    }
    const artifactStore = createTakoformArtifacts({
      sql,
      objects,
      clock,
      randomId: () => crypto.randomUUID(),
    });
    const providerArtifacts = {
      manifest: (tenantRef: string, digest: string) =>
        artifactStore.resolveManifest(tenantRef, digest),
      async blob(digest: string) {
        const stored = await objects.get(artifactBlobObjectKey(digest));
        return stored ? new Uint8Array(await new Response(stored.body).arrayBuffer()) : null;
      },
    };
    const providerComposition = createStandaloneProviderComposition({
      mode,
      stableForms: candidates.forms,
      stableBindings: candidates.bindings,
      edge: await buildEdgeForms(),
      dataRoot,
      recordedDataRoot: configuredDataRoot ?? SELFHOST_DEFAULT_DATA_ROOT,
      runtime,
      ...(actorRuntime ? { actorRuntime } : {}),
      workerRuntimeAvailable: workerdSelection.binary !== null,
      artifacts: providerArtifacts,
      ...(process.env.TAKOSERVER_WORKER_ENDPOINT_SUFFIX
        ? { workerEndpointSuffix: process.env.TAKOSERVER_WORKER_ENDPOINT_SUFFIX }
        : {}),
      workerEndpointScheme: endpoint.scheme,
      workerEndpointPort,
      ...(process.env.TAKOSERVER_SUFFIXES
        ? { suffixes: process.env.TAKOSERVER_SUFFIXES.split(",").map((entry) => entry.trim()) }
        : {}),
      now: clock(),
    });
    const provider = providerComposition.providers[0];
    if (!provider) throw new Error("self-host provider composition is empty");
    const result = await runSelfhostFormAdmission({
      organizationId,
      space,
      hostId: flag("host-id") ?? process.env.TAKOSERVER_PUBLIC_ORIGIN ?? "http://localhost:8787",
      coreVerifierUrl: flag("core-verifier") ?? "http://127.0.0.1:8080",
      apply: args.includes("--apply"),
      deactivate: args.includes("--deactivate"),
      sql,
      objects,
      provider,
      ...(actorRuntime ? { actorRuntime } : {}),
    });
    const { plan, applied } = result;
    process.stdout.write(
      `plan: ${plan.commands.length} command(s) over ${plan.packages.length} package(s)\n`,
    );
    if (!applied) {
      process.stdout.write("dry run; pass --apply to record the admission chain\n");
    } else {
      const forms = applied.readback.forms;
      process.stdout.write(
        `apply: ${applied.status} (${applied.receipts.length} receipt(s), ${applied.verificationMode})\n` +
          `installed ${forms.filter((form) => form.installed).length}, supported ${
            forms.filter((form) => form.supported).length
          }, active ${forms.filter((form) => form.activationHead.active).length}\n`,
      );
      if (applied.failure) {
        process.stdout.write(
          `failure at command ${applied.failure.index}: ${applied.failure.code}; ` +
            "inspect persisted state and re-run this command to re-plan\n",
        );
        process.exitCode = 1;
      }
    }
  } finally {
    await actorRuntime?.close();
    database.close();
  }
}
