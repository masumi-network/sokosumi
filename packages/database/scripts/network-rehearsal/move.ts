import { performance } from "node:perf_hooks";
import type { Client } from "pg";
import {
  type CatalogObject,
  type Check,
  compareInventory,
  destination,
  digest,
  equivalent,
  linkTables,
  networkEnums,
  networkFunctions,
  networkTables,
  objectKey,
  objectName,
  publicCatalog,
  qualified,
  quote,
  RehearsalError,
  sharedObjects,
  sqlState,
  tableDestination,
  userSchemas,
} from "./catalog.js";
import {
  type BoundLink,
  bindLinkRelations,
  historyJobTagsGate,
  layouts,
  linkNetworkCheckGate,
  nonemptyPreprodGate,
  orphanGate,
  requireReadCommitted,
  sokoBotCatchUpGate,
  sokoBotScheduleTagsGate,
  taskEventTagsGate,
  taskPaymentClaimsGate,
  validatedKeysGate,
} from "./checks.js";
import {
  type PlacementBinding,
  type ProtectedLayout,
  protect,
} from "./placement.js";

export type Timing = { name: string; milliseconds: number };
export type Time = <T>(name: string, run: () => Promise<T>) => Promise<T>;

export function recordTiming(timings: Timing[]): Time {
  return async (name, run) => {
    const start = performance.now();
    try {
      return await run();
    } finally {
      timings.push({ name, milliseconds: performance.now() - start });
    }
  };
}

const ddlKinds = new Map([
  ["table", "TABLE"],
  ["enum", "TYPE"],
  ["function", "FUNCTION"],
  ["view", "VIEW"],
  ["materialized view", "MATERIALIZED VIEW"],
  ["sequence", "SEQUENCE"],
]);

function objectIdentifier(row: CatalogObject) {
  return row.kind === "function"
    ? `${quote(row.schema)}.${row.details.declaration}${row.name.slice(row.name.indexOf("("))}`
    : qualified(row.schema, row.name);
}

function setSchema(row: CatalogObject, schema: string) {
  return `ALTER ${ddlKinds.get(row.kind)} ${objectIdentifier(row)} SET SCHEMA ${quote(schema)}`;
}

function moveObjects(catalog: CatalogObject[]) {
  return catalog.filter(
    (row) =>
      ddlKinds.has(row.kind) &&
      !row.details.ownedBy &&
      destination(row) !== "public",
  );
}

// Every function or enum not listed as Network is shared by placement rule.
function verifyInventory(catalog: CatalogObject[], reverse = false) {
  for (const row of catalog) {
    if (row.kind.startsWith("unsupported ")) {
      throw new RehearsalError(
        `Unexpected object ${objectName(row)} (${row.kind}).`,
      );
    }
  }
  const relations = catalog.filter(
    (row) =>
      !row.table &&
      (!row.details.ownedBy || sharedObjects.has(row.name)) &&
      !row.details.extension &&
      ![
        "enum",
        "function",
        "extension",
        "schema",
        "schema comment",
        "default privileges",
        "role search paths",
      ].includes(row.kind) &&
      !(
        row.kind === "table" &&
        row.name === "_prisma_migrations" &&
        row.schema === "public"
      ),
  );
  const expected = new Map([
    ...Array.from(networkTables, (name) => [name, "mainnet"] as const),
    ...Array.from(sharedObjects, (name) => [name, "shared"] as const),
  ]);
  for (const row of relations) {
    const schema = expected.get(row.name);
    if (
      !schema ||
      !ddlKinds.has(row.kind) ||
      (reverse && row.schema !== schema)
    ) {
      throw new RehearsalError(
        `Unexpected object ${objectName(row)} (${row.kind}).`,
      );
    }
    expected.delete(row.name);
  }
  if (expected.size) {
    throw new RehearsalError(
      `Missing placement objects: ${[...expected.keys()].sort().join(", ")}.`,
    );
  }
  for (const [kind, names] of [
    ["enum", networkEnums],
    ["function", networkFunctions],
  ] as const) {
    const actual = new Set(
      catalog
        .filter(
          (row) => row.kind === kind && (!reverse || row.schema === "mainnet"),
        )
        .map((row) => row.name),
    );
    for (const name of names) {
      if (!actual.has(name))
        throw new RehearsalError(`Missing Network ${kind} ${name}.`);
    }
  }
}

