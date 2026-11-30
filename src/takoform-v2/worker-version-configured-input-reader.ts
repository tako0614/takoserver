import { canonicalJson } from "../json.ts";
import type { Sql } from "../ports.ts";
import {
  FORWARD_WORKER_VERSION_FORM_URL,
  parseForwardWorkerVersionSpec,
  parseWorkerVersionSpec,
  WORKER_VERSION_FORM_URL,
  type WorkerVersionSpec,
} from "./forms/worker-specs.ts";
import { snapshotV2WorkerPrivateInputs } from "./worker-code-eligibility.ts";
import type {
  createV2WorkerVersionConfiguredInputSealer,
  V2WorkerVersionSealedInputs,
} from "./worker-version-configured-inputs.ts";

type ConfiguredInputSealer = ReturnType<typeof createV2WorkerVersionConfiguredInputSealer>;

/** Existing Core UID custody is injected; this runtime never reinterprets its row authority. */
export interface V2CodeConfiguredInputCustody {
  read(identity: {
    readonly principal: string;
    readonly space: string;
    readonly name: string;
    readonly form: string;
    readonly resourceUid: string;
  }): Promise<V2WorkerVersionSealedInputs | null>;
}

/** Resource-owned ciphertext read. A publication SQL vector must fence every await. */
export interface V2CodeConfiguredInputReader {
  read(input: {
    readonly resourceUid: string;
    readonly principal: string;
    readonly space: string;
    readonly targetKey: string;
    readonly spec: WorkerVersionSpec;
    stillCurrent(): Promise<boolean>;
  }): Promise<Readonly<Record<string, string>> | null>;
}

type ConfiguredReaderOptions = {
  readonly sql: Sql;
  readonly sealer: ConfiguredInputSealer;
  readonly custody: V2CodeConfiguredInputCustody;
};
export function createV2CodeConfiguredInputReader(
  options: ConfiguredReaderOptions,
): V2CodeConfiguredInputReader {
  return configuredInputReader(options, false);
}
export function createV2ForwardCodeConfiguredInputReader(
  options: ConfiguredReaderOptions,
): V2CodeConfiguredInputReader {
  return configuredInputReader(options, true);
}
function configuredInputReader(
  options: ConfiguredReaderOptions,
  forward: boolean,
): V2CodeConfiguredInputReader {
  const form = forward ? FORWARD_WORKER_VERSION_FORM_URL : WORKER_VERSION_FORM_URL;
  const parseSpec = forward ? parseForwardWorkerVersionSpec : parseWorkerVersionSpec;
  if (!options.sealer?.open || !options.custody?.read)
    throw new TypeError("configured input sealer and custody reader are required");
  const { sql } = options;
  const open = options.sealer.open.bind(options.sealer);
  const readConfigured = options.custody.read.bind(options.custody);
  return {
    async read(input) {
      let expected: WorkerVersionSpec;
      const resourceUid = input.resourceUid;
      const principal = input.principal;
      const space = input.space;
      const targetKey = input.targetKey;
      const stillCurrent = input.stillCurrent;
      try {
        expected = parseSpec(structuredClone(input.spec));
      } catch {
        return null;
      }
      if (expected.requiredSensitiveVars.length === 0 || !(await stillCurrent())) return null;
      const row = (
        await sql.query(
          `SELECT name, spec_json FROM tf_v2_resources
           WHERE uid = ? AND principal = ? AND space = ? AND target_key = ?
             AND form_url = ? AND deleted_at IS NULL`,
          [resourceUid, principal, space, targetKey, form],
        )
      )[0];
      if (typeof row?.name !== "string" || typeof row.spec_json !== "string") return null;
      try {
        if (canonicalJson(parseSpec(JSON.parse(row.spec_json))) !== canonicalJson(expected))
          return null;
      } catch {
        return null;
      }
      const identity = {
        principal,
        space,
        name: row.name,
        form,
        resourceUid,
        spec: expected,
      };
      const sealed = await readConfigured(identity);
      if (!sealed) return null;
      const opened = await open(identity, sealed);
      const owned = snapshotV2WorkerPrivateInputs(opened);
      if (
        !owned ||
        Object.keys(owned).length !== expected.requiredSensitiveVars.length ||
        !expected.requiredSensitiveVars.every((name) => Object.hasOwn(owned, name))
      )
        return null;
      if (!(await stillCurrent())) return null;
      return owned;
    },
  };
}
