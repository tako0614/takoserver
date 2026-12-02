import { verificationError } from "./errors.ts";

export async function probeProduct(
  origin: string,
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<{
  readonly url: string;
  readonly status: number;
  readonly openapi: { readonly url: string; readonly status: number };
}> {
  const url = `${origin}/.well-known/takoserver`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      headers: { "cache-control": "no-cache" },
      redirect: "error",
    });
  } catch (error) {
    throw verificationError(
      "Worker public product probe failed",
      error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    );
  }
  const body = (await response.json().catch(() => null)) as unknown;
  if (
    response.status !== 200 ||
    !isRecord(body) ||
    body.product !== "takoserver" ||
    body.apiVersion !== "v1" ||
    !isRecord(body.endpoints) ||
    body.endpoints.api !== origin ||
    body.endpoints.openapi !== `${origin}/openapi.json`
  ) {
    throw verificationError(
      "Worker public product probe returned the wrong product or origin",
      `status=${response.status}`,
    );
  }
  const openapiUrl = `${origin}/openapi.json`;
  let openapiResponse: Response;
  try {
    openapiResponse = await fetcher(openapiUrl, {
      method: "GET",
      headers: { "cache-control": "no-cache" },
      redirect: "error",
    });
  } catch (error) {
    throw verificationError(
      "Worker OpenAPI probe failed",
      error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    );
  }
  const openapiBody = (await openapiResponse.json().catch(() => null)) as unknown;
  const servers = isRecord(openapiBody) ? openapiBody.servers : null;
  if (
    openapiResponse.status !== 200 ||
    !Array.isArray(servers) ||
    servers.length !== 1 ||
    !isRecord(servers[0]) ||
    servers[0].url !== origin
  ) {
    throw verificationError(
      "Worker OpenAPI server does not match the published origin",
      `status=${openapiResponse.status}`,
    );
  }
  return {
    url,
    status: response.status,
    openapi: { url: openapiUrl, status: openapiResponse.status },
  };
}

/** Exact staged normal Worker refusal while the reviewed 0094 freeze row remains. */
export async function probeMoneyCutoverFrozen(
  origin: string,
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<{ readonly url: string; readonly status: 503; readonly traffic: "money-frozen" }> {
  const url = `${origin}/healthz`;
  const response = await fetcher(url, {
    method: "GET",
    headers: { "cache-control": "no-cache" },
    redirect: "error",
  }).catch(() => {
    throw verificationError("money cutover frozen Worker probe failed");
  });
  const body = (await response.json().catch(() => null)) as unknown;
  if (
    response.status !== 503 ||
    response.headers.get("cache-control") !== "no-store" ||
    response.headers.get("retry-after") !== "60" ||
    !isRecord(body) ||
    !isRecord(body.error) ||
    body.error.code !== "backend_unavailable" ||
    body.error.message !== "Host is frozen for the wallet USD-micros writer transition" ||
    !isRecord(body.error.details) ||
    body.error.details.reason !== "money-cutover-freeze"
  )
    throw verificationError("money cutover Worker did not prove exact guarded refusal");
  return { url, status: 503, traffic: "money-frozen" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
