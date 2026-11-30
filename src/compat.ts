import { Database } from "bun:sqlite";
import { MIGRATIONS } from "./db-schema.ts";
import { createMemoryObjectStore } from "./objects-mem.ts";
import type { Clock, ObjectStoreAccess, Sql } from "./ports.ts";
import { createSqliteSql } from "./sql-sqlite.ts";
import type { TakoformArtifactTransport } from "./takoform/artifacts/transport.ts";
import { createTakoformHost as assembleTakoformHost } from "./takoform/host.ts";
import { createTakoformHostAuthority } from "./takoform/host-authority.ts";
import { InMemoryTakoformResourceDriver } from "./takoform/memory-driver.ts";
import type { ProvisionLanePorts } from "./takoform/routes.ts";
import type {
  InstalledTakoformBinding,
  InstalledTakoformForm,
  TakoformHost,
  TakoformHostPrincipal,
  TakoformResourceDriver,
} from "./takoform/types.ts";

/**
 * Convenience constructors for embedders and for tests about the protocol
 * rather than about durability.
 *
 * When no storage is supplied these create a private in-memory database with
 * the real migrations applied, so the Host under test is the same code path
 * that runs on D1 — only the storage engine differs. This module reaches for
 * concrete implementations on purpose and is therefore never part of the
 * Workers bundle; the import gate enforces that.
 */

// The migrated schema is the same for every ephemeral database, so the chain
// runs once per process and each call opens its own private copy of it. No
// migration inserts time- or random-dependent rows, and connection settings are
// applied again by createSqliteSql.
let migratedImage: Uint8Array | undefined;

export function createEphemeralSql(): Sql {
  if (migratedImage === undefined) {
    const database = new Database(":memory:");
    for (const migration of MIGRATIONS) database.exec(migration.sql);
    migratedImage = database.serialize();
    database.close();
  }
  return createSqliteSql(Database.deserialize(migratedImage));
}

export interface EphemeralTakoformHostOptions {
  readonly authenticate: (authorization: string | null) => Promise<TakoformHostPrincipal | null>;
  readonly forms: readonly InstalledTakoformForm[];
  readonly bindings?: readonly InstalledTakoformBinding[];
  readonly driver: TakoformResourceDriver;
  readonly sql?: Sql;
  readonly objects?: ObjectStoreAccess;
  readonly artifacts?: TakoformArtifactTransport;
  readonly clock?: Clock;
  readonly randomId?: () => string;
  readonly provision?: ProvisionLanePorts;
  readonly blockingRelations?: (
    tenantId: string,
    resourceUid: string,
  ) => Promise<readonly string[]>;
}

export function createTakoformHost(options: EphemeralTakoformHostOptions): TakoformHost {
  const sql = options.sql ?? createEphemeralSql();
  const objects = options.objects ?? createMemoryObjectStore();
  return assembleTakoformHost({
    sql,
    objects,
    // Tests and the conformance suite authenticate on the header alone; the
    // lane now hands over the whole request so a session can name the
    // organization it is acting for. Adapting here keeps every existing caller
    // spelled the way it was written.
    authenticate: (request: Request) => options.authenticate(request.headers.get("authorization")),
    forms: options.forms,
    authority: createTakoformHostAuthority({
      sql,
      objects,
      hostId: "https://ephemeral.takoserver.invalid",
      candidates: options.forms,
      bindings: options.bindings ?? [],
      technicalAvailability: {
        async resolve() {
          return { executable: true, activated: true, availableToPrincipal: true };
        },
      },
    }),
    ...(options.bindings ? { bindings: options.bindings } : {}),
    driver: options.driver,
    ...(options.artifacts ? { artifacts: options.artifacts } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.randomId ? { randomId: options.randomId } : {}),
    ...(options.provision ? { provision: options.provision } : {}),
    ...(options.blockingRelations ? { blockingRelations: options.blockingRelations } : {}),
  });
}

export function createInMemoryTakoformHost(
  options: Omit<EphemeralTakoformHostOptions, "driver">,
): TakoformHost {
  return createTakoformHost({ ...options, driver: new InMemoryTakoformResourceDriver() });
}
