import { performance } from "node:perf_hooks";
import type { Client } from "pg";
import {
  type CatalogObject,
  destination,
  digest,
  networkEnums,
  networkFunctions,
  networkTables,
  objectKey,
  objectName,
  qualified,
  quote,
  RehearsalError,
  readCatalog,
  readSplitCatalog,
  sharedObjects,
  sqlState,
  userSchemas,
} from "./catalog.js";
import {
  historyJobTagsGate,
  layouts,
  linkNetworkCheckGate,
  linkTables,
  nonemptyPreprodGate,
  orphanGate,
  type Summary,
  sokoBotCatchUpGate,
  sokoBotScheduleTagsGate,
  summarizeTable,
  taskEventTagsGate,
  taskPaymentClaimsGate,
  validatedKeysGate,
} from "./checks.js";
import { lockSchemas, lockSplitRelations } from "./placement.js";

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
      (schema === "mainnet" && row.kind !== "table") ||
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

export const crossingKeys = (catalog: CatalogObject[]) =>
  catalog.filter(
    (row) =>
      row.details.reference?.schema === "public" &&
      destination(row) !==
        (networkTables.has(row.details.reference.table) ? "mainnet" : "shared"),
  );

// Ticket 54 will fill these steps after the owner has decided the policy.
async function applyCrossingKeyDecision(): Promise<void> {}
async function reverseCrossingKeyDecision(): Promise<void> {}

