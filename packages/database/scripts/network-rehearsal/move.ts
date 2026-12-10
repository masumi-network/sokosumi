import { readdir, readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import type { Client } from "pg";
import {
  type CatalogObject,
  destination,
  digest,
  mainnetCatalogPath,
  networkEnums,
  networkFunctions,
  networkTables,
  objectKey,
  objectName,
  publicCatalog,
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
  sokoBotDelegationTagsGate,
  sokoBotScheduleTagsGate,
  summarizeTable,
  taskEventTagsGate,
  taskHistoryAmountsGate,
  taskPaymentClaimsGate,
  validatedKeysGate,
} from "./checks.js";
import { assertSplitCrossingKeys } from "./crossing-keys.js";
import { renameCounts, renameCursorKeys, restoreCursorKeys } from "./keys.js";

import { checkOutcome } from "./outcome.js";
import {
  type OutsideSurfaceWitness,
  readOutsideSurface,
} from "./outside-surface.js";
import {
  lockSchemas,
  lockSplitRelations,
  placementSchemas,
} from "./placement.js";

import {
  createCanonicalSchemas,
  createRecord,
  type MoveDelta,
  placementRecord,
  type RecordState,
  readPlacement,
} from "./record.js";

export function isPlacementRecord(row: CatalogObject) {
  return (
    row.schema === placementRecord.schema &&
    (row.table === placementRecord.name ||
      (row.kind === "table" && row.name === placementRecord.name))
  );
}

function placementDetail(state: RecordState) {
  return state.state === "invalid" ? state.check : state.state;
}

export async function checkPendingMove(
  db: Client,
  endpointDigest: string,
  runId: string,
) {
  const state = await readPlacement(db, { endpointDigest });
  if (state.state !== "pending")
    throw new RehearsalError(
      `Check placement record: ${placementDetail(state)}.`,
    );
  if (state.record.origin !== "move")
    throw new RehearsalError("Check placement record: origin differs.");
  if (state.record.runId !== runId)
    throw new RehearsalError("Check placement record: runId differs.");
  return state.record;
}

export type Timing = { name: string; start: number; milliseconds: number };
export type Time = <T>(name: string, run: () => Promise<T>) => Promise<T>;

export function recordTiming(timings: Timing[]): Time {
  return async (name, run) => {
    const start = performance.now();
    try {
      return await run();
    } finally {
      timings.push({ name, start, milliseconds: performance.now() - start });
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
  const scoped = catalog.filter(
    (row) => row.kind === "default privileges" && row.details.schemaScoped,
  );
  if (scoped.length) {
    const { rowCount } = await db.query(
      `SELECT pg_catalog.pg_get_userbyid(a.defaclrole) AS role
       FROM pg_catalog.pg_default_acl a
       JOIN pg_catalog.pg_namespace n ON n.oid = a.defaclnamespace
       WHERE n.nspname = ANY($1) AND pg_catalog.pg_has_role(a.defaclrole, 'MEMBER')`,
      [scoped.map(({ schema }) => schema)],
    );
    if (rowCount)
      throw new RehearsalError(
        "Schema-scoped default privileges of the moving role or a role it is a member of require an explicit split policy before moving.",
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

// Ticket 54: assert the crossing-key manifest and retired columns in the move, and Preprod tags before reversal.
function applyCrossingKeyDecision(split: CatalogObject[]) {
  assertSplitCrossingKeys(split);
}

async function reverseCrossingKeyDecision(db: Client) {
  const gates = [
    await taskEventTagsGate(db, layouts.split),
    await sokoBotDelegationTagsGate(db, layouts.split),
    await sokoBotScheduleTagsGate(db, layouts.split),
  ];
  const failures = gates.filter(({ pass }) => !pass);
  if (failures.length) {
    throw new RehearsalError(
      failures.map(({ name, detail }) => `${name}: ${detail}`).join(" "),
    );
  }
}

async function refuseEnabledEventTrigger(db: Client) {
  const { rows } = await db.query<{ evtname: string }>(
    "SELECT evtname FROM pg_catalog.pg_event_trigger WHERE evtenabled <> 'D' ORDER BY evtname LIMIT 1",
  );
  if (rows.length)
    throw new RehearsalError(
      `Check event triggers: Enabled event trigger ${quote(rows[0].evtname)}.`,
    );
}

export class CommitRolledBack extends RehearsalError {}

async function transaction(
  db: Client,
  mode: "move" | "dry-run" | "rollback",
  time: Time,
  run: () => Promise<void>,
) {
  try {
    await time("Begin", async () => {
      await db.query("BEGIN");
      await db.query("SET LOCAL lock_timeout = '5s'");
      await db.query("SET LOCAL statement_timeout = '5min'");
      await db.query("SET LOCAL standard_conforming_strings = on");
      await db.query("SET LOCAL row_security = off");
      await step("Rehearsal advisory lock (40, 45)", () =>
        db.query("SELECT pg_catalog.pg_advisory_xact_lock(40, 45)"),
      );
      if (mode === "rollback") await refuseEnabledEventTrigger(db);
      else
        await step("Check event triggers", async () => {
          // Other sessions cannot change the event-trigger catalog until this transaction ends; this transaction itself still can.
          await db.query(
            "LOCK TABLE pg_catalog.pg_event_trigger IN SHARE ROW EXCLUSIVE MODE",
          );
          await refuseEnabledEventTrigger(db);
        });
    });
    await run();
    if (mode === "dry-run") await time("Rollback", () => db.query("ROLLBACK"));
    else
      await time("Commit", async () => {
        if ((await db.query("COMMIT")).command !== "COMMIT") {
          const RollbackError =
            mode === "move" ? CommitRolledBack : RehearsalError;
          throw new RollbackError("Commit: transaction rolled back.");
        }
      });
  } catch (first) {
    const deadline = setTimeout(() => db.connection.stream.destroy(), 5_000);
    try {
      await time("Rollback", () => db.query("ROLLBACK"));
    } catch {
      db.connection.stream.destroy();
    } finally {
      clearTimeout(deadline);
    }
    throw first;
  }
}

async function step<T>(label: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof RehearsalError) throw error;
    throw new RehearsalError(`${label}: ${sqlState(error)}.`);
  }
}

// The marker covers the objects the mover moved or created in the three split
// schemas. After COMMIT the runner compares public's catalog and the schema set.
// The window runbook captures database ACLs and role memberships before and
// after the move. The mover neither writes nor relies on either. Its locks and
// catalog reads do not hold them, so both comparisons exclude them.
function markerChecksum(catalog: CatalogObject[]) {
  return digest(
    JSON.stringify(
      publicCatalog(
        catalog.filter(
          (row) =>
            row.schema !== "public" &&
            (row.kind !== "schema comment" || row.schema !== "mainnet"),
        ),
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

const legacyIndexes = [
  { table: "history", name: "history_kind_entityId_key" },
  {
    table: "notification",
    name: "notification_userId_kind_referenceId_eventId_messageKey_key",
  },
];

function captureDelta(
  split: CatalogObject[],
): Pick<MoveDelta, "functions" | "indexes"> {
  const functions = split
    .filter((row) => row.kind === "function" && row.schema !== "public")
    .map((row) => ({
      schema: row.schema,
      signature: row.name,
      previous: row.schema === "preprod" ? null : row.definition,
    }));
  const indexes = legacyIndexes.map(({ table, name }) => {
    const row = split.find(
      (r) =>
        r.kind === "index" &&
        r.schema === "shared" &&
        r.table === table &&
        r.name === name,
    );
    if (!row?.definition)
      throw new RehearsalError(`Missing index shared.${name}.`);
    return { schema: row.schema, table, name, definition: row.definition };
  });
  return { functions, indexes };
}

const functionVersions = `SELECT p.oid, p.ctid,
    pg_catalog.format('%I.%I(%s)', n.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes)) AS signature
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('shared', 'mainnet', 'preprod')`;

async function applyBodies(
  db: Client,
  time: Time,
  split: CatalogObject[],
): Promise<Omit<MoveDelta, "keys">> {
  const captured = captureDelta(split);
  const versions = await time("Drop legacy unique indexes", async () => {
    const { rows } = await db.query<{
      oid: number;
      ctid: string;
      signature: string;
    }>(functionVersions);
    for (const { schema, name } of captured.indexes)
      await step(`Drop index ${qualified(schema, name)}`, () =>
        db.query(`DROP INDEX ${qualified(schema, name)}`),
      );
    return rows;
  });
  await time("Apply trigger bodies", async () => {
    const assets = new URL("../../prisma/network-layout/", import.meta.url);
    const read = (file: string) => readFile(new URL(file, assets), "utf8");
    await step("shared-trigger-bodies.sql", async () =>
      db.query(await read("shared-trigger-bodies.sql")),
    );
    const directory = "network-trigger-bodies/";
    const files = (await readdir(new URL(directory, assets)))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const template = (
      await Promise.all(files.map((name) => read(directory + name)))
    ).join("\n");
    for (const schema of ["mainnet", "preprod"])
      await step(`${schema} ${files.join(", ")}`, () =>
        db.query(template.replaceAll("@network@", schema)),
      );
  });
  const quoting = await time("Check trigger body coverage", async () => {
    const {
      rows: [result],
    } = await db.query<{
      signature: string | null;
      quoting: MoveDelta["quoting"];
    }>(
      `WITH live AS (${functionVersions}), before AS (
         SELECT * FROM ROWS FROM (pg_catalog.unnest($1::oid[]), pg_catalog.unnest($2::tid[]),
           pg_catalog.unnest($3::text[])) v(oid,ctid_before,signature))
       SELECT current_setting('quote_all_identifiers') AS quoting,
         (SELECT coalesce(live.signature, before.signature) FROM live FULL JOIN before USING (oid)
          WHERE live.oid IS NULL OR before.oid IS NULL OR live.ctid = before.ctid_before
          ORDER BY 1 LIMIT 1) AS signature`,
      [
        versions.map((r) => r.oid),
        versions.map((r) => r.ctid),
        versions.map((r) => r.signature),
      ],
    );
    if (result.signature)
      throw new RehearsalError(
        `Trigger body coverage differs for ${result.signature}.`,
      );
    return result.quoting;
  });
  return { ...captured, path: mainnetCatalogPath, quoting };
}

function checkDelta(delta: MoveDelta, rows: CatalogObject[], restored = false) {
  const key = (schema: string, name: string) => qualified(schema, name);
  const functions = new Map(
    rows
      .filter((r) => r.kind === "function" && r.schema !== "public")
      .map((r) => [key(r.schema, r.name), r]),
  );
  for (const { schema, signature, previous } of delta.functions) {
    if (restored && previous === null) continue;
    const id = key(schema, signature);
    const row = functions.get(id);
    if (!row || (restored && row.definition !== previous))
      throw new RehearsalError(`Function differs: ${id}.`);
    functions.delete(id);
  }
  for (const id of functions.keys())
    throw new RehearsalError(`Unrecorded function: ${id}.`);
  const names = new Map(
    legacyIndexes.map((index) => [index.name, index.table]),
  );
  for (const { schema, table, name, definition } of delta.indexes) {
    const index = rows.find(
      (row) =>
        row.kind === "index" && row.schema === schema && row.name === name,
    );
    if (
      names.get(name) !== table ||
      (restored
        ? index?.table !== table ||
          index.definition !== definition ||
          !(
            "valid" in index.details &&
            index.details.valid === true &&
            "ready" in index.details &&
            index.details.ready === true
          )
        : index !== undefined)
    )
      throw new RehearsalError(`Index differs: ${key(schema, name)}.`);
    names.delete(name);
  }
  for (const name of names.keys())
    throw new RehearsalError(`Unrecorded index: ${name}.`);
}

async function restoreBodies(db: Client, delta: MoveDelta, time: Time) {
  const settings = `SELECT set_config('search_path', $1, true), set_config('quote_all_identifiers', $2, true),
                          set_config('check_function_bodies', $3, true)`;
  const {
    rows: [prior],
  } = await db.query<{ path: string; quoting: string; checking: string }>(
    `SELECT current_setting('search_path') AS path, current_setting('quote_all_identifiers') AS quoting,
            current_setting('check_function_bodies') AS checking`,
  );
  await db.query(settings, [
    delta.path.map(quote).join(", "),
    delta.quoting,
    "off",
  ]);
  const prefix = "CREATE OR REPLACE FUNCTION ";
  for (const { schema, signature, previous } of delta.functions) {
    if (previous !== null)
      await step(`Restore function ${qualified(schema, signature)}`, () =>
        db.query(prefix + quote(schema) + "." + previous.slice(prefix.length)),
      );
  }
  for (const { schema, name, definition } of delta.indexes)
    await time(`Restore index ${qualified(schema, name)}`, () =>
      db.query(definition),
    );
  await time("Check restored definitions", async () =>
    checkDelta(
      delta,
      await readCatalog(db, ["shared", "mainnet"], delta.path),
      true,
    ),
  );
  await db.query(settings, [prior.path, prior.quoting, prior.checking]);
}

export async function move(
  db: Client,
  measure: Time,
  mode: "move" | "dry-run" | "rollback",
  log: (message: string) => void,
  runId: string,
  endpointDigest: string,
  gate?: (
    rows: Record<string, Summary>,
    xid: string,
    started?: string,
    functionChecksums?: Map<string, string | null>,
  ) => Promise<void>,
  expectedOutside?: OutsideSurfaceWitness,
) {
  const time: Time = (name, run) => step(name, () => measure(name, run));
  await transaction(db, mode, time, async () => {
    if (mode === "rollback") {
      if (!gate) throw new RehearsalError("Gate: row comparison is required.");
      await time("Lock placement schemas", () => lockSchemas(db));
      await time("Lock split layout", () =>
        lockSplitRelations(
          db,
          ["shared", "mainnet", "preprod"],
          placementRecord,
        ),
      );
    }
    const schemas =
      mode === "rollback"
        ? await time("Check schemas", () => userSchemas(db))
        : await userSchemas(db);
    const placement = schemas.filter((name) =>
      placementSchemas.some((schema) => schema === name),
    );
    const expected =
      mode === "rollback" ? placementSchemas.toSorted() : ["public"];
    if (JSON.stringify(placement) !== JSON.stringify(expected)) {
      throw new RehearsalError(
        `Expected schemas ${expected.join(", ")}. Found ${schemas.join(", ")}.`,
      );
    }

    if (mode === "rollback") {
      const { delta } = await time("Check placement record", () =>
        checkPendingMove(db, endpointDigest, runId),
      );
      const split = await time("Check move marker", async () => {
        const catalog = await readSplitCatalog(db);
        if (!matchesMoveMarker(catalog, runId)) {
          throw new RehearsalError(
            "Move marker or catalog digest differs from this run. No schemas were reversed.",
          );
        }
        return catalog;
      });
      await time("Check placement delta", async () => checkDelta(delta, split));
      const originals = split.filter((row) => row.schema !== "preprod");
      verifyInventory(
        originals.filter((row) => !isPlacementRecord(row)),
        true,
      );
      await time("Restore Network cursor keys", () =>
        restoreCursorKeys(db, delta.keys),
      );
      await time("Remove placement record", () =>
        db.query(
          `DROP TABLE ${qualified(placementRecord.schema, placementRecord.name)} RESTRICT`,
        ),
      );
      await time("Restore function bodies and indexes", () =>
        restoreBodies(db, delta, time),
      );
      const dropSchema = (schema: string) =>
        step(`Drop schema ${schema}`, () =>
          db.query(`DROP SCHEMA ${schema} RESTRICT`),
        );
      await time("Assert Ticket 54 reversal gates", () =>
        reverseCrossingKeyDecision(db),
      );
      await time("Remove empty Preprod", async () => {
        const preprod = split.filter((row) => row.schema === "preprod");
        const tables = preprod.filter(({ kind }) => kind === "table");
        const names = tables.map((row) => qualified(row.schema, row.name));
        if (names.length) {
          await db.query(
            `LOCK TABLE ${names.join(", ")} IN ACCESS EXCLUSIVE MODE`,
          );
          for (const name of names) {
            const {
              rows: [row],
            } = await step(`Check that ${name} is empty`, () =>
              db.query<{ occupied: boolean }>(
                `SELECT EXISTS (SELECT FROM ${name}) AS occupied`,
              ),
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
        await dropSchema("preprod");
      });
      await time("Restore public objects", async () => {
        for (const row of originals.filter(
          (row) =>
            row.schema !== "public" &&
            ddlKinds.has(row.kind) &&
            !row.details.ownedBy,
        )) {
          await step(`Restore ${row.kind} ${objectIdentifier(row)}`, () =>
            db.query(setSchema(row, "public")),
          );
        }
        await dropSchema("mainnet");
        await dropSchema("shared");
      });
      await time("Finish deferred work", async () => {
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        // Holdable cursors must be closed before the row gate read.
        const { rows } = await db.query<{ name: string }>(
          "SELECT name FROM pg_catalog.pg_cursors WHERE is_holdable ORDER BY name LIMIT 1",
        );
        if (rows.length)
          throw new RehearsalError(
            `Open holdable cursor ${quote(rows[0].name)}.`,
          );
      });
      await time("Check event triggers", () => refuseEnabledEventTrigger(db));
      const rows: Record<string, Summary> = {};
      await time("Read recorded rows", async () => {
        for (const row of originals) {
          if (row.schema !== "public" && row.kind === "table")
            rows[row.name] = await step(
              `Read table ${qualified("public", row.name)}`,
              () =>
                summarizeTable(db, { schema: "public", name: row.name }, true),
            );
        }
      });
      await time("Gate", async () => {
        if (!gate)
          throw new RehearsalError("Gate: row comparison is required.");
        const {
          rows: [transaction],
        } = await db.query<{ xid: string }>(
          "SELECT pg_catalog.pg_current_xact_id()::text AS xid",
        );
        await gate(rows, transaction.xid);
      });
      return;
    }

    const previous = await time("Read placement state", async () => {
      await lockSchemas(db, undefined, ["public"]);
      const state = await readPlacement(db, { endpointDigest });
      if (state.state !== "old-public")
        throw new RehearsalError(
          `Read placement state: ${placementDetail(state)}.`,
        );
      return state;
    });
    const catalog = await time(
      "Validate source and resolve placement",
      async () => {
        const rows = await readCatalog(db, placement);
        verifyInventory(rows);
        await verifyCloneAccess(db, rows);
        return rows;
      },
    );
    const historyBefore = await time(
      "Compare TASK History amounts on today's layout",
      () => taskHistoryAmountsGate(db, layouts.public),
    );
    if (!historyBefore.pass)
      throw new RehearsalError(
        `${historyBefore.name}: ${historyBefore.detail}`,
      );
    const outside = await time("Capture outside surface", async () => {
      const captured = await readOutsideSurface(db, { layout: "pre-move" });
      if (
        expectedOutside &&
        (captured.witness.format !== expectedOutside.format ||
          captured.witness.root !== expectedOutside.root)
      ) {
        throw new RehearsalError("Outside surface changed since preflight.");
      }
      return captured;
    });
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
    await time("Create schemas", () => createCanonicalSchemas(db));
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
      // the qualified bodies, which this move applies after its gates in the same transaction.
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

    const placementStage = "Assert placement and gates before commit";
    const written = await time(placementStage, async () => {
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
        await sokoBotDelegationTagsGate(db, layouts.split),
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
      const historyAfter = await time(
        "Compare TASK History amounts on Mainnet's schema",
        () => taskHistoryAmountsGate(db, layouts.split),
      );
      if (!historyAfter.pass)
        throw new RehearsalError(
          `${historyAfter.name}: ${historyAfter.detail}`,
        );
      const bodies = await applyBodies(db, time, split);
      const keys = await time("Rename Network cursor keys", () =>
        renameCursorKeys(db),
      );
      const delta = { ...bodies, keys };
      if (mode === "dry-run") log(renameCounts(keys.length));
      const final = await time("Read final split catalog", () =>
        readSplitCatalog(db),
      );
      await time("Assert Ticket 54 crossing keys", async () =>
        applyCrossingKeyDecision(final),
      );
      const marker = `network-rehearsal-v1:${runId}:${markerChecksum(final)}`;
      // This value contains only an opaque hash and a generated UUID.
      await db.query(`COMMENT ON SCHEMA mainnet IS '${marker}'`);
      const record = await createRecord(
        db,
        { endpointDigest },
        previous,
        runId,
        delta,
        outside.witness,
      );
      if (mode === "move" && gate) {
        const {
          rows: [transaction],
        } = await db.query<{ xid: string; started: string | null }>(
          `SELECT pg_catalog.pg_current_xact_id()::text AS xid,
             (SELECT backend_start::text FROM pg_catalog.pg_stat_activity
              WHERE pid = pg_catalog.pg_backend_pid()) AS started`,
        );
        if (!transaction.started)
          throw new RehearsalError(
            `Missing backend start time for transaction ${transaction.xid}.`,
          );
        const functionChecksums = new Map(
          publicCatalog(final.filter((row) => row.kind === "function")).map(
            (row) => [qualified(row.schema, row.name), row.definitionChecksum],
          ),
        );
        await gate({}, transaction.xid, transaction.started, functionChecksums);
      }
      return { delta, record, marker };
    });
    await time("Check outcome before commit", async () => {
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await checkOutcome(
        db,
        written,
        legacyIndexes.map((index) => index.name),
      );
    });
  });
}
