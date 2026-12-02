import type { Row, Sql } from "../ports.ts";
import type { TakoformStoredResource } from "./types.ts";

/** A resource as an inventory shows it: address, lineage, and last movement. */
export interface ResourceListing {
  readonly space: string;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly uid: string;
  readonly generation: string;
  readonly revision: string;
  readonly updatedAt: string;
  readonly resource: TakoformStoredResource;
}

export interface OperationListing {
  readonly id: string;
  readonly operation: string;
  readonly state: string;
  readonly createdAt: string;
}

export interface ResourceInventoryPageOptions {
  readonly space?: string | undefined;
  readonly limit: number;
  readonly cursor?: string | undefined;
}

/** Reads resource inventory and recent operations from durable Takoform state. */
export function createTakoformInventoryStore(
  sql: Pick<Sql, "query">,
  text: (value: unknown) => string,
) {
  function resourceListing(row: Row): ResourceListing {
    return {
      space: text(row.space),
      apiVersion: text(row.api_version),
      kind: text(row.kind),
      name: text(row.name),
      uid: text(row.uid),
      generation: text(row.generation),
      revision: text(row.revision),
      updatedAt: new Date(Number(row.updated_at)).toISOString(),
      resource: JSON.parse(text(row.resource_json)) as TakoformStoredResource,
    };
  }

  return {
    resourceListing,

    async orphanedResources(installedDigests: readonly string[], limit: number) {
      if (installedDigests.length === 0) return [];
      const placeholders = installedDigests.map(() => "?").join(", ");
      const rows = await sql.query(
        `SELECT space, name, kind FROM tf_resources
         WHERE json_extract(resource_json, '$.form.formRef.schemaDigest') NOT IN (${placeholders})
         ORDER BY updated_at DESC LIMIT ?`,
        [...installedDigests, limit],
      );
      return rows.map((row) => ({
        space: text(row.space),
        name: text(row.name),
        kind: text(row.kind),
      }));
    },

    async listResources(tenantId: string, { space, limit, cursor }: ResourceInventoryPageOptions) {
      const page = Math.min(Math.max(limit, 1), 200);
      const seek = decodeCursor(cursor);
      const rows = await sql.query(
        `SELECT space, api_version, kind, name, uid, generation, revision,
                updated_at, resource_json
         FROM tf_resources
         WHERE tenant_id = ?
           ${space === undefined ? "" : "AND space = ?"}
           ${seek === null ? "" : "AND (updated_at < ? OR (updated_at = ? AND uid < ?))"}
         ORDER BY updated_at DESC, uid DESC
         LIMIT ?`,
        [
          tenantId,
          ...(space === undefined ? [] : [space]),
          ...(seek === null ? [] : [seek.updatedAt, seek.updatedAt, seek.uid]),
          page + 1,
        ],
      );
      // One row past the page is read only to learn whether another page
      // exists. Handing back a cursor that leads nowhere is worse than none.
      const visible = rows.slice(0, page);
      const last = visible[visible.length - 1];
      return {
        resources: visible.map(resourceListing),
        cursor:
          rows.length > page && last
            ? encodeCursor({
                updatedAt: Number(last.updated_at),
                uid: text(last.uid),
              })
            : null,
      };
    },

    async resourceByUid(tenantId: string, uid: string) {
      // LIMIT 2 is an integrity check: uid generation is expected to be unique,
      // but old schemas did not enforce it. Ambiguity must never mint reach to
      // one arbitrary backend resource.
      const rows = await sql.query(
        `SELECT space, api_version, kind, name, uid, generation, revision,
                updated_at, resource_json
         FROM tf_resources
         WHERE tenant_id = ? AND uid = ?
         LIMIT 2`,
        [tenantId, uid],
      );
      if (rows.length === 0) return null;
      if (rows.length !== 1) throw new Error("duplicate_resource_uid");
      return resourceListing(rows[0] as Row);
    },

    async listOperations(tenantId: string, limit: number): Promise<readonly OperationListing[]> {
      const rows = await sql.query(
        `SELECT id, operation, state, created_at FROM tf_operations
         WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
        [tenantId, Math.min(Math.max(limit, 1), 200)],
      );
      return rows.map((row) => ({
        id: text(row.id),
        operation: text(row.operation),
        state: text(row.state),
        createdAt: text(row.created_at),
      }));
    },
  };
}

/**
 * Page cursors carry the sort key, not an offset.
 *
 * An opaque string keeps a caller from treating it as a position they may
 * compute, and an unreadable one is ignored, which reads as "start from the
 * beginning" rather than an error a person can do nothing about.
 */
function encodeCursor(seek: { readonly updatedAt: number; readonly uid: string }): string {
  return btoa(`${seek.updatedAt}:${seek.uid}`)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function decodeCursor(
  cursor: string | undefined,
): { readonly updatedAt: number; readonly uid: string } | null {
  if (cursor === undefined || cursor === "") return null;
  let decoded: string;
  try {
    decoded = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    return null;
  }
  const separator = decoded.indexOf(":");
  const updatedAt = Number(decoded.slice(0, separator));
  const uid = decoded.slice(separator + 1);
  if (separator < 1 || !Number.isSafeInteger(updatedAt) || uid === "") return null;
  return { updatedAt, uid };
}
