/** Host-only inspected object/configured network binding, never a tenant selector.
 * A stopped binding does not establish a kernel endpoint or installed filter.
 */
export interface DockerContainerNativeIdentity {
  readonly backend: "docker";
  readonly installationId: string;
  readonly resourceUid: string;
  readonly incarnationId: string;
  readonly revision: string;
  readonly nativeId: string;
  readonly network: string;
  /** Daemon-recorded immutable network configuration, also checked against owned network readback. */
  readonly networkId: string;
  readonly image: string;
  readonly imageId: string;
  readonly identityLabel: string;
  readonly revisionLabel: string;
}

/** Nonsecret Host authority/policy references, not Container Form fields. */
export interface DockerContainerRuntimePolicy {
  readonly tenantRef: string;
  readonly generation: number;
  readonly policyDigest: string;
  readonly outboundInternet: boolean;
}
