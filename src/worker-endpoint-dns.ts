const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u;

export function isWorkerEndpointDnsHostname(value: string): boolean {
  return HOSTNAME_PATTERN.test(value);
}

export function isCanonicalWorkerEndpointSuffix(value: string): boolean {
  return (
    value === value.toLowerCase() &&
    !value.endsWith(".") &&
    value.length <= 253 &&
    isWorkerEndpointDnsHostname(value) &&
    value.split(".").length >= 2 &&
    value !== "localhost" &&
    !value.endsWith(".localhost") &&
    !/^\d+(?:\.\d+){3}$/u.test(value)
  );
}
