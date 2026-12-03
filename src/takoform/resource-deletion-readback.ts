import { isSha256Digest as isDigest } from "../json.ts";
import type { JsonObject, Row, Sql } from "../ports.ts";
import type { ResourceDeletionEffect, ResourceDeletionTombstone, TakoformStore } from "./store.ts";
import { integerColumn, recordValue, resourceAttestationFormRef, text } from "./stored-values.ts";
import { TakoformHostError } from "./types.ts";

export function createResourceDeletionReadback(sql: Pick<Sql, "query">) {
  function readAttestationRows(key: Pick<ResourceDeletionTombstone, "tenantId" | "resourceUid">) {
    return sql.query(
      `SELECT * FROM tf_resource_deletion_attestations
         WHERE tenant_id = ? AND resource_uid = ? LIMIT 2`,
      [key.tenantId, key.resourceUid],
    );
  }
  return {
    readAttestationRows,

    async readResourceEffectLedger(
      tenantId: string,
      resourceUid: string,
    ): Promise<readonly ResourceDeletionEffect[]> {
      const rows = await sql.query(
        `SELECT event_id, effect_id, effect_kind, phase, operation_mode,
                provider_pack_ref, provider_installation_ref, native_id, target_json
         FROM tf_resource_provider_effects
         WHERE tenant_id = ? AND resource_uid = ?
         ORDER BY created_at, event_id`,
        [tenantId, resourceUid],
      );
      return rows.map(resourceProviderEffect);
    },

    async readResourceDeletion(
      this: Pick<TakoformStore, "readResourceEffectLedger">,
      tenantId: string,
      resourceUid: string,
    ): Promise<ResourceDeletionTombstone | null> {
      const rows = await readAttestationRows({ tenantId, resourceUid });
      if (rows.length > 1) throw new TakoformHostError("backend_unavailable", 503);
      if (!rows[0]) return null;
      const parsed = resourceDeletionTombstone(rows[0]);
      const ledger = await this.readResourceEffectLedger(tenantId, resourceUid);
      return ledger.length > 0 ? { ...parsed, effects: ledger } : parsed;
    },
  };
}

