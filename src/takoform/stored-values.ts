import { isSha256Digest } from "../json.ts";
import {
  TakoformHostError,
  type TakoformStoredResource,
  type TakoformV1Alpha3FormRef,
} from "./types.ts";

export function recordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function integerColumn(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  return value;
}

export function text(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("expected a text column");
  return value;
}

/** Decode the FormRef kept in a Resource deletion attestation. */
export function resourceAttestationFormRef(value: unknown): TakoformV1Alpha3FormRef {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text(value)) as unknown;
  } catch {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  if (
    !recordValue(parsed) ||
    Object.keys(parsed).sort().join("|") !== "apiVersion|definitionVersion|kind|schemaDigest" ||
    typeof parsed.apiVersion !== "string" ||
    parsed.apiVersion.length < 1 ||
    parsed.apiVersion.length > 320 ||
    typeof parsed.kind !== "string" ||
    parsed.kind.length < 1 ||
    parsed.kind.length > 128 ||
    typeof parsed.definitionVersion !== "string" ||
    parsed.definitionVersion.length < 1 ||
    parsed.definitionVersion.length > 128 ||
    !isSha256Digest(parsed.schemaDigest)
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  return {
    apiVersion: parsed.apiVersion,
    kind: parsed.kind,
    definitionVersion: parsed.definitionVersion,
    schemaDigest: parsed.schemaDigest,
  };
}

export function exactResourceDigests(
  resource: TakoformStoredResource,
): readonly [`sha256:${string}` | null, `sha256:${string}` | null] {
  const packageDigest = resource.form.packageDigest;
  const implementationDigest = resource.form.implementationDigest;
  if (packageDigest === undefined && implementationDigest === undefined) {
    return [null, null];
  }
  if (!isSha256Digest(packageDigest) || !isSha256Digest(implementationDigest)) {
    throw new TakoformHostError("form_unavailable", 503);
  }
  return [packageDigest, implementationDigest];
}