const clauseForTriggerState = new Map([
  ["D", "DISABLE TRIGGER"],
  ["R", "ENABLE REPLICA TRIGGER"],
  ["A", "ENABLE ALWAYS TRIGGER"],
]);

function cloneDefinitions(
  catalog: CatalogObject[],
  keyOrder: Map<string, number>,
) {
  const network = catalog.filter((row) => destination(row) === "mainnet");
  const tables = network.filter((row) => row.kind === "table");
  const statements: string[] = [];
  for (const row of network.filter(({ kind }) => kind === "enum")) {
    const labels = row.details.labels?.map(
      (label) => "'" + label.replaceAll("'", "''") + "'",
    );
    statements.push(
      `CREATE TYPE ${quote(row.name)} AS ENUM (${labels?.join(", ")})`,
    );
  }
  for (const row of network.filter(({ kind }) => kind === "function")) {
    if (row.definition) statements.push(row.definition);
  }
  for (const table of tables) {
    if (
      table.details.persistence !== "p" ||
      table.details.accessMethod !== "heap" ||
      table.details.options?.length
    ) {
      throw new RehearsalError(
        `Review table storage before cloning ${table.name}.`,
      );
    }
    const columns = network
      .filter((row) => row.kind === "column" && row.table === table.name)
      .sort(
        (a, b) => Number(a.details.attribute) - Number(b.details.attribute),
      );
    const namedNotNulls = new Map(
      network
        .filter(
          (row) =>
            row.table === table.name && row.details.constraintKind === "n",
        )
        .map((row) => [row.details.constraintColumn, row.name]),
    );
    const definitions = columns.map((column) => {
      const { columnType, collation, notNull, identity, generated } =
        column.details;
      if (identity || generated) {
        throw new RehearsalError(
          `Review generated or identity column ${objectName(column)} before cloning.`,
        );
      }
      const notNullName = namedNotNulls.get(column.name);
      return [
        quote(column.name),
        columnType,
        collation ? `COLLATE ${collation}` : null,
        column.definition ? `DEFAULT ${column.definition}` : null,
        notNullName ? `CONSTRAINT ${quote(notNullName)}` : null,
        notNull ? "NOT NULL" : null,
      ]
        .filter(Boolean)
        .join(" ");
    });
    statements.push(
      `CREATE TABLE ${quote(table.name)} (${definitions.join(", ")})`,
    );
  }
  for (const row of network.filter(({ kind }) => kind === "sequence")) {
    throw new RehearsalError(
      `Review Network sequence ${objectName(row)} before cloning.`,
    );
  }
  const addConstraint = (row: CatalogObject) =>
    `ALTER TABLE ${quote(row.table)} ADD CONSTRAINT ${quote(row.name)} ${row.definition}`;
  for (const row of network.filter(
    ({ kind, details }) =>
      kind === "constraint" && details.constraintKind !== "n",
  )) {
    statements.push(addConstraint(row));
  }
  for (const row of network.filter(
    ({ kind, details }) => kind === "index" && !details.backedByConstraint,
  )) {
    if (row.definition) statements.push(row.definition);
  }
  // Keep the relative creation order of native keys on the same parent.
  const keys = network
    .filter(({ kind }) => kind === "foreign key")
    .sort(
      (a, b) =>
        Number(keyOrder.get(objectKey(a))) - Number(keyOrder.get(objectKey(b))),
    );
  statements.push(...keys.map(addConstraint));
  for (const row of network.filter(({ kind }) => kind === "trigger")) {
    if (row.definition) statements.push(row.definition);
    const clause = clauseForTriggerState.get(row.details.enabled ?? "");
    if (clause)
      statements.push(
        `ALTER TABLE ${quote(row.table)} ${clause} ${quote(row.name)}`,
      );
  }
  return statements;
}

