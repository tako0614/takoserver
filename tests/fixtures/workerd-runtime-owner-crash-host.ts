import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bytesDigest, canonicalJson } from "../../src/json.ts";
import {
  parseWorkerDeploymentSpec,
  WORKER_DEPLOYMENT_FORM_URL,
  WORKER_ENDPOINT_FORM_URL,
} from "../../src/takoform-v2/forms/worker-specs.ts";
import type { V2Execution } from "../../src/takoform-v2/types.ts";
import type { V2WorkerPublicationResolution } from "../../src/takoform-v2/worker-publication-state.ts";
import { spawnWorkerdWithParentDeath } from "../../src/workerd-linux-process.ts";
import {
  type OpenWorkerdWorkerRuntimeOwnerOptions,
  openWorkerdWorkerRuntimeOwner,
} from "../../src/workerd-worker-runtime-owner.ts";

const TARGET_KEY = "fixture-v2-worker-runtime-owner-crash";
const [
  mode,
  rootDirectory,
  workerResourceUid,
  workerdBinary,
  portText,
  createId,
  updateId,
  deleteId,
] = process.argv.slice(2);
if (!mode || !rootDirectory || !workerResourceUid || !workerdBinary || !portText || !deleteId)
  throw new Error("fixture arguments missing");
const port = Number(portText);
if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new Error("invalid port");
async function sparePort(): Promise<number> {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("reserve"),
  });
  const selected = Number(server.port);
  await server.stop(true);
  return selected;
}
const operationUid = createId ?? "";
const fixtureWorkerUid: string = workerResourceUid;
// The Operation whose publish blocks after its candidate incarnation exists.
const hangOperationId =
  mode === "active-update-hang-after-candidate" ||
  mode === "active-endpoint-delete-hang-after-candidate"
    ? (updateId ?? null)
    : mode === "create-hang-after-candidate"
      ? (createId ?? null)
      : null;
