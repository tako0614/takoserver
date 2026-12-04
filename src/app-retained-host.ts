import type { AttachmentService } from "./attachments.ts";
import type { TakoformArtifactTransport } from "./takoform/artifacts/transport.ts";
import { type CreateTakoformHostOptions, createTakoformHost } from "./takoform/host.ts";
import type { TakoformHostAuthority } from "./takoform/host-authority.ts";
import { createTakoformHostAuthority } from "./takoform/host-authority.ts";
import type {
  InstalledTakoformBinding,
  InstalledTakoformForm,
  TakoformHost,
  TakoformStandardServiceResolver,
} from "./takoform/types.ts";

/** Configuration consumed by the retained Host composition. */
export interface RetainedHostPorts extends Pick<CreateTakoformHostOptions, "sql" | "objects"> {
  readonly publicOrigin: string;
  /** Current Cloudflare Worker Version, retained only as operation and audit provenance. */
  readonly publicWorkerVersionId?: string;
  /** Current semantic Form implementation identity. */
  readonly formImplementationDigest?: `sha256:${string}`;
  /** Literal stable-v1 public Host catalog, distinct from historical product/provider Forms. */
  readonly hostForms: readonly InstalledTakoformForm[];
  readonly hostBindings?: readonly InstalledTakoformBinding[];
  /** Host-owned exact stable standard-service integrations. */
  readonly standardServiceResolver?: TakoformStandardServiceResolver;
  /** Enables deferred operations when the Host has configured Providers. */
  readonly providers?: readonly unknown[];
  /** Explicit authority override for conformance tests; production derives D1/R2 authority here. */
  readonly hostAuthority?: TakoformHostAuthority;
  /** Shared with a provider that publishes committed bundles. */
  readonly artifacts?: TakoformArtifactTransport;
  /**
   * Replaces the Takoform Host entirely. Used by conformance tests that need to
   * drive the lane with their own authentication; production never sets it.
   */
  readonly takoformHost?: TakoformHost;
  /** Explicit assembly seam for tests; production entries never provide it. */
  readonly takoformHostFactory?: (
    options: Omit<CreateTakoformHostOptions, "authority">,
  ) => TakoformHost;
  /** Test-only observer of the exact legacy Host selected for private repair. Never routed. */
  readonly captureLegacyHostForTests?: (host: TakoformHost) => void;
}

type HostProvision = NonNullable<CreateTakoformHostOptions["provision"]>;

interface RetainedHostInputs {
  readonly authenticate: CreateTakoformHostOptions["authenticate"];
  readonly driver: CreateTakoformHostOptions["driver"];
  readonly availability: CreateTakoformHostOptions["availability"];
  readonly clock: NonNullable<CreateTakoformHostOptions["clock"]>;
  readonly randomId: NonNullable<CreateTakoformHostOptions["randomId"]>;
  readonly tokens: HostProvision["tokens"];
  readonly catalog: HostProvision["catalog"];
  readonly attachments: Pick<AttachmentService, "blocksDeletion">;
}

/** Compose the retained Host for private maintenance. */
export function createAppRetainedHost(
  ports: RetainedHostPorts,
  {
    authenticate,
    driver,
    availability,
    clock,
    randomId,
    tokens,
    catalog,
    attachments,
  }: RetainedHostInputs,
): Pick<TakoformHost, "maintenance"> {
  const hostAuthority =
    ports.hostAuthority ??
    (ports.takoformHostFactory
      ? undefined
      : createTakoformHostAuthority({
          sql: ports.sql,
          objects: ports.objects,
          hostId: ports.publicOrigin,
          ...(ports.publicWorkerVersionId
            ? { publicWorkerVersionId: ports.publicWorkerVersionId }
            : {}),
          ...(ports.formImplementationDigest
            ? { implementationDigest: ports.formImplementationDigest }
            : {}),
          candidates: ports.hostForms,
          ...(driver.workerClassRuntime ? { workerClassRuntime: driver.workerClassRuntime } : {}),
          bindings: ports.hostBindings ?? [],
          technicalAvailability: availability ?? {
            async resolve() {
              return { executable: false, activated: false, availableToPrincipal: false };
            },
          },
        }));
  const hostOptions: Omit<CreateTakoformHostOptions, "authority"> = {
    sql: ports.sql,
    objects: ports.objects,
    authenticate,
    forms: ports.hostForms,
    ...(ports.hostBindings ? { bindings: ports.hostBindings } : {}),
    driver,
    ...(ports.artifacts ? { artifacts: ports.artifacts } : {}),
    ...(ports.standardServiceResolver
      ? { standardServiceResolver: ports.standardServiceResolver }
      : {}),
    ...(availability ? { availability } : {}),
    clock,
    randomId,
    ...(ports.providers && ports.providers.length > 0
      ? {
          deferredOperations: {
            // Provider-backed mutations are external sagas. Their public
            // operation record is the durable command a scheduled drain can
            // reconstruct after a Worker process disappears.
            shouldDefer: () => true,
            pollsBeforeCommit: 1,
            // Preserve the stable synchronous Resource response when the
            // provider and the final durable commit settle in this request.
            // Only an indeterminate command remains for automatic drainage.
            executeOnAccept: true,
            // Provider transports stop awaiting response headers at 30s, so
            // an inline attempt that cannot settle inside that window is
            // answered with the deferred contract instead of an HTTP timeout;
            // the durable saga resumes on the client's own polls.
            inlineExecuteMilliseconds: 15_000,
          },
        }
      : {}),
    // The redemption lane: a reseller's single-use provision token buys
    // exactly one apply of the offering it names, in the tenant's space.
    provision: { tokens, catalog },
    blockingRelations: attachments.blocksDeletion,
  };
  const createDerivedTakoformHost = (
    options: Omit<CreateTakoformHostOptions, "authority">,
  ): TakoformHost => {
    if (!hostAuthority) throw new Error("Takoform Host authority is unavailable");
    return createTakoformHost({ ...options, authority: hostAuthority });
  };
  const takoformHost =
    ports.takoformHost ??
    (ports.takoformHostFactory
      ? ports.takoformHostFactory(hostOptions)
      : createDerivedTakoformHost(hostOptions));
  ports.captureLegacyHostForTests?.(takoformHost);
  return takoformHost;
}