async function verifyCloneAccess(db: Client, catalog: CatalogObject[]) {
  if (
    !catalog.find((row) => row.kind === "schema" && row.schema === "public")
      ?.details.defaultSchemaPrivileges
  ) {
    throw new RehearsalError(
      "Custom public schema owner or ACL. Review the grants before moving.",
    );
  }
  if (
    catalog.some(
      (row) => row.kind === "default privileges" && row.details.schemaScoped,
    )
  ) {
    throw new RehearsalError(
      "Schema-scoped default privileges require an explicit split policy before moving.",
    );
  }
  const {
    rows: [role],
  } = await db.query<{ owner: string }>(
    "SELECT pg_catalog.md5(current_user::text) AS owner",
  );
  for (const row of catalog.filter((row) => destination(row) === "mainnet")) {
    const { acl, rowTypeAcl, owner, comment, rowSecurity, forceRowSecurity } =
      row.details;
    if (
      acl ||
      rowTypeAcl ||
      (owner && owner !== role.owner) ||
      comment ||
      rowSecurity ||
      forceRowSecurity ||
      row.kind === "policy" ||
      row.kind === "rule"
    ) {
      throw new RehearsalError(
        `Preprod cannot faithfully clone access or metadata for ${row.kind} ${objectName(row)}.`,
      );
    }
  }
}

async function nativeKeyOrder(db: Client) {
  const { rows } = await db.query<{ key: string[]; ordinal: number }>(`
    SELECT ARRAY['foreign key', ns.nspname, c.relname, co.conname] AS key,
      row_number() OVER (ORDER BY co.oid)::int AS ordinal
    FROM pg_catalog.pg_constraint co
    JOIN pg_catalog.pg_class c ON c.oid = co.conrelid
    JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
    WHERE co.contype = 'f' AND ns.nspname = 'public'
  `);
  return new Map(
    rows.map(({ key, ordinal }) => [JSON.stringify(key), ordinal]),
  );
}

export type CrossingKey = readonly [
  child: string,
  columns: readonly string[],
  parent: string,
];

export const crossingKeys = (catalog: CatalogObject[]) =>
  catalog.filter(
    (row) =>
      row.details.reference?.schema === "public" &&
      destination(row) !==
        (networkTables.has(row.details.reference.table) ? "mainnet" : "shared"),
  );

export function crossingInventory(
  before: CatalogObject[],
  expected: readonly CrossingKey[],
): Check {
  const live = crossingKeys(before).map(({ table, details }) =>
    JSON.stringify([
      table,
      details.reference?.sourceColumns,
      details.reference?.table,
    ]),
  );
  const reviewed = expected.map((key) => JSON.stringify(key));
  return {
    name: "Crossing keys match the reviewed Core inventory",
    pass: equivalent(live.toSorted(), reviewed.toSorted()),
    detail: `${live.length} catalogued links, ${reviewed.length} reviewed links.`,
  };
}

// Ticket 54 will fill these steps after the owner has decided the policy.
async function applyCrossingKeyDecision(): Promise<void> {}
async function reverseCrossingKeyDecision(): Promise<void> {}