const servingPath = join(rootDirectory, "current-serving.json");
type CurrentServing = {
  sourceOperationId: string;
  generation: number;
  identity: {
    generation: string;
    workerResourceUid: string;
    hostnames: string[];
    versions: { workerVersionUid: string; weight: number }[];
  };
  configIdentity: string;
  spec: unknown;
};
async function readCurrentServing(): Promise<CurrentServing | null> {
  const text = await readFile(servingPath, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  return text === null ? null : (JSON.parse(text) as CurrentServing);
}
let lastOperationId: string | undefined;
const assetBytes = new TextEncoder().encode("crash-reopen fixture asset");
const fileSha256 = (await bytesDigest(assetBytes)).slice("sha256:".length);
const manifest = {
  files: [
    {
      path: "index.html",
      url: "https://artifacts.example.test/index.html",
      sha256: fileSha256,
      mediaType: "text/html",
    },
  ],
};
const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
const manifestSha256 = (await bytesDigest(manifestBytes)).slice("sha256:".length);
const heldAssets = {
  manifest,
  manifestBytes,
  files: [assetBytes],
  observed: {
    manifestSha256,
    fileCount: 1,
    totalBytes: assetBytes.byteLength,
    files: [
      {
        path: "index.html",
        sha256: fileSha256,
        mediaType: "text/html",
        byteSize: assetBytes.byteLength,
      },
    ],
  },
};

const publicationState: OpenWorkerdWorkerRuntimeOwnerOptions["publicationState"] = {
  async resolve({ execution, incumbentSourceOperationId }) {
    if (
      execution.action === "delete" &&
      incumbentSourceOperationId !== undefined &&
      incumbentSourceOperationId !==
        ((await readCurrentServing())?.sourceOperationId ?? lastOperationId)
    ) {
      return {
        kind: "unresolved",
        code: "incumbent_unresolved",
        message: "fixture incumbent mismatch",
      };
    }
    // An Endpoint DELETE re-publishes the committed Deployment without its
    // hostname; its own spec names only the Worker.
    const endpointForm = execution.form === WORKER_ENDPOINT_FORM_URL;
    const servingSpec = endpointForm ? (await readCurrentServing())?.spec : execution.spec;
    const parsedSpec = parseWorkerDeploymentSpec(servingSpec);
    const versionUid = parsedSpec.versions[0]?.workerVersion.resourceUid;
    if (!versionUid && execution.action !== "delete") throw new Error("fixture version missing");
    const deployment =
      execution.action === "delete" && !endpointForm
        ? null
        : {
            uid: `deployment-${workerResourceUid}`,
            generation: execution.generation,
            spec: parsedSpec,
            versions: [
              {
                uid: versionUid as string,
                generation: execution.generation,
                weight: 10_000,
                spec: {
                  worker: { resourceUid: workerResourceUid },
                  handlers: [],
                  assets: {
                    bundle: { resourceUid: `assets-${operationUid}` },
                    runWorkerFirst: false,
                    notFoundHandling: "none",
                  },
                } as never,
              },
            ],
          };
    const address = {
      hostname: `${workerResourceUid}.example.test`,
      url: `https://${workerResourceUid}.example.test/`,
    };
    return {
      kind: "ready",
      snapshot: {
        sourceOperationId: execution.operationId,
        ...(endpointForm ? { acceptedEndpointOutput: address } : {}),
        worker: {
          uid: workerResourceUid,
          principal: execution.principal,
          space: execution.space,
          generation: 1,
        },
        deployment,
        endpoint:
          endpointForm && execution.action === "delete"
            ? null
            : {
                uid: `endpoint-${workerResourceUid}`,
                generation: 1,
                spec: { worker: { resourceUid: workerResourceUid } },
                output: address,
              },
      },
      sqlGuard: { sql: "SELECT 1", params: [] },
      async stillCurrent() {
        return true;
      },
      async readVersionMaterials() {
        if (mode === "active-update-fail-after-candidate" && execution.operationId === updateId)
          throw new Error("injected unavailable materials");
        // Crash-window fixture: the candidate incarnation is persisted and its
        // bootstrap child is already running when materials are first read.
        if (hangOperationId !== null && execution.operationId === hangOperationId) {
          await writeFile(join(rootDirectory as string, "candidate-hung.json"), "{}", {
            mode: 0o600,
          });
          await new Promise<never>(() => undefined);
        }
        return { bundle: null, assets: heldAssets };
      },
    } as V2WorkerPublicationResolution;
  },
  async resolveCommittedServingForBootRecovery(input) {
    // What the owner is willing to vouch for at boot recovery, for the test to read.
    await writeFile(
      join(rootDirectory as string, "never-served.json"),
      JSON.stringify({
        update: input.neverServedOperation(updateId ?? ""),
        create: input.neverServedOperation(createId ?? ""),
        unknown: input.neverServedOperation("00000000-0000-4000-8000-000000000000"),
      }),
      { mode: 0o600 },
    );
    return await currentServingFixture(input);
  },
  async resolveCurrentServing(input) {
    return await currentServingFixture(input);
  },
};

type CurrentServingReader = NonNullable<
  OpenWorkerdWorkerRuntimeOwnerOptions["publicationState"]["resolveCurrentServing"]
>;

async function currentServingFixture(
  input: Parameters<CurrentServingReader>[0],
): ReturnType<CurrentServingReader> {
  if (mode === "active-recover-sql-unavailable") {
    return {
      kind: "unresolved",
      code: "fixture_sql_unavailable",
      message: "injected current-serving lookup failure",
    };
  }
  const current = await readCurrentServing();
  if (
    !current ||
    current.sourceOperationId !== input.sourceOperationId ||
    canonicalJson(current.identity) !== canonicalJson(input.expectedIdentity)
  ) {
    return {
      kind: "unresolved",
      code: "fixture_source_mismatch",
      message: "fixture source changed",
    };
  }
  const parsedSpec = parseWorkerDeploymentSpec(current.spec);
  const originalChildPid =
    mode === "active-recover-reject-after-spawn" ? await readActiveChildPid() : null;
  const snapshot = {
    sourceOperationId: current.sourceOperationId,
    worker: {
      uid: fixtureWorkerUid,
      principal: "org-runtime-owner",
      space: "production",
      generation: 1,
    },
    deployment: {
      uid: `deployment-${fixtureWorkerUid}`,
      generation: current.generation,
      spec: parsedSpec,
      versions: current.identity.versions.map(({ workerVersionUid, weight }) => ({
        uid: workerVersionUid,
        // The crash fixture has no WorkerVersion Resource ledger; this is
        // synthetic provenance, not a Deployment Operation ID.
        sourceOperationId: "fixture-worker-version-operation",
        generation: current.generation,
        weight,
        spec: {
          worker: { resourceUid: fixtureWorkerUid },
          handlers: [],
          assets: {
            bundle: { resourceUid: `assets-${operationUid}` },
            runWorkerFirst: false,
            notFoundHandling: "none",
          },
        } as never,
      })),
    },
    endpoint: {
      uid: `endpoint-${fixtureWorkerUid}`,
      generation: 1,
      spec: { worker: { resourceUid: fixtureWorkerUid } },
      output: {
        hostname: current.identity.hostnames[0] ?? "",
        url: `https://${current.identity.hostnames[0] ?? ""}/`,
      },
    },
  };
  const stillCurrent = async () => {
    const reread = await readCurrentServing();
    return (
      canonicalJson(reread) === canonicalJson(current) &&
      (originalChildPid === null || (await readActiveChildPid()) === originalChildPid)
    );
  };
  return {
    kind: "ready" as const,
    snapshot,
    stillCurrent,
  };
}

async function readActiveChildPid(): Promise<number | null> {
  const uidHash = createHash("sha256")
    .update(workerResourceUid as string)
    .digest("hex");
  const state = JSON.parse(
    await readFile(join(rootDirectory as string, uidHash, "runtime-owner.json"), "utf8"),
  ) as {
    activeOperationId: string | null;
    incarnations: { operationId: string; processIdentity: { pid: number } | null }[];
  };
  return (
    state.incarnations.find((item) => item.operationId === state.activeOperationId)?.processIdentity
      ?.pid ?? null
  );
}

function endpointDeleteExecution(operationId: string): V2Execution {
  return {
    operationId,
    leaseToken: `lease-${operationId}`,
    backendKey: `backend-${operationId}`,
    backendId: "fixture-worker-endpoint-backend",
    targetKey: TARGET_KEY,
    resourceUid: `endpoint-${workerResourceUid}`,
    principal: "org-runtime-owner",
    action: "delete",
    generation: 2,
    form: WORKER_ENDPOINT_FORM_URL,
    space: "production",
    name: "crash-reopen-endpoint",
    spec: { worker: { resourceUid: workerResourceUid as string } },
    previousObserved: {},
    previousOutput: {},
  };
}

function execution(operationId: string, action: V2Execution["action"]): V2Execution {
  return {
    operationId,
    leaseToken: `lease-${operationId}`,
    backendKey: `backend-${operationId}`,
    backendId: "fixture-worker-deployment-backend",
    targetKey: TARGET_KEY,
    resourceUid: `deployment-${workerResourceUid}`,
    principal: "org-runtime-owner",
    action,
    generation: action === "create" ? 1 : action === "update" ? 2 : 3,
    form: WORKER_DEPLOYMENT_FORM_URL,
    space: "production",
    name: "crash-reopen-fixture",
    spec: {
      worker: { resourceUid: workerResourceUid as string },
      versions: [{ workerVersion: { resourceUid: `version-${operationId}` }, weight: 10_000 }],
    },
    previousObserved: {},
    previousOutput: {},
  };
}

let owner: Awaited<ReturnType<typeof openWorkerdWorkerRuntimeOwner>> | undefined;
let _heldResponse: Response | undefined;
let _failureHold: ReturnType<typeof Bun.serve> | undefined;
let phase = "open-owner";
try {
  owner = await openWorkerdWorkerRuntimeOwner({
    rootDirectory,
    workerResourceUid,
    targetKey: TARGET_KEY,
    publicationState,
    workerdBinary,
    listenerPortForOperation: async (operationId) =>
      operationId === createId ? port : await sparePort(),
    spawn: (command) => {
      if (mode === "active-recover-fail-before-spawn") throw new Error("injected spawn failure");
      return spawnWorkerdWithParentDeath(command, { stdout: "ignore", stderr: "ignore" });
    },
  });
  phase = "owner-opened";
} catch (error) {
  // Keep the failed owner PID observably live until the test kills it. Bun
  // may exit a timer-only fixture after top-level recovery rejects.
  if (mode === "active-recover-sql-unavailable") {
    _failureHold = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("hold") });
    _failureHold.ref();
  }
  const code =
    error && typeof error === "object" && "code" in error ? String(error.code) : "fixture_failed";
  const detail = error instanceof Error ? error.message : "non-error rejection";
  // The owner's errors name only their code; the stack names the refusing check.
  const stack = error instanceof Error ? error.stack : undefined;
  if (mode === "active-recover-sql-unavailable") {
    const marker = join(rootDirectory, "sql-failure-ready.json");
    const temporaryMarker = `${marker}.${process.pid}.tmp`;
    // The polling parent parses the marker as soon as it becomes visible.
    await writeFile(temporaryMarker, JSON.stringify({ code, pid: process.pid }), { mode: 0o600 });
    await rename(temporaryMarker, marker);
  }
  process.stdout.write(
    `${JSON.stringify({ kind: "error", code, detail, phase, pid: process.pid, port, stack })}\n`,
  );
  if (mode !== "active-recover-sql-unavailable") process.exitCode = 2;
}

