import { createHash } from "node:crypto";
import { join } from "node:path";
import type { WorkerdServiceBinding } from "./workerd-site-contract.ts";

/**
 * Host-only routes derived from publication identity, never tenant claims.
 * The readiness route remains reachable before a customer hostname is claimed;
 * `.invalid` cannot be delegated. Events use a separate route because they
 * reach a different service and must never answer a readiness probe.
 */
const INTERNAL_ROUTE_SUFFIX = ".selfhost-internal.invalid";
const INTERNAL_HOST_DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const EVENT_ROUTE_SUFFIX = ".selfhost-events.invalid";

/** Derived from the script name so a manifest cannot claim somebody else's route. */
export function internalHostname(script: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,127}$/u.test(script)) {
    throw new Error(`unusable script name: ${script}`);
  }
  if (script.length <= 63 && INTERNAL_HOST_DNS_LABEL.test(script)) {
    return `${script}${INTERNAL_ROUTE_SUFFIX}`;
  }
  const digest = createHash("sha256").update(script, "utf8").digest("hex");
  // Accepted internal script names are single labels. This reserved two-label
  // alias is disjoint from legacy hostnames and preserves script identity.
  return `v2-${digest.slice(0, 32)}.${digest.slice(32)}${INTERNAL_ROUTE_SUFFIX}`;
}

/** The hostname a queue batch or a cron match is delivered on. */
export function eventHostname(script: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,127}$/u.test(script)) {
    throw new Error(`unusable script name: ${script}`);
  }
  return `${script}${EVENT_ROUTE_SUFFIX}`;
}

export function workerdServiceBindingRouterName(binding: WorkerdServiceBinding): string {
  const digest = createHash("sha256")
    .update("takoserver.selfhost-service-router@v1\u0000", "utf8")
    .update(binding.target, "utf8")
    .update("\u0000", "utf8")
    .update(binding.targetResourceUid, "utf8")
    .update("\u0000", "utf8")
    .update(binding.unavailableToken, "utf8")
    .digest("hex");
  return `selfhost-service-${digest}`;
}

/** Socket path for the Host-owned v2 broker behind one private Service router. */
export function workerdV2ServiceBindingBrokerSocketPath(
  directory: string,
  binding: WorkerdServiceBinding,
): string {
  const router = workerdServiceBindingRouterName(binding);
  const digest = createHash("sha256")
    .update("takoserver.v2-service-binding-broker-socket@1\u0000", "utf8")
    .update(router, "utf8")
    .digest("hex");
  return join(directory, `${digest}.sock`);
}

export function serviceBindingBrokerTargetName(router: string): string {
  const digest = createHash("sha256")
    .update("takoserver.v2-service-binding-broker-target@1\u0000", "utf8")
    .update(router, "utf8")
    .digest("hex");
  return `selfhost-service-target-${digest}`;
}
