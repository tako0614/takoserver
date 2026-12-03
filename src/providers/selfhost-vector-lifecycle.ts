import { createHash } from "node:crypto";
import { canonicalJson } from "../json.ts";
import type { JsonObject } from "../ports.ts";
import {
  type ApplyInput,
  failed,
  type ProviderOffering,
  type ProviderTicket,
  type ResourceIdentity,
  succeeded,
} from "../provider-port.ts";
import {
  parseVectorIndexConfig,
  type VectorIndexConfig,
  VectorIndexInvalidSpecError,
} from "../vector-index-codec.ts";
import {
  type VectorIndexIndex,
  type VectorIndexScope,
  type VectorIndexStore,
  VectorIndexStoreError,
} from "../vector-index-store.ts";

export const VECTOR_NATIVE_PREFIX = "selfhost-vector";

export function createSelfhostVectorLifecycle(
  options: {
    readonly offerings: readonly ProviderOffering[];
    readonly vectorIndexStore?: VectorIndexStore;
  },
  resourceUidPattern: RegExp,
  errorCode: (error: unknown) => string | undefined,
) {
  function selfhostVectorScope(identity: ResourceIdentity): VectorIndexScope | null {
    if (
      typeof identity.tenantRef !== "string" ||
      !boundedSelfhostVectorString(identity.tenantRef, 1, 255) ||
      identity.tenantRef.includes("\u0000") ||
      typeof identity.uid !== "string" ||
      !resourceUidPattern.test(identity.uid) ||
      !boundedSelfhostVectorString(identity.uid, 3, 128)
    ) {
      return null;
    }
    return { tenantId: identity.tenantRef, resourceUid: identity.uid };
  }

  /**
   * VectorIndex is intentionally opt-in on self-host.  The offering must be a
   * member of this provider's explicitly composed offering set and the
   * host-private SQL service must be present; a caller cannot turn on a
   * candidate Form merely by spelling its kind in an operation.
   */
  const isConfiguredVectorIndexOffering = (offering: ProviderOffering): boolean =>
    options.vectorIndexStore !== undefined &&
    offering.form.kind === "VectorIndex" &&
    options.offerings.some(
      (candidate) =>
        candidate.id === offering.id &&
        candidate.form.kind === "VectorIndex" &&
        canonicalJson(candidate.form) === canonicalJson(offering.form),
    );

  const vectorIndexFailure = (error: unknown): ProviderTicket =>
    selfhostVectorStoreFailure(error, errorCode);

  const vectorApply = async (input: ApplyInput): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) {
      return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    }
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.previous && input.previous.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    let config: VectorIndexConfig;
    try {
      config = parseVectorIndexConfig(input.spec);
    } catch (error) {
      return vectorIndexFailure(error);
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      await store.ensureIndex({ ...scope, config });
      const index = await store.readIndex(scope);
      if (!index) {
        return failed("unavailable", "the VectorIndex index is not durable", true);
      }
      if (!sameSelfhostVectorConfig(index.config, config)) {
        return failed("conflict", "the VectorIndex configuration is immutable");
      }
      const count = await store.readCount(scope);
      return selfhostVectorSucceeded(expectedNativeId, index, count);
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorObserve = async (input: {
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
    readonly spec: JsonObject;
  }): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    let config: VectorIndexConfig;
    try {
      config = parseVectorIndexConfig(input.spec);
    } catch (error) {
      return vectorIndexFailure(error);
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      const index = await store.readIndex(scope);
      if (!index) return failed("not_found", "the VectorIndex index is absent");
      if (!sameSelfhostVectorConfig(index.config, config)) {
        return failed("conflict", "the VectorIndex configuration is immutable");
      }
      const count = await store.readCount(scope);
      return selfhostVectorSucceeded(expectedNativeId, index, count);
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorDelete = async (input: {
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
  }): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      await store.deleteIndex(scope);
      // The lifecycle acknowledgement is not the SQL DELETE itself: prove the
      // application-visible absence before telling the Host the Resource is
      // gone.  This also makes an unknown/idempotent delete safe.
      const remaining = await store.readIndex(scope);
      if (remaining) {
        return failed("unavailable", "the VectorIndex delete is not yet visible", true);
      }
      return succeeded({
        nativeId: input.nativeId,
        observed: { deleted: true },
        outputs: {},
        disposition: "deleted",
      });
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorRecoverApply = async (input: ApplyInput): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.previous && input.previous.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    let config: VectorIndexConfig;
    try {
      config = parseVectorIndexConfig(input.spec);
    } catch (error) {
      return vectorIndexFailure(error);
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      const index = await store.readIndex(scope);
      if (!index) {
        return failed("unavailable", "the VectorIndex apply outcome is indeterminate", true);
      }
      if (!sameSelfhostVectorConfig(index.config, config)) {
        return failed("conflict", "the VectorIndex configuration is immutable");
      }
      const count = await store.readCount(scope);
      return selfhostVectorSucceeded(expectedNativeId, index, count);
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  const vectorRecoverDelete = async (input: {
    readonly nativeId: string;
    readonly identity: ResourceIdentity;
  }): Promise<ProviderTicket> => {
    const scope = selfhostVectorScope(input.identity);
    if (!scope) return failed("invalid_spec", "the VectorIndex requires a valid Resource UID");
    const expectedNativeId = selfhostVectorNativeId(scope);
    if (input.nativeId !== expectedNativeId) {
      return failed("conflict", "the VectorIndex Resource identity has changed");
    }
    const store = options.vectorIndexStore;
    if (!store) return failed("invalid_spec", "the VectorIndex offering is not configured");
    try {
      const remaining = await store.readIndex(scope);
      if (remaining) {
        return failed("unavailable", "the local VectorIndex delete outcome is not proven", true);
      }
      return succeeded({ nativeId: input.nativeId, observed: { deleted: true }, outputs: {} });
    } catch (error) {
      return vectorIndexFailure(error);
    }
  };

  return {
    isConfiguredVectorIndexOffering,
    selfhostVectorScope,
    vectorApply,
    vectorObserve,
    vectorDelete,
    vectorRecoverApply,
    vectorRecoverDelete,
  };
}

export function selfhostVectorNativeId(scope: VectorIndexScope): string {
  const digest = createHash("sha256")
    .update(`${scope.tenantId}\u0000${scope.resourceUid}`, "utf8")
    .digest("hex");
  return `${VECTOR_NATIVE_PREFIX}:tvi-${digest}`;
}

function sameSelfhostVectorConfig(left: VectorIndexConfig, right: VectorIndexConfig): boolean {
  return (
    left.dimension === right.dimension &&
    left.metric === right.metric &&
    canonicalJson(left.filterKeys) === canonicalJson(right.filterKeys)
  );
}

function selfhostVectorSucceeded(
  nativeId: string,
  index: VectorIndexIndex,
  count: number,
): ProviderTicket {
  return succeeded({
    nativeId,
    observed: {
      dimension: index.config.dimension,
      metric: index.config.metric,
      filterKeys: [...index.config.filterKeys],
      count,
    },
    outputs: {},
  });
}

function selfhostVectorStoreFailure(
  error: unknown,
  errorCode: (error: unknown) => string | undefined,
): ProviderTicket {
  const code =
    error instanceof VectorIndexInvalidSpecError
      ? "invalid_spec"
      : error instanceof VectorIndexStoreError
        ? error.code
        : (() => {
            const value = errorCode(error);
            return value === "invalid_spec" || value === "quota" || value === "unavailable"
              ? value
              : "unavailable";
          })();
  switch (code) {
    case "invalid_spec":
      return failed("invalid_spec", "the VectorIndex declaration is invalid");
    case "quota":
      return failed("quota", "the VectorIndex record quota has been reached");
    case "unavailable":
      return failed("unavailable", "the VectorIndex storage is unavailable", true);
  }
}

export function boundedSelfhostVectorString(
  value: string,
  minimum: number,
  maximum: number,
): boolean {
  const length = [...value].length;
  return length >= minimum && length <= maximum;
}