export function resourceDeletionTombstone(row: Row): ResourceDeletionTombstone {
  const formRef = resourceAttestationFormRef(row.form_ref_json);
  const effectsValue = JSON.parse(text(row.effects_json)) as unknown;
  const apiVersion = text(row.api_version);
  const kind = text(row.kind);
  if (!Array.isArray(effectsValue) || formRef.apiVersion !== apiVersion || formRef.kind !== kind) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const effects = effectsValue.map(resourceDeletionEffect);
  const state = text(row.state);
  if (state !== "live" && state !== "pending" && state !== "closed" && state !== "cancelled") {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const closureFence = row.closure_fence;
  if (typeof closureFence !== "number" || !Number.isSafeInteger(closureFence)) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const evidence =
    typeof row.evidence_json === "string" ? (JSON.parse(row.evidence_json) as unknown) : undefined;
  if (evidence !== undefined && !recordValue(evidence)) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const evidenceRef = row.evidence_ref;
  if (evidenceRef !== null && !isDigest(evidenceRef)) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const evidenceEffectDigest = row.evidence_effect_digest;
  if (evidenceEffectDigest !== null && !isDigest(evidenceEffectDigest)) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const evidenceCheckedAt = row.evidence_checked_at;
  if (
    evidenceCheckedAt !== null &&
    (typeof evidenceCheckedAt !== "number" || !Number.isSafeInteger(evidenceCheckedAt))
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const evidenceStatus = row.evidence_status;
  if (
    evidenceStatus !== null &&
    evidenceStatus !== "absent" &&
    evidenceStatus !== "present" &&
    evidenceStatus !== "indeterminate"
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  return {
    tenantId: text(row.tenant_id),
    resourceUid: text(row.resource_uid),
    address: {
      tenantId: text(row.tenant_id),
      space: text(row.space),
      apiVersion,
      kind,
      name: text(row.name),
    },
    formRef,
    state,
    closureFence,
    effects,
    ...(evidence ? { evidenceJson: evidence as JsonObject } : {}),
    ...(typeof evidenceRef === "string" ? { evidenceRef } : {}),
    ...(typeof evidenceEffectDigest === "string" ? { evidenceEffectDigest } : {}),
    ...(typeof evidenceCheckedAt === "number"
      ? { evidenceCheckedAt: new Date(evidenceCheckedAt).toISOString() }
      : {}),
    ...(evidenceStatus ? { evidenceStatus } : {}),
    createdAt: new Date(integerColumn(row.created_at)).toISOString(),
    updatedAt: new Date(integerColumn(row.updated_at)).toISOString(),
  };
}

function resourceDeletionEffect(value: unknown): ResourceDeletionEffect {
  if (!recordValue(value) || typeof value.operationId !== "string") {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const phase = value.phase;
  if (
    phase !== "planned" &&
    phase !== "dispatched" &&
    phase !== "succeeded" &&
    phase !== "cancelled"
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const kind = value.kind;
  if (
    kind !== undefined &&
    kind !== "apply" &&
    kind !== "import" &&
    kind !== "provision" &&
    kind !== "transfer-export" &&
    kind !== "transfer-import" &&
    kind !== "verify" &&
    kind !== "cancel-delete" &&
    kind !== "delete"
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const operationMode = value.operationMode;
  if (operationMode !== undefined && operationMode !== "initial" && operationMode !== "recovery") {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const providerPackRef = value.providerPackRef;
  const providerInstallationRef = value.providerInstallationRef;
  const nativeId = value.nativeId;
  const target = value.target;
  const disposition = value.disposition;
  if (
    (providerPackRef !== undefined && typeof providerPackRef !== "string") ||
    (providerInstallationRef !== undefined && typeof providerInstallationRef !== "string") ||
    (nativeId !== undefined && typeof nativeId !== "string") ||
    (target !== undefined && !recordValue(target)) ||
    (disposition !== undefined && disposition !== "deleted" && disposition !== "retained")
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  return {
    ...(typeof value.eventId === "string" ? { eventId: value.eventId } : {}),
    operationId: value.operationId,
    ...(kind ? { kind } : {}),
    phase,
    ...(operationMode ? { operationMode } : {}),
    ...(typeof providerPackRef === "string" ? { providerPackRef } : {}),
    ...(typeof providerInstallationRef === "string" ? { providerInstallationRef } : {}),
    ...(typeof nativeId === "string" ? { nativeId } : {}),
    ...(recordValue(target) ? { target: target as JsonObject } : {}),
    ...(disposition === "deleted" || disposition === "retained" ? { disposition } : {}),
  };
}

function resourceProviderEffect(row: Row): ResourceDeletionEffect {
  const phase = text(row.phase);
  if (
    phase !== "planned" &&
    phase !== "dispatched" &&
    phase !== "succeeded" &&
    phase !== "cancelled"
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const operationMode = text(row.operation_mode);
  if (operationMode !== "initial" && operationMode !== "recovery") {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  const kind = text(row.effect_kind);
  if (
    kind !== "apply" &&
    kind !== "import" &&
    kind !== "provision" &&
    kind !== "transfer-export" &&
    kind !== "transfer-import" &&
    kind !== "verify" &&
    kind !== "cancel-delete" &&
    kind !== "delete"
  ) {
    throw new TakoformHostError("backend_unavailable", 503);
  }
  return {
    eventId: text(row.event_id),
    operationId: text(row.effect_id),
    kind,
    phase,
    operationMode,
    ...(typeof row.provider_pack_ref === "string"
      ? { providerPackRef: row.provider_pack_ref }
      : {}),
    ...(typeof row.provider_installation_ref === "string"
      ? { providerInstallationRef: row.provider_installation_ref }
      : {}),
    ...(typeof row.native_id === "string" ? { nativeId: row.native_id } : {}),
    ...(typeof row.target_json === "string"
      ? (() => {
          try {
            const parsed = JSON.parse(row.target_json) as unknown;
            if (!recordValue(parsed)) throw new Error("invalid target descriptor");
            return { target: parsed as JsonObject };
          } catch {
            throw new TakoformHostError("backend_unavailable", 503);
          }
        })()
      : {}),
  };
}
