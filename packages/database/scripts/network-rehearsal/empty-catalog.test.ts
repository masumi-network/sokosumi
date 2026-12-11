import { describe, expect, it } from "vitest";
import {
  type CatalogSnapshot,
  clean,
  compareEmptyCatalog,
  serverEndpoint,
} from "./empty-catalog.js";

const INITDB_PUBLIC_ACL =
  "{pg_database_owner=UC/pg_database_owner,=U/pg_database_owner}";

function snapshot(overrides: Partial<CatalogSnapshot> = {}): CatalogSnapshot {
  return {
    catalogs: {
      pg_class: { builtin: 400, user: 0 },
      pg_largeobject_metadata: { builtin: 0, user: 0 },
    },
    publicOwner: "6171",
    publicAcl: INITDB_PUBLIC_ACL,
    databaseOwnerOid: "6171",
    shared: {
      pg_db_role_setting: 0,
      pg_shdepend: 0,
      pg_subscription: 0,
      pg_shdescription: 0,
      pg_shseclabel: 0,
    },
    preparedXacts: 0,
    logicalReplicationSlots: 0,
    serverVersionNum: "170012",
    databaseName: "target_db",
    searchPath: "pg_catalog",
    lockHeld: true,
    xid: "100",
    ...overrides,
  };
}

const sameEndpoint = {
  target: serverEndpoint({ host: "127.0.0.1", port: 5432 }),
  template: serverEndpoint({ host: "127.0.0.1", port: 5432 }),
};

describe("empty catalog comparison", () => {
  it("accepts clean snapshots from the same server version and different databases", () => {
    const target = snapshot({ databaseName: "target_db" });
    const template = snapshot({
      databaseName: "template_db",
      lockHeld: false,
      xid: null,
    });
    expect(clean(target)).toBeUndefined();
    expect(clean(template)).toBeUndefined();
    expect(() =>
      compareEmptyCatalog(target, template, sameEndpoint),
    ).not.toThrow();
  });

  it("refuses two snapshots that differ only in server version", () => {
    const target = snapshot({
      databaseName: "target_db",
      serverVersionNum: "170012",
    });
    const template = snapshot({
      databaseName: "template_db",
      serverVersionNum: "180007",
      lockHeld: false,
      xid: null,
    });
    expect(() => compareEmptyCatalog(target, template, sameEndpoint)).toThrow(
      "Template is not a clean twin: server version differs.",
    );
  });

  it("refuses prepared transactions when present in target only or in both reference and target", () => {
    const cleanTemplate = snapshot({
      databaseName: "template_db",
      lockHeld: false,
      xid: null,
    });
    const targetWithPrepared = snapshot({
      databaseName: "target_db",
      preparedXacts: 1,
    });
    const templateWithPrepared = snapshot({
      databaseName: "template_db",
      preparedXacts: 1,
      lockHeld: false,
      xid: null,
    });
    expect(() =>
      compareEmptyCatalog(targetWithPrepared, cleanTemplate, sameEndpoint),
    ).toThrow("Database is not empty: pg_prepared_xacts.");
    expect(() =>
      compareEmptyCatalog(
        targetWithPrepared,
        templateWithPrepared,
        sameEndpoint,
      ),
    ).toThrow("Template is not a clean twin: pg_prepared_xacts.");
  });

  it("refuses logical replication slots when present in target only or in both reference and target", () => {
    const cleanTemplate = snapshot({
      databaseName: "template_db",
      lockHeld: false,
      xid: null,
    });
    const targetWithSlot = snapshot({
      databaseName: "target_db",
      logicalReplicationSlots: 1,
    });
    const templateWithSlot = snapshot({
      databaseName: "template_db",
      logicalReplicationSlots: 1,
      lockHeld: false,
      xid: null,
    });
    expect(() =>
      compareEmptyCatalog(targetWithSlot, cleanTemplate, sameEndpoint),
    ).toThrow("Database is not empty: pg_replication_slots.");
    expect(() =>
      compareEmptyCatalog(targetWithSlot, templateWithSlot, sameEndpoint),
    ).toThrow("Template is not a clean twin: pg_replication_slots.");
  });

  it("derives endpoint identity from host and port", () => {
    expect(serverEndpoint({ host: "Localhost", port: 5432 })).toBe(
      serverEndpoint({ host: "localhost", port: 5432 }),
    );
    expect(serverEndpoint({ host: "::1", port: 5432 })).toBe(
      serverEndpoint({ host: "[::1]", port: 5432 }),
    );
    expect(serverEndpoint({ host: "127.0.0.1", port: 5432 })).not.toBe(
      serverEndpoint({ host: "127.0.0.1", port: 5433 }),
    );
    expect(() => serverEndpoint({ host: "", port: 5432 })).toThrow(
      "Template is not a clean twin: endpoint differs.",
    );
    expect(() => serverEndpoint({ host: "127.0.0.1", port: 0 })).toThrow(
      "Template is not a clean twin: endpoint differs.",
    );
  });
});
