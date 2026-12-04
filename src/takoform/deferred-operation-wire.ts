import { sanitizedMessage } from "../error-envelope.ts";
import { canonicalJson } from "../json.ts";
import type { JsonObject } from "../ports.ts";
import type { DeferredOperationRecord } from "./deferred-operation-readback.ts";
import { recordValue as isRecord } from "./stored-values.ts";
import { TakoformHostError, type TakoformStoredResource } from "./types.ts";
import { failure, portableResourceView, resourceResponse } from "./wire.ts";

const OPERATION_API_VERSION = "operations.takoform.com/v1alpha1";

export function successTerminal(
  id: string,
  mutation:
    | { readonly kind: "delete" }
    | { readonly kind: "write"; readonly resource: TakoformStoredResource },
  omitObservedStatus = false,
): string {
  if (mutation.kind === "delete") {
    return canonicalJson({
      ...operationDocument(id, true),
      result: { deleted: true },
    });
  }
  const resource = portableResourceView(mutation.resource, omitObservedStatus);
  return canonicalJson({
    ...operationDocument(id, true),
    result: { resource },
  });
}

export function failureTerminal(
  id: string,
  code: string,
  message: string,
  hostCode?: string,
): string {
  return canonicalJson({
    ...operationDocument(id, true),
    error: {
      code,
      message: sanitizedMessage(message) ?? code.replaceAll("_", " "),
      requestId: `req_${id}`,
      retryable: false,
      ...(hostCode === undefined ? {} : { hostCode }),
    },
  });
}

function operationDocument(id: string, done: boolean): JsonObject {
  return { apiVersion: OPERATION_API_VERSION, kind: "Operation", id, done };
}

export function acceptedResponse(id: string, retryAfterSeconds: number): Response {
  return new Response(canonicalJson({ operation: operationDocument(id, false) }), {
    status: 202,
    headers: {
      "content-type": "application/json",
      "retry-after": String(retryAfterSeconds),
    },
  });
}

export function pendingResponse(id: string, retryAfterSeconds: number): Response {
  return new Response(canonicalJson(operationDocument(id, false)), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "retry-after": String(retryAfterSeconds),
    },
  });
}

export function terminalResponse(
  operation: Pick<DeferredOperationRecord, "terminalJson">,
): Response {
  const document = terminalDocument(operation);
  if (isRecord(document.result) && isRecord(document.result.resource)) {
    document.result.resource = portableResourceView(
      document.result.resource as unknown as TakoformStoredResource,
    );
  }
  return jsonResponse(canonicalJson(document));
}

export function immediateTerminalResponse(
  operation: Pick<DeferredOperationRecord, "terminalJson">,
  lifecycleOperation: "create" | "update" | "import" | "delete",
  omitObservedStatus = false,
): Response {
  const document = terminalDocument(operation);
  if (isRecord(document.result) && isRecord(document.result.resource)) {
    return resourceResponse(
      document.result.resource as unknown as TakoformStoredResource,
      lifecycleOperation === "create" ? 201 : 200,
      omitObservedStatus,
    );
  }
  if (lifecycleOperation === "delete" && isRecord(document.result) && document.result.deleted) {
    return new Response(null, { status: 204 });
  }
  if (isRecord(document.error) && typeof document.error.code === "string") {
    return failure(
      document.error.code,
      deferredFailureStatus(document.error.code),
      undefined,
      typeof document.error.message === "string" ? document.error.message : undefined,
      typeof document.error.hostCode === "string" ? document.error.hostCode : undefined,
    );
  }
  throw new TakoformHostError("internal_error", 500);
}

function terminalDocument(
  operation: Pick<DeferredOperationRecord, "terminalJson">,
): Record<string, unknown> {
  if (!operation.terminalJson) throw new TakoformHostError("internal_error", 500);
  let document: unknown;
  try {
    document = JSON.parse(operation.terminalJson);
  } catch {
    throw new TakoformHostError("internal_error", 500);
  }
  if (!isRecord(document)) throw new TakoformHostError("internal_error", 500);
  return document;
}

function deferredFailureStatus(code: string): number {
  switch (code) {
    case "insufficient_funds":
      return 402;
    case "policy_denied":
      return 403;
    case "artifact_missing":
    case "form_unknown":
    case "operation_not_found":
    case "resource_not_found":
      return 404;
    case "dependency_in_use":
    case "import_conflict":
    case "migration_required":
    case "offering_mismatch":
    case "operation_cancelled":
    case "resource_busy":
    case "space_mismatch":
    case "uid_mismatch":
      return 409;
    case "generation_conflict":
    case "revision_conflict":
      return 412;
    case "unsupported_capability":
      return 422;
    case "backend_unavailable":
    case "form_unavailable":
    case "unavailable":
      return 503;
    case "internal_error":
      return 500;
    default:
      return 400;
  }
}

export function jsonResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

export function isSuccessfulDelete(
  replay: Pick<DeferredOperationRecord, "operation" | "phase" | "terminalJson">,
): boolean {
  if (replay.operation !== "delete" || replay.phase !== "succeeded") return false;
  const document = terminalDocument(replay);
  return isRecord(document.result) && document.result.deleted === true;
}
