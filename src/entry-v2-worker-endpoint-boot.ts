import { isCanonicalWorkerEndpointSuffix } from "./worker-endpoint-dns.ts";

const CONFIG_NAME = "TAKOSERVER_V2_WORKER_ENDPOINT_HTTPS";

export interface SelfhostV2WorkerEndpointHttpsSelection {
  readonly workerEndpointSuffix: string;
  readonly port: 443;
}

/** Explicitly select the existing private Endpoint boot without mounting its Form. */
export function parseSelfhostV2WorkerEndpointHttpsSelection(
  raw: string | undefined,
  input: {
    readonly workerEndpointSuffix: string | undefined;
    readonly tlsConfigured: boolean;
    readonly containerEndpointHttpsConfigured: boolean;
    readonly reservedPorts: readonly number[];
  },
): SelfhostV2WorkerEndpointHttpsSelection | undefined {
  if (raw === undefined) return undefined;
  if (raw !== "1") throw new TypeError(`${CONFIG_NAME} must be exactly 1 when selected`);
  if (!input.tlsConfigured) {
    throw new TypeError(`${CONFIG_NAME} requires the existing Worker TLS certificate and key`);
  }
  if (!input.workerEndpointSuffix) {
    throw new TypeError(`${CONFIG_NAME} requires TAKOSERVER_WORKER_ENDPOINT_SUFFIX`);
  }
  const { workerEndpointSuffix } = input;
  if (!isCanonicalWorkerEndpointSuffix(workerEndpointSuffix)) {
    throw new TypeError("TAKOSERVER_WORKER_ENDPOINT_SUFFIX must be a canonical DNS suffix");
  }
  if (input.containerEndpointHttpsConfigured) {
    throw new TypeError(
      `${CONFIG_NAME} conflicts with the existing Container Endpoint HTTPS listener on TCP 443`,
    );
  }
  if (input.reservedPorts.includes(443)) {
    throw new TypeError(
      `${CONFIG_NAME}: TCP 443 is already assigned to another self-host listener`,
    );
  }
  return Object.freeze({ workerEndpointSuffix, port: 443 });
}