if (owner)
  try {
    if (
      mode === "retire" ||
      mode === "empty-delete" ||
      mode === "active-create" ||
      mode === "active-update-draining"
    ) {
      if (mode === "retire") {
        if (!createId) throw new Error("create operation ID missing");
        const created = await owner.execute(execution(createId, "create"));
        if (created.kind !== "confirmed")
          throw new Error(`fixture create was not confirmed: ${JSON.stringify(created)}`);
        lastOperationId = createId;
      }
      if (mode === "active-create" || mode === "active-update-draining") {
        if (!createId) throw new Error("create operation ID missing");
        const created = await owner.execute(execution(createId, "create"));
        if (created.kind !== "confirmed" || created.identity === null)
          throw new Error(`fixture create was not confirmed: ${JSON.stringify(created)}`);
        const initialResponse = await owner.fetch(new Request("http://worker.fixture.test/"));
        const configIdentity = await initialResponse.text();
        await writeFile(
          servingPath,
          canonicalJson({
            sourceOperationId: createId,
            generation: execution(createId, "create").generation,
            identity: created.identity,
            configIdentity,
            spec: execution(createId, "create").spec,
          }),
          { mode: 0o600 },
        );
        if (mode === "active-update-draining") {
          if (!updateId) throw new Error("update operation ID missing");
          _heldResponse = await owner.fetch(new Request("http://worker.fixture.test/"));
          const updated = await owner.execute(execution(updateId, "update"));
          if (updated.kind !== "confirmed" || updated.identity === null)
            throw new Error(`fixture update was not confirmed: ${JSON.stringify(updated)}`);
          const updatedResponse = await owner.fetch(new Request("http://worker.fixture.test/"));
          const updatedConfigIdentity = await updatedResponse.text();
          await writeFile(
            servingPath,
            canonicalJson({
              sourceOperationId: updateId,
              generation: execution(updateId, "update").generation,
              identity: updated.identity,
              configIdentity: updatedConfigIdentity,
              spec: execution(updateId, "update").spec,
            }),
            { mode: 0o600 },
          );
        }
      }
      if (mode !== "active-create" && mode !== "active-update-draining") {
        const deleted = await owner.execute(execution(deleteId, "delete"));
        if (deleted.kind !== "confirmed" || deleted.identity !== null)
          throw new Error("fixture delete was not confirmed");
      }
      process.stdout.write(
        `${JSON.stringify({ kind: mode === "retire" ? "retired" : mode === "active-create" ? "active-created" : mode === "active-update-draining" ? "active-updated-draining" : "empty-retired", pid: process.pid, port })}\n`,
      );
    } else if (
      mode === "active-recover" ||
      mode === "active-recover-only" ||
      mode === "active-recover-reexecute" ||
      mode === "active-recover-reexecute-endpoint-delete"
    ) {
      phase = "recover-fetch";
      const current = await readCurrentServing();
      if (!current) throw new Error("current serving fixture missing");
      const response = await owner.fetch(new Request("http://worker.fixture.test/"));
      const body = await response.text();
      if (body !== current.configIdentity) throw new Error(`recovered fetch mismatch: ${body}`);
      if (
        mode === "active-recover-only" ||
        mode === "active-recover-reexecute" ||
        mode === "active-recover-reexecute-endpoint-delete"
      ) {
        // Re-driving the abandoned Operation never starts a second incarnation.
        const reexecuted =
          mode === "active-recover-reexecute" && updateId
            ? await owner.execute(execution(updateId, "update"))
            : mode === "active-recover-reexecute-endpoint-delete" && updateId
              ? await owner.execute(endpointDeleteExecution(updateId))
              : null;
        const serving =
          mode === "active-recover-reexecute-endpoint-delete"
            ? await owner.observeServing({ workerResourceUid, targetKey: TARGET_KEY })
            : undefined;
        process.stdout.write(
          `${JSON.stringify({ kind: "recovered-active", body, reexecuted, serving, pid: process.pid, port })}\n`,
        );
        setInterval(() => undefined, 60_000);
      } else {
        if (!updateId) throw new Error("update operation ID missing");
        phase = "recover-update";
        const updated = await owner.execute(execution(updateId, "update"));
        if (updated.kind !== "confirmed" || updated.identity === null)
          throw new Error(`fixture update was not confirmed: ${JSON.stringify(updated)}`);
        await writeFile(
          servingPath,
          canonicalJson({
            sourceOperationId: updateId,
            generation: execution(updateId, "update").generation,
            identity: updated.identity,
            configIdentity: body,
            spec: execution(updateId, "update").spec,
          }),
          { mode: 0o600 },
        );
        if (!deleteId) throw new Error("delete operation ID missing");
        phase = "recover-delete";
        const deleted = await owner.execute(execution(deleteId, "delete"));
        if (deleted.kind !== "confirmed" || deleted.identity !== null)
          throw new Error("fixture delete was not confirmed");
        process.stdout.write(
          `${JSON.stringify({ kind: "recovered-updated-deleted", body, pid: process.pid, port })}\n`,
        );
      }
    } else if (mode === "open-only") {
      process.stdout.write(`${JSON.stringify({ kind: "opened", pid: process.pid, port })}\n`);
    } else if (
      mode === "active-update-hang-after-candidate" ||
      mode === "active-endpoint-delete-hang-after-candidate" ||
      mode === "create-hang-after-candidate"
    ) {
      if (!createId) throw new Error("create operation ID missing");
      if (mode !== "create-hang-after-candidate") {
        if (!updateId) throw new Error("update operation ID missing");
        const created = await owner.execute(execution(createId, "create"));
        if (created.kind !== "confirmed" || created.identity === null)
          throw new Error(`fixture create was not confirmed: ${JSON.stringify(created)}`);
        const response = await owner.fetch(new Request("http://worker.fixture.test/"));
        await writeFile(
          servingPath,
          canonicalJson({
            sourceOperationId: createId,
            generation: execution(createId, "create").generation,
            identity: created.identity,
            configIdentity: await response.text(),
            spec: execution(createId, "create").spec,
          }),
          { mode: 0o600 },
        );
      }
      // Never awaited: it blocks inside readVersionMaterials until this host is killed.
      void owner
        .execute(
          mode === "active-endpoint-delete-hang-after-candidate"
            ? endpointDeleteExecution(updateId as string)
            : execution(
                mode === "create-hang-after-candidate" ? createId : (updateId as string),
                mode === "create-hang-after-candidate" ? "create" : "update",
              ),
        )
        .catch(() => undefined);
      const markerPath = join(rootDirectory as string, "candidate-hung.json");
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && !(await Bun.file(markerPath).exists())) await Bun.sleep(5);
      if (!(await Bun.file(markerPath).exists()))
        throw new Error("candidate never reached publish");
      process.stdout.write(
        `${JSON.stringify({ kind: "candidate-hung", pid: process.pid, port })}\n`,
      );
    } else if (mode === "active-update-fail-after-candidate") {
      if (!createId || !updateId) throw new Error("operation IDs missing");
      const created = await owner.execute(execution(createId, "create"));
      if (created.kind !== "confirmed" || created.identity === null)
        throw new Error(`fixture create was not confirmed: ${JSON.stringify(created)}`);
      const response = await owner.fetch(new Request("http://worker.fixture.test/"));
      await writeFile(
        servingPath,
        canonicalJson({
          sourceOperationId: createId,
          generation: execution(createId, "create").generation,
          identity: created.identity,
          configIdentity: await response.text(),
          spec: execution(createId, "create").spec,
        }),
        { mode: 0o600 },
      );
      // Never awaited: the candidate fails and is retired in-process while the
      // test kills this host.
      void owner.execute(execution(updateId, "update")).catch(() => undefined);
      process.stdout.write(
        `${JSON.stringify({ kind: "candidate-failing", pid: process.pid, port })}\n`,
      );
    } else if (mode === "replay") {
      const replayed = await owner.execute(execution(deleteId, "delete"));
      if (replayed.kind !== "confirmed" || replayed.identity !== null)
        throw new Error("fixture DELETE replay was not confirmed");
      process.stdout.write(`${JSON.stringify({ kind: "replayed", pid: process.pid, port })}\n`);
    } else if (mode === "claim") {
      process.stdout.write(`${JSON.stringify({ kind: "claimed", pid: process.pid, port })}\n`);
    } else {
      throw new Error("unknown fixture mode");
    }
    setInterval(() => undefined, 60_000);
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error ? String(error.code) : "fixture_failed";
    const detail = error instanceof Error ? error.message : "non-error rejection";
    const stack = error instanceof Error ? error.stack : undefined;
    process.stdout.write(
      `${JSON.stringify({ kind: "error", code, detail, phase, pid: process.pid, port, stack })}\n`,
    );
    process.exitCode = 2;
    await owner.close().catch(() => undefined);
  }