async function transaction<T>(
  db: Client,
  dryRun: boolean,
  run: () => Promise<T>,
): Promise<T> {
  await db.query("BEGIN");
  try {
    await requireReadCommitted(db, "The move");
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '5min'");
    await db.query("SET LOCAL standard_conforming_strings = on");
    await db.query("SET LOCAL row_security = off");
    await db.query("SET LOCAL quote_all_identifiers = off");
    const result = await run();
    await db.query(dryRun ? "ROLLBACK" : "COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

function markerChecksum(catalog: CatalogObject[]) {
  return digest(
    JSON.stringify(
      publicCatalog(
        catalog
          .filter(
            (row) =>
              (row.kind !== "schema comment" || row.schema !== "mainnet") &&
              row.kind !== "default privileges",
          )
          .map((row) => {
            if (row.kind !== "schema" || row.schema !== "public") return row;
            const {
              acl: _acl,
              defaultSchemaPrivileges: _def,
              ...details
            } = row.details;
            return { ...row, details };
          }),
      ),
    ),
  );
}

export function matchesMoveMarker(catalog: CatalogObject[], runId: string) {
  const marker = catalog.find(
    (row) => row.kind === "schema comment" && row.schema === "mainnet",
  );
  return (
    marker?.definition ===
    `network-rehearsal-v1:${runId}:${markerChecksum(catalog)}`
  );
}

export async function move(
  db: Client,
  time: Time,
  mode: "move" | "dry-run" | "rollback",
  log: (message: string) => void,
  runId: string,
  expectedCrossingKeys: readonly CrossingKey[] = [],
): Promise<PlacementBinding | undefined> {
  return transaction(db, mode === "dry-run", async () => {
    await db.query("SELECT pg_catalog.pg_advisory_xact_lock(40, 45)");
    const schemas = await userSchemas(db);
    const expected =
      mode === "rollback"
        ? ["mainnet", "preprod", "public", "shared"]
        : ["public"];
    if (JSON.stringify(schemas) !== JSON.stringify(expected)) {
      throw new RehearsalError(
        `Expected schemas ${expected.join(", ")}. Found ${schemas.join(", ")}.`,
      );
    }

    if (mode === "rollback") {
      const split = await time("Protect and read split catalog", () =>
        protect(db, "split", undefined, time),
      );
      if (!matchesMoveMarker(split.catalog, runId)) {
        throw new RehearsalError(
          "Move marker or catalog digest differs from this run. No schemas were reversed.",
        );
      }
      const originals = split.catalog.filter((row) => row.schema !== "preprod");
      verifyInventory(originals, true);
      await time("Ticket 54 reversal (pending)", reverseCrossingKeyDecision);
      await time("Remove empty Preprod", async () => {
        const preprod = split.catalog.filter((row) => row.schema === "preprod");
        const tables = preprod.filter(({ kind }) => kind === "table");
        const names = tables.map((row) => qualified(row.schema, row.name));
        if (names.length) {
          for (const name of names) {
            const {
              rows: [row],
            } = await db.query<{ occupied: boolean }>(
              `SELECT EXISTS (SELECT FROM ${name}) AS occupied`,
            );
            if (row.occupied)
              throw new RehearsalError(`Rollback requires empty ${name}.`);
          }
          await db.query(`DROP TABLE ${names.join(", ")} RESTRICT`);
        }
        for (const kind of ["function", "enum"]) {
          const objects = preprod.filter((row) => row.kind === kind);
          if (objects.length) {
            await db.query(
              `DROP ${ddlKinds.get(kind)} ${objects.map(objectIdentifier).join(", ")} RESTRICT`,
            );
          }
        }
        await db.query("DROP SCHEMA preprod RESTRICT");
      });
      await time("Restore public objects", async () => {
        for (const row of originals.filter(
          (row) =>
            row.schema !== "public" &&
            ddlKinds.has(row.kind) &&
            !row.details.ownedBy,
        )) {
          await db.query(setSchema(row, "public"));
        }
        await db.query("DROP SCHEMA mainnet, shared RESTRICT");
      });
      return undefined;
    }

    const source = await time(
      "Validate source and resolve placement",
      async () => {
        const bound = await protect(db, "public", undefined, time);
        verifyInventory(bound.catalog);
        await verifyCloneAccess(db, bound.catalog);
        const crossings = crossingInventory(
          bound.catalog,
          expectedCrossingKeys,
        );
        if (!crossings.pass) {
          throw new RehearsalError(`${crossings.name}: ${crossings.detail}`);
        }
        return bound;
      },
    );
    const catalog = source.catalog;
    const objects = moveObjects(catalog);
    const clone = cloneDefinitions(catalog, await nativeKeyOrder(db));
    if (mode === "dry-run") {
      for (const row of objects) {
        log(
          `${objectName(row)} → ${destination(row)} (${row.kind === "table" ? "ACCESS EXCLUSIVE on relation and dependent indexes" : "DDL object locks"})`,
        );
      }
      for (const name of [...networkTables].sort()) {
        log(
          `Clone mainnet.${name} → preprod.${name} (locks on the new table and its indexes).`,
        );
      }
      log(
        `Preprod: ${clone.length} DDL statements. Native key creation also locks referenced shared tables (SHARE ROW EXCLUSIVE).`,
      );
    }
    await time("Create schemas", async () => {
      for (const schema of ["shared", "mainnet", "preprod"]) {
        await db.query(
          `CREATE SCHEMA ${quote(schema)} AUTHORIZATION pg_database_owner`,
        );
        await db.query(`GRANT USAGE ON SCHEMA ${quote(schema)} TO PUBLIC`);
      }
    });
    await time("Relocate objects in place", async () => {
      for (const row of objects) {
        try {
          await db.query(setSchema(row, destination(row)));
        } catch (error) {
          throw new RehearsalError(
            `Move ${row.kind} ${objectName(row)}: ${sqlState(error)}.`,
          );
        }
      }
    });
    await time("Create empty Preprod definitions", async () => {
      await db.query("SET LOCAL search_path = preprod, shared, public");
      // Legacy function bodies are preserved in this skeleton. Ticket 19 supplies
      // the qualified bodies for the release after placement and before reopening.
      await db.query("SET LOCAL check_function_bodies = off");
      for (const [index, sql] of clone.entries()) {
        try {
          await db.query(sql);
        } catch (error) {
          throw new RehearsalError(
            `Preprod definition ${index + 1} of ${clone.length}: ${sqlState(error)}.`,
          );
        }
      }
      // The clone definitions that differ: each link table's CHECK is
      // its physical table's Network as a literal, so Preprod's copy gets
      // 'preprod', under the same name, while it is empty (as in
      // split-network-layout.sh).
      for (const table of linkTables) {
        const {
          rows: [copy],
        } = await db.query<{ occupied: boolean }>(
          `SELECT EXISTS (SELECT FROM preprod.${table}) AS occupied`,
        );
        if (copy.occupied)
          throw new RehearsalError(
            `Preprod's ${table} is not empty: its CHECK literal is set only on the empty copy.`,
          );
        await db.query(`ALTER TABLE preprod.${table}
        DROP CONSTRAINT ${table}_network_check,
        ADD CONSTRAINT ${table}_network_check CHECK (network = 'preprod')`);
      }
    });

    for (const row of crossingKeys(catalog)) {
      const ref = row.details.reference;
      log(
        `${destination(row)}.${row.table}.${row.name} → ${ref && (networkTables.has(ref.table) ? "mainnet" : "shared")}.${ref?.table} (undecided, native in rehearsal, DELETE ${ref?.onDelete}, UPDATE ${ref?.onUpdate})`,
      );
    }
    await time(
      "Ticket 54 crossing-key decision (pending)",
      applyCrossingKeyDecision,
    );
    let final!: ProtectedLayout;
    await time("Assert placement and gates before commit", async () => {
      final = await protect(db, "split", undefined, time);
      const split = final.catalog;
      const comparable = split.filter(
        (row) => row.kind !== "schema comment" || row.schema !== "mainnet",
      );
      const catalogFailures = compareInventory(
        publicCatalog(source.catalog),
        publicCatalog(comparable),
        false,
      ).filter(({ pass }) => !pass);
      if (catalogFailures.length) {
        throw new RehearsalError(
          catalogFailures
            .map(({ name, detail }) => `${name}: ${detail}`)
            .join(" "),
        );
      }
      const finalByKey = new Map(
        final.relations.map((rel) => [`${rel.schema}.${rel.name}`, rel]),
      );
      for (const original of source.relations) {
        const target = `${tableDestination(original.name)}.${original.name}`;
        const moved = finalByKey.get(target);
        if (!moved || moved.oid !== original.oid) {
          throw new RehearsalError(
            `Relocated relation ${target} does not have its source OID.`,
          );
        }
      }
      const clones = split.filter(
        (row) => row.schema === "preprod" && row.kind === "table",
      );
      const links = Object.fromEntries(
        linkTables.map((table) => [
          table,
          bindLinkRelations(final.relations, table),
        ]),
      ) as Record<(typeof linkTables)[number], BoundLink>;
      const gates = [
        await taskPaymentClaimsGate(db, layouts.split),
        await taskEventTagsGate(db, layouts.split),
        await sokoBotScheduleTagsGate(db, layouts.split),
        await historyJobTagsGate(db, layouts.split),
        await sokoBotCatchUpGate(db, layouts.split),
        await validatedKeysGate(db),
        await nonemptyPreprodGate(db, clones),
        await linkNetworkCheckGate(
          db,
          "task_event_charge",
          links.task_event_charge,
          final.namespaces,
        ),
        await linkNetworkCheckGate(
          db,
          "soko_bot_delegation_job",
          links.soko_bot_delegation_job,
          final.namespaces,
        ),
        await orphanGate(
          db,
          split.filter(
            (row) =>
              row.details.reference &&
              row.schema !== row.details.reference.schema,
          ),
        ),
      ];
      const failures = gates.filter(({ pass }) => !pass);
      if (failures.length) {
        throw new RehearsalError(
          failures.map(({ name, detail }) => `${name}: ${detail}`).join(" "),
        );
      }
    });
    await time("Record rehearsal move marker", async () => {
      // This value contains only an opaque hash and a generated UUID.
      await db.query(
        `COMMENT ON SCHEMA mainnet IS 'network-rehearsal-v1:${runId}:${markerChecksum(final.catalog)}'`,
      );
    });
    return { namespaces: final.namespaces, relations: final.relations };
  });
}