async function transaction<T>(
  db: Client,
  dryRun: boolean,
  run: () => Promise<T>,
) {
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '5min'");
    await db.query("SET LOCAL standard_conforming_strings = on");
    await db.query("SET LOCAL row_security = off");
    const result = await run();
    await db.query(dryRun ? "ROLLBACK" : "COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

// One step on one object, which its label names. The server's detail text is
// never passed on: it can carry row values.
async function named<T>(label: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    throw new RehearsalError(`${label}: ${sqlState(error)}.`);
  }
}

const splitSchemas = ["shared", "mainnet", "preprod"];

// What the reversal acts on, and so all the marker records: which object
// (catalog and OID) sits in which schema under which name. A definition, a
// label, an ACL or a comment is not identity: it goes back as it is now.
const IDENTITY = `
SELECT d.classid::pg_catalog.regclass::text AS catalog, d.objid::text AS oid, n.nspname::text AS schema,
  coalesce(i.name, (SELECT pg_catalog.quote_ident(p.proname) FROM pg_catalog.pg_proc p
    WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND p.oid = d.objid), i.identity) AS name,
  i.type, i.identity, coalesce(pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid),
    d.classid::pg_catalog.regclass::text || ' ' || d.objid) AS described,
  c.relname::text AS relation,
  coalesce(c.relkind = 'S', false) AND EXISTS (SELECT FROM pg_catalog.pg_depend o
    WHERE o.classid = d.classid AND o.objid = d.objid
    AND o.objsubid = 0 AND o.deptype IN ('a', 'i')) AS follows
FROM pg_catalog.pg_namespace n
JOIN pg_catalog.pg_depend d ON d.refclassid = 'pg_catalog.pg_namespace'::pg_catalog.regclass
  AND d.refobjid = n.oid
CROSS JOIN LATERAL pg_catalog.pg_identify_object(d.classid, d.objid, d.objsubid) i
LEFT JOIN pg_catalog.pg_class c ON d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
  AND c.oid = d.objid
WHERE n.nspname = ANY($1::text[])
UNION ALL
SELECT 'pg_namespace', n.oid::text, n.nspname::text, n.nspname::text, 'schema',
  pg_catalog.quote_ident(n.nspname), 'schema ' || n.nspname, NULL, false
FROM pg_catalog.pg_namespace n WHERE n.nspname = ANY($1::text[])`;

interface Identified {
  catalog: string;
  oid: string;
  schema: string;
  name: string;
  type: string | null;
  identity: string | null;
  described: string | null;
  /** A relation's name as pg_class holds it, unquoted. */
  relation: string | null;
  /** An owned sequence: it moves with its table. Nothing else follows. */
  follows: boolean;
}
type Role = "created" | "moved";
type Entry = [
  role: Role,
  catalog: string,
  oid: string,
  schema: string,
  name: string,
];

const identify = async (db: Client) =>
  (await db.query<Identified>(IDENTITY, [splitSchemas])).rows;

async function writeMarker(db: Client, runId: string) {
  const entries = (await identify(db)).map(
    ({ catalog, oid, schema, name }): Entry => [
      schema === "preprod" || catalog === "pg_namespace" ? "created" : "moved",
      catalog,
      oid,
      schema,
      name,
    ],
  );
  const record = JSON.stringify(
    entries.map((entry) => JSON.stringify(entry)).sort(),
  );
  // An opaque hash, a generated UUID and catalog names: no row data.
  await db.query(
    `COMMENT ON SCHEMA mainnet IS '${`network-rehearsal-v2:${runId}:${digest(record)}:${record}`.replaceAll("'", "''")}'`,
  );
}

/**
 * Reads this run's marker and proves that every object it records is still
 * that object, in its schema under its name, and that the three schemas hold
 * nothing else. Refuses otherwise, naming each object. Under the reversal's
 * locks it is its proof; elsewhere it is true at its own statement only.
 */
export async function recordedIdentity(db: Client, runId: string) {
  const {
    rows: [marker],
  } = await db.query<{ description: string }>(
    `SELECT d.description FROM pg_catalog.pg_description d
     JOIN pg_catalog.pg_namespace n ON n.oid = d.objoid AND n.nspname = 'mainnet'
     WHERE d.classoid = 'pg_catalog.pg_namespace'::pg_catalog.regclass AND d.objsubid = 0`,
  );
  const [, run, checksum, record] =
    /^network-rehearsal-v2:([^:]*):([^:]*):(.*)$/s.exec(
      marker?.description ?? "",
    ) ?? [];
  if (run !== runId || !record || checksum !== digest(record))
    throw new RehearsalError(
      "Move marker differs from this run. No schemas were reversed.",
    );
  const recorded = new Map(
    (JSON.parse(record) as string[])
      .map((entry) => JSON.parse(entry) as Entry)
      .map((entry) => [`${entry[1]} ${entry[2]}`, entry]),
  );
  const refusals: string[] = [];
  const objects = (await identify(db)).flatMap((row) => {
    const entry = recorded.get(`${row.catalog} ${row.oid}`);
    recorded.delete(`${row.catalog} ${row.oid}`);
    if (!entry) refusals.push(`${row.described} is not in the move record`);
    else if (entry[3] !== row.schema || entry[4] !== row.name || !row.identity)
      refusals.push(`recorded ${entry[3]}.${entry[4]} is now ${row.described}`);
    return entry ? [{ ...row, role: entry[0] }] : [];
  });
  for (const [, , , schema, name] of recorded.values())
    refusals.push(`recorded ${schema}.${name} is missing`);
  if (refusals.length)
    throw new RehearsalError(
      `Recorded identity differs: ${refusals.sort().join("; ")}. No schemas were reversed.`,
    );
  return objects;
}

/** A reversal returns the rows it read under its locks, per recorded table. */
export async function move(
  db: Client,
  time: Time,
  mode: "move" | "dry-run" | "rollback",
  log: (message: string) => void,
  runId: string,
) {
  return transaction(db, mode === "dry-run", async () => {
    await named("Rehearsal advisory lock (40, 45)", () =>
      db.query("SELECT pg_catalog.pg_advisory_xact_lock(40, 45)"),
    );
    if (mode === "rollback") {
      // No precondition on anything else: drift elsewhere does not block
      // the way back.
      await db.query("SET LOCAL search_path = pg_catalog");
      await time("Lock split layout", async () => {
        await lockSchemas(db);
        await lockSplitRelations(db, splitSchemas);
      });
      const recorded = await time("Check recorded identity", () =>
        recordedIdentity(db, runId),
      );
      const statement = (label: string, sql: string) =>
        named(label, () => db.query(sql));
      // The row verdict is read here, under the locks: a recorded table that
      // cannot be read rolls everything back. After COMMIT nothing can fail
      // the way back. ONLY: the rows of the locked heap, not of a child that
      // another session attached.
      const rows: Record<string, Summary> = {};
      await time("Read recorded rows", async () => {
        for (const { role, type, schema, relation, described } of recorded) {
          if (role === "moved" && type === "table" && relation)
            rows[relation] = await named(`Read ${described}`, () =>
              summarizeTable(db, { schema, name: relation }, true),
            );
        }
      });
      // No lock stops another session from creating an object in the three
      // schemas after the identity check. A schema drop that fails goes back
      // to here, and that check names what it finds.
      await db.query("SAVEPOINT recorded");
      const dropSchema = async (schema: string) => {
        try {
          await db.query(`DROP SCHEMA ${schema} RESTRICT`);
        } catch (error) {
          await db.query("ROLLBACK TO SAVEPOINT recorded");
          await recordedIdentity(db, runId);
          throw new RehearsalError(
            `Drop schema ${schema}: ${sqlState(error)}.`,
          );
        }
      };
      await time("Ticket 54 reversal (pending)", reverseCrossingKeyDecision);
      await time("Remove empty Preprod", async () => {
        const preprod = recorded.filter(
          (row) => row.role === "created" && row.catalog !== "pg_namespace",
        );
        const tables = preprod.filter(({ type }) => type === "table");
        for (const { identity, described } of tables) {
          const {
            rows: [row],
          } = await statement(
            `Check that ${described} is empty`,
            `SELECT EXISTS (SELECT FROM ONLY ${identity}) AS occupied`,
          );
          if (row.occupied)
            throw new RehearsalError(`Rollback requires empty ${identity}.`);
        }
        // The keys between Preprod tables go first, so that each table is
        // dropped by a statement of its own.
        const { rows: keys } = await db.query<{ key: string; child: string }>(
          `SELECT pg_catalog.quote_ident(k.conname) AS key, k.conrelid::pg_catalog.regclass::text AS child
           FROM pg_catalog.pg_constraint k
           WHERE k.contype = 'f' AND k.conrelid = ANY($1::oid[]) AND k.confrelid = ANY($1::oid[])`,
          [tables.map(({ oid }) => oid)],
        );
        for (const { key, child } of keys)
          await statement(
            `Drop key ${key} of table ${child}`,
            `ALTER TABLE ${child} DROP CONSTRAINT ${key}`,
          );
        for (const type of ["table", "function", "type"]) {
          for (const row of preprod.filter((row) => row.type === type))
            await statement(
              `Drop ${row.described}`,
              `DROP ${type.toUpperCase()} ${row.identity} RESTRICT`,
            );
        }
        await dropSchema("preprod");
      });
      await time("Restore public objects", async () => {
        for (const row of recorded) {
          // By the name the identity check read: a name changed since fails
          // here and rolls everything back.
          if (row.role === "moved" && !row.follows)
            await statement(
              `Move ${row.described} back`,
              `ALTER ${row.type?.toUpperCase()} ${row.identity} SET SCHEMA public`,
            );
        }
      });
      await time("Drop mainnet and shared", async () => {
        await dropSchema("mainnet");
        await dropSchema("shared");
      });
      return rows;
    }
    const schemas = await userSchemas(db);
    if (JSON.stringify(schemas) !== JSON.stringify(["public"])) {
      throw new RehearsalError(
        `Expected schemas public. Found ${schemas.join(", ")}.`,
      );
    }

    const catalog = await time(
      "Validate source and resolve placement",
      async () => {
        const rows = await readCatalog(db, schemas);
        verifyInventory(rows);
        await verifyCloneAccess(db, rows);
        return rows;
      },
    );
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
    await time("Assert placement and gates before commit", async () => {
      const split = await readSplitCatalog(db);
      verifyInventory(
        split.filter((row) => row.schema !== "preprod"),
        true,
      );
      const clones = split.filter(
        (row) => row.schema === "preprod" && row.kind === "table",
      );
      if (
        clones.length !== networkTables.size ||
        clones.some(({ name }) => !networkTables.has(name))
      ) {
        throw new RehearsalError(
          "Preprod table placement differs from network-tables.json.",
        );
      }
      if (
        split.some(
          (row) =>
            row.kind === "schema" && !row.details.defaultSchemaPrivileges,
        )
      ) {
        throw new RehearsalError(
          "Split schemas differ from the source schema's owner or ACL.",
        );
      }
      const cloneCatalog = split.filter((row) => row.schema === "preprod");
      if (
        cloneCatalog.some(
          (row) =>
            row.kind !== "schema" &&
            (row.details.acl || row.details.rowTypeAcl),
        )
      ) {
        throw new RehearsalError(
          "Default privileges changed the Preprod clone's ACLs.",
        );
      }
      const gates = [
        await taskPaymentClaimsGate(db, layouts.split),
        await taskEventTagsGate(db, layouts.split),
        await sokoBotScheduleTagsGate(db, layouts.split),
        await historyJobTagsGate(db, layouts.split),
        await sokoBotCatchUpGate(db, layouts.split),
        await validatedKeysGate(db),
        await nonemptyPreprodGate(db, clones),
        await linkNetworkCheckGate(db, "task_event_charge", "taskEvent"),
        await linkNetworkCheckGate(
          db,
          "soko_bot_delegation_job",
          "soko_bot_delegation",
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
      await writeMarker(db, runId);
    });
    return undefined;
  });
}
