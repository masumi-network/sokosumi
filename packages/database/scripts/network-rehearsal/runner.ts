import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { Client, type ClientConfig } from "pg";
import {
  type CatalogObject,
  destination,
  digest,
  networkTables,
  objectKey,
  objectName,
  publicCatalog,
  qualified,
  quote,
  RehearsalError,
  readCatalog,
  readSplitCatalog,
  sqlState,
  tableDestination,
  userSchemas,
} from "./catalog.js";
import {
  applicationRoles,
  type Check,
  historyJobTagsGate,
  layouts,
  ledger,
  linkNetworkCheck,
  linkNetworkCheckGate,
  linkTables,
  type Membership,
  membershipCheck,
  nonemptyPreprodGate,
  orphanGate,
  roleMemberships,
  sequenceChecksum,
  sokoBotCatchUpGate,
  sokoBotDelegationTagsGate,
  sokoBotScheduleTagsGate,
  statusCounts,
  summarizeTable,
  type TriggerProbeEvidence,
  taskEventTagsGate,
  taskHistoryAmountsGate,
  taskPaymentClaimsGate,
  triggerFiringChecks,
  triggerProbeKey,
  validatedKeysGate,
  writeSmoke,
} from "./checks.js";
import {
  checkPublicCrossingKeys,
  crossingKeyManifest,
} from "./crossing-keys.js";
import { rehearsalDestination } from "./destination.js";
import {
  adjustedCursorSummary,
  networkCursorKeys,
  renameCounts,
} from "./keys.js";
import {
  CommitRolledBack,
  checkPendingMove,
  crossingKeys,
  isPlacementRecord,
  matchesMoveMarker,
  move,
  recordTiming,
  type Time,
  type Timing,
} from "./move.js";
import {
  type OutsideSectionSummary,
  type OutsideSurfaceWitness,
  readOutsideSurface,
} from "./outside-surface.js";
import { lockSchemas, placementSchemas } from "./placement.js";
import type { MoveDelta } from "./record.js";
import type { ProbeSet } from "./write-probes.js";

type Phase = "before" | "after" | "rollback";
type CatalogEntry = ReturnType<typeof publicCatalog>[number];
type Metrics = Awaited<ReturnType<typeof metrics>>;

export { renameCursorKeys } from "./keys.js";
export { crossingKeyManifest, networkCursorKeys, taskPaymentClaimsGate };

export type HistoryGate = (db: Client) => Promise<Check[]>;
export type Move = typeof move;
type CrossingKey = readonly [
  child: string,
  columns: readonly string[],
  parent: string,
];

function safeError(error: unknown): string {
  if (error instanceof RehearsalError) return error.message;
  return sqlState(error) + ".";
}

export function guardedUrl(input: string | undefined, hosts: string[]) {
  return rehearsalDestination(input, hosts).url.href;
}

export function connection(
  config: ClientConfig,
  readOnly = false,
  bounded = false,
) {
  const timeouts = bounded
    ? "idle_session_timeout=360000 -c transaction_timeout=900000"
    : "idle_session_timeout=0 -c transaction_timeout=0";
  const client = new Client({
    ...config,
    application_name: readOnly
      ? "network-rehearsal-lock-sampler"
      : "network-rehearsal",
    connectionTimeoutMillis: 5_000,
    query_timeout: 360_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    options: `-c timezone=UTC -c datestyle=ISO,YMD -c client_min_messages=error -c default_transaction_read_only=${readOnly ? "on" : "off"} -c statement_timeout=300000 -c lock_timeout=5000 -c idle_in_transaction_session_timeout=60000 -c ${timeouts} -c default_transaction_isolation=read\\ committed`,
  });
  client.on("error", () => {
    // In-flight queries surface the SQLSTATE. Idle errors must not print server messages.
  });
  return client;
}

export async function disconnect(db: Client) {
  const deadline = globalThis.setTimeout(
    () => db.connection.stream.destroy(),
    5_000,
  );
  try {
    await db.end().catch(() => {});
  } finally {
    clearTimeout(deadline);
  }
}

async function readOnly<T>(db: Client, run: () => Promise<T>) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await db.query("SET LOCAL row_security = off");
    return await run();
  } finally {
    await db.query("ROLLBACK");
  }
}

function catalog(db: Client, phase: Phase) {
  return phase === "after" ? readSplitCatalog(db) : readCatalog(db, ["public"]);
}

const isRecordedTable = (
  row: Pick<CatalogObject, "table" | "kind" | "schema" | "name" | "details">,
) => !row.table && row.kind === "table" && destination(row) !== "public";

async function metrics(
  db: Client,
  rows: CatalogObject[],
  phase: Phase,
  asOf: Date,
  log: (message: string) => void,
  errors?: Check[],
) {
  async function isolated<T>(
    name: string,
    run: () => Promise<T>,
    wayBack = false,
  ) {
    if (!errors) return run();
    await db.query("SAVEPOINT rehearsal_metric");
    try {
      const value = await run();
      await db.query("RELEASE SAVEPOINT rehearsal_metric");
      return value;
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT rehearsal_metric");
      await db.query("RELEASE SAVEPOINT rehearsal_metric");
      errors.push({
        ...(wayBack && { wayBack }),
        name,
        pass: false,
        detail: safeError(error),
      });
    }
  }
  const tables = rows.filter(({ kind }) =>
    ["table", "partitioned table", "materialized view"].includes(kind),
  );
  const totals: Record<string, Awaited<ReturnType<typeof summarizeTable>>> = {};
  for (const [index, row] of tables.entries()) {
    const key = qualified(row.schema, row.name);
    try {
      const summary = await isolated(
        `Rows and checksum ${key}`,
        () => summarizeTable(db, row),
        isRecordedTable(row),
      );
      if (summary) totals[key] = summary;
    } catch (error) {
      throw new RehearsalError(
        `Count and checksum for ${objectName(row)}. ${safeError(error)}`,
      );
    }
    if ((index + 1) % 25 === 0 || index + 1 === tables.length) {
      log(
        `${phase}: counted and checksummed ${index + 1}/${tables.length} tables.`,
      );
    }
  }
  const sequences: Record<string, string> = {};
  for (const row of rows.filter(({ kind }) => kind === "sequence")) {
    const key = qualified(row.schema, row.name);
    const value = await isolated(`Sequence state ${key}`, () =>
      sequenceChecksum(db, row),
    );
    if (value) sequences[key] = value;
  }
  const layout = layouts[phase === "after" ? "split" : "public"];
  return {
    tables: totals,
    sequences,
    balances:
      (await isolated("Capture balances", () => ledger(db, layout, asOf))) ??
      [],
    states:
      (await isolated("Capture states", () => statusCounts(db, layout))) ?? [],
  };
}

function equivalent(expected: unknown, actual: unknown) {
  return JSON.stringify(expected) === JSON.stringify(actual);
}

function compareInventory(
  before: CatalogEntry[],
  after: CatalogEntry[],
  reverse: boolean,
  delta?: MoveDelta,
  functionChecksums?: Map<string, string | null>,
): Check[] {
  const functions = new Map(
    delta?.functions.map((entry) => [
      qualified(entry.schema, entry.signature),
      entry,
    ]),
  );
  const indexes = new Map(
    delta?.indexes.map((entry) => [qualified(entry.schema, entry.name), entry]),
  );
  const found = new Map(after.map((row) => [objectKey(row), row]));
  const checks: Check[] = [];
  for (const row of before) {
    const schema = reverse ? row.schema : destination(row);
    const targetSchemas = reverse
      ? [schema]
      : row.kind === "schema"
        ? ["public", "shared", "mainnet", "preprod"]
        : schema === "mainnet"
          ? [schema, "preprod"]
          : [schema];
    for (const target of targetSchemas) {
      // Preprod's link CHECKs name Preprod: these are the clone
      // definitions that differ from Mainnet's.
      const ownLiteral =
        !reverse &&
        target === "preprod" &&
        row.kind === "constraint" &&
        linkTables.some(
          (table) =>
            row.table === table && row.name === `${table}_network_check`,
        );
      const ref = row.details.reference;
      const owner = row.details.ownedBy;
      const parentSchema = (name: string, original: string) =>
        !reverse && original === "public"
          ? target === "preprod" && networkTables.has(name)
            ? "preprod"
            : tableDestination(name)
          : original;
      const expected = {
        ...row,
        schema: target,
        details: {
          ...row.details,
          ...(owner && {
            ownedBy: {
              ...owner,
              schema: parentSchema(owner.table, owner.schema),
            },
          }),
          ...(ref && {
            reference: { ...ref, schema: parentSchema(ref.table, ref.schema) },
          }),
        },
        crossesSchemas: ref
          ? target !== parentSchema(ref.table, ref.schema)
          : undefined,
      };
      const key = objectKey(expected);
      const actual = found.get(key);
      found.delete(key);
      const identity = qualified(target, row.name);
      const index = row.kind === "index" && indexes.get(identity);
      if (index && index.table === row.table) {
        indexes.delete(identity);
        if (actual || digest(index.definition) !== row.definitionChecksum)
          checks.push({
            name: `index ${objectName(expected)}`,
            pass: false,
            detail: "Recorded index or expected absence differs.",
          });
        continue;
      }
      if (delta && row.kind === "function" && target !== "public") {
        const fn = functions.get(identity);
        functions.delete(identity);
        if (
          !fn ||
          (fn.previous !== null &&
            digest(fn.previous) !== row.definitionChecksum)
        )
          checks.push({
            name: `function ${objectName(expected)}`,
            pass: false,
            detail: "Recorded previous definition differs.",
          });
        if (fn)
          expected.definitionChecksum =
            functionChecksums?.get(identity) ?? null;
      }
      if (ownLiteral)
        expected.definitionChecksum = digest(linkNetworkCheck("preprod"));
      if (!equivalent(expected, actual)) {
        const difference = actual
          ? Object.keys(expected)
              .filter(
                (field) =>
                  !equivalent(
                    expected[field as keyof CatalogEntry],
                    actual[field as keyof CatalogEntry],
                  ),
              )
              .join(", ")
          : "missing";
        checks.push({
          name: `${row.kind} ${objectName(expected)}`,
          pass: false,
          detail: `${objectName(row)} → ${objectName(expected)}: ${difference}.`,
        });
      }
    }
  }
  for (const name of [...functions.keys(), ...indexes.keys()])
    checks.push({
      name,
      pass: false,
      detail: "Unexpected object in the placement delta.",
    });
  for (const row of found.values()) {
    checks.push({
      name: `${row.kind} ${objectName(row)}`,
      pass: false,
      detail: "Unexpected catalog object.",
    });
  }
  return [
    {
      name: "Catalog definitions and placement",
      pass: !checks.length,
      detail: `${before.length} original objects, ${after.length} observed objects, ${checks.length} differences.`,
    },
    ...checks,
  ];
}

function compareMetrics(
  before: Metrics,
  after: Metrics,
  rows: CatalogEntry[],
  reverse: boolean,
  alreadyFailed = new Set<string>(),
  keys?: MoveDelta["keys"],
): Check[] {
  const checks: Check[] = [];
  for (const row of rows) {
    if (
      row.table ||
      !["table", "partitioned table", "materialized view", "sequence"].includes(
        row.kind,
      )
    )
      continue;
    const source = qualified(row.schema, row.name);
    const target = qualified(reverse ? row.schema : destination(row), row.name);
    if (
      before.tables[source] &&
      !alreadyFailed.has(`Rows and checksum ${target}`)
    ) {
      const expected =
        keys && target === qualified("shared", "sync_metadata")
          ? adjustedCursorSummary(before.tables[source], keys)
          : before.tables[source];
      const actual = after.tables[target];
      const pass = equivalent(expected, actual);
      checks.push({
        ...(reverse && isRecordedTable(row) && { wayBack: true }),
        name: `Rows and checksum ${target}`,
        pass,
        detail: !actual
          ? "Destination table missing."
          : `Rows ${expected.count} → ${actual.count}. Checksum ${expected.checksum} → ${actual.checksum}.`,
      });
    }
    if (
      before.sequences[source] &&
      !alreadyFailed.has(`Sequence state ${target}`)
    ) {
      checks.push({
        name: `Sequence state ${target}`,
        pass: before.sequences[source] === after.sequences[target],
        detail: `${before.sequences[source]} → ${after.sequences[target] ?? "missing"}`,
      });
    }
  }
  for (const kind of ["balances", "states"] as const) {
    if (alreadyFailed.has(`Capture ${kind}`)) continue;
    const names = new Set(
      [...before[kind], ...after[kind]].map(({ name }) => name),
    );
    for (const name of names) {
      const expected = before[kind].find((entry) => entry.name === name);
      const actual = after[kind].find((entry) => entry.name === name);
      const checksum = (value: typeof expected) =>
        value && "checksum" in value ? ` (checksum ${value.checksum})` : "";
      checks.push({
        name,
        pass: equivalent(expected, actual),
        detail: `Count ${expected?.count ?? "missing"}${checksum(expected)} → ${actual?.count ?? "missing"}${checksum(actual)}.`,
      });
    }
  }
  return checks;
}

interface Lock {
  key: string;
  relation: string;
  mode: string;
  granted: boolean;
  wait_event: string | null;
}
interface LockObservation extends Lock {
  first: number;
  last: number;
  samples: number;
}

async function sampleLocks(
  db: Client,
  backendPid: number,
  signal: AbortSignal,
  observations: LockObservation[],
) {
  let active = new Map<string, LockObservation>();
  while (!signal.aborted) {
    const { rows } = await db.query<Lock>(
      `
      SELECT concat_ws(':', l.locktype, l.database, l.relation, l.page, l.tuple,
        l.classid, l.objid, l.objsubid, l.transactionid, l.virtualxid, l.mode, l.granted) AS key,
        CASE WHEN c.oid IS NULL THEN l.locktype ELSE n.nspname || '.' || c.relname END AS relation,
        l.mode, l.granted, a.wait_event
      FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a USING (pid)
      LEFT JOIN pg_catalog.pg_class c ON c.oid = l.relation
        AND l.database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
      LEFT JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE l.pid = $1 AND (l.mode = 'AccessExclusiveLock' OR NOT l.granted OR
        (l.locktype = 'relation' AND n.nspname NOT IN ('pg_catalog', 'information_schema')) OR
        l.locktype IN ('advisory', 'object') OR l.mode IN ('ShareRowExclusiveLock', 'ShareUpdateExclusiveLock'))
    `,
      [backendPid],
    );
    const now = performance.now();
    const next = new Map<string, LockObservation>();
    for (const row of rows) {
      const observation = active.get(row.key) ?? {
        ...row,
        first: now,
        last: now,
        samples: 0,
      };
      if (!active.has(row.key)) observations.push(observation);
      observation.last = now;
      observation.samples++;
      next.set(row.key, observation);
    }
    active = next;
    await setTimeout(10, undefined, { signal }).catch((error: unknown) => {
      if (!signal.aborted) throw error;
    });
  }
}

async function timedMove(
  db: Client,
  config: ClientConfig,
  time: Time,
  mode: "move" | "rollback",
  locks: LockObservation[],
  checks: Check[],
  run: (pid: number, started?: string) => Promise<void>,
) {
  const {
    rows: [backend],
  } = await db.query<{ pid: number; started?: string }>(
    mode === "move"
      ? "SELECT pg_backend_pid() AS pid"
      : "SELECT pid, backend_start::text AS started FROM pg_catalog.pg_stat_activity WHERE pid = pg_catalog.pg_backend_pid()",
  );
  const sampler = connection(config, true, mode === "rollback");
  const abort = new AbortController();
  let samplerError: string | undefined;
  const stopped = (error: unknown) => {
    samplerError ??= safeError(error);
  };
  sampler.on("error", stopped);
  let sampled: Promise<void> | undefined;
  try {
    await sampler.connect();
    await sampler.query("SET search_path = pg_catalog");
    sampled = sampleLocks(sampler, backend.pid, abort.signal, locks).catch(
      stopped,
    );
  } catch (error) {
    stopped(error);
  }
  try {
    await time(
      mode === "move" ? "Move transaction" : "Rollback transaction",
      () => run(backend.pid, backend.started),
    );
  } finally {
    abort.abort();
    await sampled;
    await disconnect(sampler);
    if (samplerError)
      checks.push({
        name: "Lock sampler stopped",
        detail: samplerError,
        pass: false,
      });
  }
}

async function commitOutcome(
  config: ClientConfig,
  pid: number,
  started: string,
  xid: string,
) {
  const observer = connection(config, false, true);
  try {
    await observer.connect();
    const backend =
      "FROM pg_catalog.pg_stat_activity WHERE pid = $1 AND backend_start = $2::timestamptz";
    const start = performance.now();
    let signalled = false;
    while (
      (await observer.query(`SELECT ${backend}`, [pid, started])).rowCount
    ) {
      const elapsed = performance.now() - start;
      if (elapsed >= 60_000) return null;
      if (elapsed >= 30_000 && !signalled) {
        await observer.query(
          `SELECT pg_catalog.pg_terminate_backend(pid) ${backend}`,
          [pid, started],
        );
        signalled = true;
      }
      await setTimeout(25);
    }
    const {
      rows: [row],
    } = await observer.query<{ status: string | null }>(
      "SELECT pg_catalog.pg_xact_status($1::xid8) AS status",
      [xid],
    );
    return row.status;
  } catch {
    return null;
  } finally {
    await disconnect(observer);
  }
}

function cell(value: unknown) {
  return String(value)
    .replaceAll("|", "\\|")
    .replace(/[\r\n]+/g, " ")
    .replaceAll("<", "&lt;");
}

function table(headers: string[], values: unknown[][]) {
  return [headers, headers.map(() => "---"), ...values]
    .map((row) => `| ${row.map(cell).join(" | ")} |`)
    .join("\n");
}

function checkTable(checks: Check[]) {
  return table(
    ["Check", "Result", "Evidence"],
    checks.map((check) => [
      check.name,
      check.pass ? "PASS" : "FAIL",
      check.detail,
    ]),
  );
}

function triggerCoverage(
  catalog: CatalogObject[],
  evidence: Map<string, TriggerProbeEvidence> | undefined,
) {
  const triggers = catalog.filter(({ kind }) => kind === "trigger");
  const rows = triggers.map(({ schema, table, name }) => ({
    schema,
    key: triggerProbeKey(schema, table, name),
    count: evidence?.get(triggerProbeKey(schema, table, name)),
  }));
  const full = ({ count }: (typeof rows)[number]) =>
    count &&
    !count.notChecked &&
    !count.problem &&
    count.fired === count.expected;
  const original = rows.filter(({ schema }) => schema !== "preprod");
  const copies = rows.filter(({ schema }) => schema === "preprod");
  return [
    "\n## Trigger write smoke coverage\n",
    ...(triggers.length
      ? [
          `PostgreSQL counted every planned firing for ${original.filter(full).length} of ${original.length} original user triggers and ${copies.filter(full).length} of ${copies.length} Preprod copies.\n`,
          table(
            ["User trigger", "Evidence"],
            rows.map((row) => {
              const { key, count } = row;
              return [
                key,
                !evidence
                  ? "NOT CHECKED: Forward move and comparison must succeed before probes can run."
                  : !count
                    ? "FAIL: No probe targets this trigger."
                    : count.notChecked
                      ? `NOT CHECKED: ${count.notChecked}.`
                      : count.problem
                        ? `FAIL: ${count.problem}.`
                        : full(row)
                          ? `Covered: ${count.fired}/${count.expected} ${count.paired ? "planned refusals shown by an enabled and a disabled attempt" : "planned firings counted by PostgreSQL"}.`
                          : `FAIL: fired ${count.fired} of ${count.expected}.`,
              ];
            }),
          ),
        ]
      : ["NOT CHECKED: No user-trigger inventory was captured."]),
  ];
}

function renderReport(
  timings: Timing[],
  locks: LockObservation[],
  foreignKeys: Check[],
  comparisons: Check[],
  gates: Check[],
  triggerCatalog: CatalogObject[],
  smokeEvidence: Map<string, TriggerProbeEvidence> | undefined,
  historyRan: boolean,
  reverse: boolean,
  compared: string[],
  expectedWayBackTables: number,
  verdictRead: boolean,
  baselineSchemas: string[] | undefined,
  locksFile: string,
) {
  const all = [...foreignKeys, ...comparisons, ...gates];
  const wayBackOk = wayBackPassed(all, expectedWayBackTables);
  const pass = all.every(({ pass }) => pass) && (!reverse || wayBackOk);
  const drift = all.filter(({ pass, wayBack }) => !pass && !wayBack);
  const longest = locks
    .toSorted(
      (a, b) =>
        Number(b.mode === "AccessExclusiveLock") -
          Number(a.mode === "AccessExclusiveLock") ||
        b.last - b.first - (a.last - a.first),
    )
    .slice(0, 10);
  const secs = (ms: number) => (ms / 1000).toFixed(3);
  const rowRead = timings.find((r) => r.name === "Read recorded rows");
  const lockStart = timings.findIndex((r) => r.name === "Lock split layout");
  const lockEnd = timings.findIndex(
    (r) => r.name === "Commit" || r.name === "Rollback",
  );
  const timingSummary = [
    rowRead &&
      `Rows read under ACCESS EXCLUSIVE in ${secs(rowRead.milliseconds)} s.`,
    lockStart >= 0 &&
      lockEnd >= lockStart &&
      `Lock window (Lock split layout to ${timings[lockEnd].name}): ${secs(timings[lockEnd].start + timings[lockEnd].milliseconds - timings[lockStart].start)} s.`,
  ]
    .filter(Boolean)
    .join(" ");
  return [
    `# Network rehearsal — ${pass ? "PASS" : "FAIL"}\n`,
    ...(reverse
      ? [
          // Two verdicts: reopening on the old layout with drift is the
          // operator's decision.
          `## Way back: ${wayBackOk ? "PASS" : "FAIL"}\n`,
          "The way back compares rows of the moved tables. All other comparisons, including unmoved tables, appear under Drift.\n",
          ...(timingSummary ? [`${timingSummary}\n`] : []),
          checkTable(all.filter(({ wayBack }) => wayBack)),
          `\n## Drift: ${drift.length} differences in what this check compares\n`,
          // Only a read after COMMIT made this comparison; a way back that did not commit has none.
          ...(verdictRead
            ? [
                `Compared with the baseline, after COMMIT: the catalog rows of \`public\` of the kinds the baseline holds (${compared.join(", ")}), the schema set, the rows of every table in \`public\`, sequence states, balances and states. NOT COMPARED: tables in other schemas, a property those rows do not hold (replica identity, column storage, statistics targets) and every other object class (publications, operators). Zero differences says nothing about them.\n`,
              ]
            : []),
          checkTable(drift),
          "",
        ]
      : []),
    "## Phase timings\n",
    table(
      ["Phase", "Milliseconds"],
      timings.map((row) => [row.name, row.milliseconds.toFixed(1)]),
    ),
    "\n## Longest observed locks\n",
    "The sampler polls every 10 ms plus query time. Durations are lower bounds from first to last observation.\n",
    `Ranked with AccessExclusiveLock first, then by duration. Full observations (${locks.length}): \`${locksFile}\`.\n`,
    table(
      ["Relation or lock type", "Mode", "State", "Observed ms", "Samples"],
      longest.map((row) => [
        row.relation,
        row.mode,
        row.granted ? "held" : `waiting (${row.wait_event ?? "sampled"})`,
        (row.last - row.first).toFixed(1),
        row.samples,
      ]),
    ),
    "\n## Catalog and foreign keys\n",
    checkTable(foreignKeys),
    "\n## Counts, checksums and balances\n",
    checkTable(comparisons),
    "\n## Cutover gates\n",
    checkTable(gates),
    ...triggerCoverage(triggerCatalog, smokeEvidence),
    "\n## Coverage limits\n",
    ...(baselineSchemas
      ? [
          `- Other schemas at baseline (not read, moved or compared beyond the schema set): ${
            baselineSchemas
              .filter(
                (name) => !placementSchemas.some((schema) => schema === name),
              )
              .map((name) => cell(quote(name)))
              .join(", ") || "none"
          }.`,
        ]
      : []),
    "- Schema-scoped default privileges of roles the mover is not a member of stay with public, are not copied, and are compared after COMMIT.",
    "- NOT CHECKED: Trigger semantics beyond firing, and application behavior beyond the selected login roles. Ticket 19 owns the replacement bodies. TRUNCATE is not probed.",
    "- NOT CHECKED: Application-level delete paths for crossing keys (covered by Core's crossing-key deletion tests). The move verifies the native crossing-key manifest, validation and zero orphans.",
    "- NOT CHECKED: Ticket 18 baseline registration and three-schema Prisma drift (network-deploy, after the move). Not part of the move: the share table stays in shared (owner O1, 2026-12-06), and lock keys keep their names (ruling K-3).",
    "- NOT CHECKED: Ticket 45 restore and populated two-Network behavior, including Preprod reopening, money writes and integration flows.",
    "- NOT CHECKED: Extension-member ACLs, other database-wide objects, and production-sized lock contention.",
    ...(!foreignKeys.length
      ? [
          "- NOT CHECKED: Catalog comparison requires both baseline and resulting catalog captures.",
        ]
      : []),
    ...(!comparisons.length
      ? [
          "- NOT CHECKED: Data and balance comparison requires both baseline and resulting metrics.",
        ]
      : []),
    ...(!locks.length
      ? ["- NOT CHECKED: Lock sampling captured no observations."]
      : []),
    ...(!historyRan
      ? [
          "- NOT CHECKED: Transaction History plans require matching catalog and data after a forward move.",
        ]
      : []),
    "",
  ].join("\n");
}

const wayBackPassed = (checks: Check[], expectedTables: number) =>
  expectedTables > 0 &&
  checks.filter(
    ({ wayBack, name }) => wayBack && name.startsWith("Rows and checksum "),
  ).length === expectedTables &&
  checks.every(({ pass, wayBack }) => pass || !wayBack);

async function writeJson(path: string, value: unknown) {
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}

interface Arguments {
  mode: "run" | "dry-run" | "rollback";
  hosts: string[];
  roles: string[];
  directory: string;
}
function parseArguments(args: string[]): Arguments {
  const [mode, ...values] = args;
  if (mode !== "run" && mode !== "dry-run" && mode !== "rollback") {
    throw new RehearsalError(
      "Usage: network-rehearsal.mts run|dry-run|rollback --allow-host HOST[:PORT] [--allow-host HOST[:PORT]] --output-dir PATH [--app-role ROLE on run]\nNETWORK_REHEARSAL_URL requires explicit credentials and a direct host. Bare --allow-host names approve port 5432. Only approved localhost or 127.0.0.1 listeners may use plaintext. Other listeners require verified TLS, including [::1]. Use canonical ASCII hostnames without trailing dots, and clear inherited PG* and TLS trust settings. Set NETWORK_DEPLOY_CA_FILE to an absolute CA file for private TLS.",
    );
  }
  const hosts: string[] = [];
  const roles = new Set<string>();
  let directory = "";
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!value || value.startsWith("--"))
      throw new RehearsalError("Expected a value for each option.");
    if (name === "--allow-host") hosts.push(value.toLowerCase());
    else if (name === "--app-role" && mode === "run") roles.add(value);
    else if (name === "--output-dir" && !directory) directory = value;
    else
      throw new RehearsalError(
        "Expected --allow-host, --output-dir or --app-role on a forward run.",
      );
  }
  if (!hosts.length || (mode !== "dry-run" && !directory)) {
    throw new RehearsalError(
      "Pass --allow-host and, for run or rollback, --output-dir.",
    );
  }
  return { mode, hosts, directory, roles: [...roles] };
}

function fkChecks(before: CatalogObject[], after: CatalogObject[]): Check[] {
  const native = new Set(
    after.filter((row) => row.kind === "foreign key").map(objectKey),
  );
  return crossingKeys(before).map((row) => {
    const ref = row.details.reference;
    const schema = destination(row);
    const pass = native.has(objectKey({ ...row, schema }));
    return {
      name: `${schema}.${row.table}.${row.name}`,
      pass,
      detail: `${pass ? "Native constraint present (manifest asserted before commit)" : "Missing native constraint"}.
        References ${ref && tableDestination(ref.table)}.${ref?.table}. ON DELETE ${ref?.onDelete}. ON UPDATE ${ref?.onUpdate}.`,
    };
  });
}

export async function rehearse(
  args: string[],
  input: string | undefined,
  {
    historyGate,
    expectedCrossingKeys,
    runMove = move,
    probes,
  }: {
    historyGate: HistoryGate;
    expectedCrossingKeys?: readonly CrossingKey[];
    runMove?: Move;
    probes?: () => ProbeSet;
  },
) {
  const { mode, hosts, directory, roles } = parseArguments(args);
  const reverse = mode === "rollback";
  const { pgConfig, databaseChecksum, endpointDigest } = rehearsalDestination(
    input,
    hosts,
  );
  let db = connection(pgConfig, false, reverse);
  const log = console.log;
  const locks: LockObservation[] = [];
  const timings: Timing[] = [];
  const catalogChecks: Check[] = [];
  const comparisons: Check[] = [];
  const gates: Check[] = [];
  let triggerCatalog: CatalogObject[] = [];
  let smokeEvidence: Map<string, TriggerProbeEvidence> | undefined;
  let membershipsBefore: Membership[] = [];
  let historyRan = false;
  let verdictRead = false;
  let committed = false;
  let recorded: CatalogEntry[] = [];
  let compared: string[] = [];
  let baselineSchemas: string[] | undefined;
  const time = recordTiming(timings);
  if (mode === "dry-run") {
    try {
      await db.connect();
      await db.query("SET search_path = pg_catalog");
      await runMove(db, time, mode, log, randomUUID(), endpointDigest);
      log("Dry-run DDL and transaction gates completed and were rolled back.");
      log(
        "NOT CHECKED: Post-move checks require a committed forward rehearsal.",
      );
    } finally {
      await disconnect(db);
    }
    return 0;
  }

  if (!reverse) await mkdir(directory, { mode: 0o700 });
  // A reversal may be asked for again (it refused): each attempt keeps its
  // own evidence.
  const earlier = reverse
    ? (await readdir(directory)).filter((name) =>
        /^rollback-report(\.\d+)?\.md$/.test(name),
      ).length
    : 0;
  const attempt = earlier ? `.${earlier + 1}` : "";
  const filename = join(
    directory,
    reverse ? `rollback-report${attempt}.md` : "report.md",
  );
  const locksFile = reverse ? `locks.rollback${attempt}.json` : "locks.json";
  // Reserve the report before any mutation. A retry cannot overwrite
  // earlier evidence or reverse a database without a place for its report.
  await writeFile(filename, "# Network rehearsal — incomplete\n", {
    flag: "wx",
    mode: 0o600,
  });
  let unresolvedRows = "";
  let stage = "Read baseline";
  try {
    const baseline = reverse
      ? (JSON.parse(
          await readFile(join(directory, "baseline.json"), "utf8"),
        ) as {
          databaseChecksum: string;
          runId?: string;
          asOf: string;
          schemas: string[];
          catalog: CatalogEntry[];
          metrics: Metrics;
        })
      : undefined;
    if (reverse) {
      if (
        !Array.isArray(baseline?.schemas) ||
        !baseline.schemas.every((name) => typeof name === "string") ||
        // A forward run records public in every baseline it writes.
        !baseline.schemas.includes("public")
      ) {
        throw new RehearsalError(
          "The baseline has no valid schema set. Discard the copy from the older runner.",
        );
      }
      baselineSchemas = baseline.schemas;
    }
    if (baseline && baseline.databaseChecksum !== databaseChecksum) {
      throw new RehearsalError("The baseline belongs to a different database.");
    }
    if (
      baseline &&
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
        baseline.runId ?? "",
      )
    ) {
      throw new RehearsalError(
        "The baseline has no rehearsal move marker. No schemas were reversed.",
      );
    }
    const runId = baseline?.runId ?? randomUUID();
    const asOf = baseline ? new Date(baseline.asOf) : new Date();
    stage = "Connect to isolated database";
    await db.connect();
    stage = "Resolve application login search paths";
    const appRoles = reverse ? [] : await applicationRoles(db, roles);
    await db.query("SET search_path = pg_catalog");

    let before: CatalogObject[] = [];
    let beforeCatalog = baseline?.catalog;
    let beforeMetrics = baseline?.metrics;
    let outsideBefore:
      | { witness: OutsideSurfaceWitness; sections: OutsideSectionSummary[] }
      | undefined;
    if (!reverse) {
      stage = "Validate public layout before capture";
      const schemas = await userSchemas(db);
      baselineSchemas = schemas;
      if (
        !equivalent(
          placementSchemas.filter((name) => schemas.includes(name)),
          ["public"],
        )
      ) {
        throw new RehearsalError(
          `Expected today’s public layout. Found ${schemas.join(", ")}.`,
        );
      }
      await readOnly(db, async () => {
        stage = "Capture catalog before";
        before = await time(stage, () => catalog(db, "before"));
        triggerCatalog = before;
        beforeCatalog = publicCatalog(before);
        await writeJson(join(directory, "catalog.before.json"), beforeCatalog);
        stage = "Capture counts and balances before";
        beforeMetrics = await time(stage, () =>
          metrics(db, before, "before", asOf, log),
        );
        stage = "Capture role memberships before";
        membershipsBefore = await roleMemberships(
          db,
          appRoles.map(({ name }) => name),
          [...new Set(before.map(({ schema }) => schema))],
        );
        stage = "Capture outside surface before";
        outsideBefore = await time(stage, async () => {
          const captured = await readOutsideSurface(db, { layout: "pre-move" });
          return { witness: captured.witness, sections: captured.sections };
        });
        stage = "Check cutover gates before move";
        await time(stage, async () => {
          gates.push(
            await taskPaymentClaimsGate(db, layouts.public),
            await taskEventTagsGate(db, layouts.public),
            await sokoBotDelegationTagsGate(db, layouts.public),
            await sokoBotScheduleTagsGate(db, layouts.public),
            await historyJobTagsGate(db, layouts.public),
            await taskHistoryAmountsGate(db, layouts.public),
            await sokoBotCatchUpGate(db, layouts.public),
            await orphanGate(db, crossingKeys(before)),
            await validatedKeysGate(db),
            ...checkPublicCrossingKeys(before, expectedCrossingKeys),
          );
        });
      });
      await writeJson(join(directory, "baseline.json"), {
        databaseChecksum,
        runId,
        asOf,
        schemas,
        catalog: beforeCatalog,
        metrics: beforeMetrics,
        outside: outsideBefore
          ? {
              ...outsideBefore.witness,
              sections: outsideBefore.sections,
            }
          : undefined,
      });
      if (gates.some(({ pass }) => !pass))
        throw new RehearsalError(
          "Pre-move gates failed. The move did not run.",
        );
    }
    if (!beforeCatalog || !beforeMetrics || !baselineSchemas)
      throw new RehearsalError("Baseline evidence missing.");
    const schemasBefore = baselineSchemas;
    const baselineCatalog = beforeCatalog;
    const baselineMetrics = beforeMetrics;
    if (reverse) recorded = baselineCatalog.filter(isRecordedTable);
    compared = [...new Set(baselineCatalog.map(({ kind }) => kind))].sort();

    let functionChecksums: Map<string, string | null> | undefined;
    stage = reverse ? "Reverse move" : "Move schemas";
    await timedMove(
      db,
      pgConfig,
      time,
      reverse ? "rollback" : "move",
      locks,
      gates,
      async (pid, started) => {
        let xid: string | undefined;
        let sent = false;
        let pendingRows = "";
        const measure: Time = (name, run) =>
          time(name, () => {
            if (name === "Commit") sent = true;
            return run();
          });
        let receipt = "";
        try {
          await runMove(
            db,
            measure,
            reverse ? "rollback" : "move",
            log,
            runId,
            endpointDigest,
            async (rows, transaction, moveStarted, checksums) => {
              if (!reverse) {
                functionChecksums = checksums;
                xid = transaction;
                started = moveStarted;
                await writeFile(
                  filename,
                  `# COMMIT pending for transaction ${xid}\n\nPost-COMMIT checks not yet read.\nCheck pg_xact_status('${xid}'::xid8) for the outcome.\n`,
                  { flush: true },
                );
                return;
              }
              const changed: string[] = [];
              const gateRows = recorded.map(({ schema, name }) => {
                const target = qualified(schema, name);
                const expected = baselineMetrics.tables[target];
                const actual = rows[name];
                if (!expected || !actual || !equivalent(expected, actual))
                  changed.push(target);
                return [
                  `Rows before COMMIT ${target}`,
                  "equal",
                  `Rows ${expected?.count} → ${actual?.count}. Checksum ${expected?.checksum} → ${actual?.checksum}.`,
                ];
              });
              if (changed.length)
                throw new RehearsalError(
                  `Gate: recorded rows differ before COMMIT in ${changed.join(", ")}.`,
                );
              xid = transaction;
              pendingRows = table(["Check", "Rows", "Evidence"], gateRows);
              await writeFile(
                filename,
                `# COMMIT pending for transaction ${xid}\n\nGate before COMMIT: equal (${recorded.length} recorded tables). Final verdict not yet read.\nCheck pg_xact_status('${xid}'::xid8) for the outcome.\n\n${pendingRows}\n`,
                { flush: true },
              );
            },
          );
        } catch (first) {
          if (!sent || !xid || (!reverse && first instanceof CommitRolledBack))
            throw first;
          db.connection.stream.destroy();
          const status = started
            ? await commitOutcome(pgConfig, pid, started, xid)
            : null;
          if (status === "aborted") throw first;
          if (status !== "committed") {
            if (reverse)
              unresolvedRows = `\n## Gate before COMMIT for transaction ${xid}\n\nGate before COMMIT: equal (${recorded.length} recorded tables). Final verdict not yet read.\n\n${pendingRows}\n`;
            throw new RehearsalError(
              `COMMIT outcome unknown for transaction ${xid}. Read pg_xact_status(${xid}) before you act.`,
            );
          }
          receipt = ` COMMIT reply lost; PostgreSQL reports transaction ${xid} committed.`;
        }
        if (reverse) {
          committed = true;
          comparisons.push({
            wayBack: true,
            name: "Reversal committed",
            pass: true,
            detail: `The verdict is the rows read after COMMIT.${receipt}`,
          });
          stage = "After COMMIT: capture restored catalog";
        } else if (receipt) {
          stage = "After COMMIT: move committed, capture catalog after";
          catalogChecks.push({
            name: "Forward move committed",
            pass: true,
            detail: receipt.trim(),
          });
        }
        if (receipt) {
          await disconnect(db);
          db = connection(pgConfig, false, reverse);
          await db.connect();
          await db.query("SET search_path = pg_catalog");
        }
      },
    );
    const phase = reverse ? "rollback" : "after";
    let forwardCatalog: CatalogEntry[] = [];
    const capturedMetrics = await readOnly(db, async () => {
      stage = `Capture catalog ${phase}`;
      const after = await time(stage, () => catalog(db, phase));
      triggerCatalog = reverse
        ? after
        : [
            ...before
              .filter(({ kind }) => kind === "trigger")
              .map((row) => ({ ...row, schema: destination(row) })),
            ...after.filter(
              ({ kind, schema }) => kind === "trigger" && schema === "preprod",
            ),
          ];
      await writeJson(
        join(directory, `catalog.${phase}${attempt}.json`),
        publicCatalog(after),
      );
      const comparable = reverse
        ? after
        : after.filter(
            (row) =>
              !isPlacementRecord(row) &&
              (row.kind !== "schema comment" || row.schema !== "mainnet"),
          );
      const schemas = await userSchemas(db);
      const expected = (
        reverse
          ? schemasBefore
          : [...new Set([...schemasBefore, ...placementSchemas])]
      ).toSorted();
      (reverse ? gates : catalogChecks).push({
        name: reverse
          ? "Schemas are the baseline's"
          : "Schemas are the baseline's plus placement",
        pass: equivalent(schemas.toSorted(), expected.toSorted()),
        detail: `Expected ${expected.join(", ")}. Found ${schemas.join(", ")}.`,
      });
      if (reverse)
        catalogChecks.push(
          ...compareInventory(baselineCatalog, publicCatalog(comparable), true),
        );
      else forwardCatalog = publicCatalog(comparable);
      if (!reverse) {
        catalogChecks.push(...fkChecks(before, after), {
          name: "Recorded move marker and catalog digest",
          pass: matchesMoveMarker(after, runId),
          detail:
            "The marker must identify this rehearsal and the objects it moved or created.",
        });
      }

      stage = `Capture counts and balances ${phase}`;
      const afterMetrics = await time(stage, () =>
        metrics(db, after, phase, asOf, log, reverse ? comparisons : undefined),
      );
      await writeJson(
        join(directory, `metrics.${phase}${attempt}.json`),
        afterMetrics,
      );
      if (reverse) {
        comparisons.push(
          ...compareMetrics(
            baselineMetrics,
            afterMetrics,
            baselineCatalog,
            true,
            new Set(comparisons.map(({ name }) => name)),
          ),
        );
        verdictRead = true;
      } else {
        stage = "Compare role memberships";
        comparisons.push(
          membershipCheck(
            membershipsBefore,
            await roleMemberships(
              db,
              appRoles.map(({ name }) => name),
              [...new Set(after.map(({ schema }) => schema))],
            ),
          ),
        );
        stage = "Compare outside surface after";
        const outsideAfter = await time(stage, () =>
          readOutsideSurface(db, { layout: "split", mode: "collect" }),
        );
        const outsidePass =
          outsideAfter.violations.length === 0 &&
          outsideBefore !== undefined &&
          outsideAfter.witness.format === outsideBefore.witness.format &&
          outsideAfter.witness.root === outsideBefore.witness.root;
        catalogChecks.push({
          name: "Outside surface continuity",
          pass: outsidePass,
          detail:
            outsideAfter.violations.length > 0
              ? outsideAfter.violations.map((v) => v.reason).join(" ")
              : outsidePass
                ? `Equal before and after (${outsideAfter.witness.format} ${outsideAfter.witness.root}).`
                : `Root ${outsideBefore?.witness.root ?? "missing"} → ${outsideAfter.witness.root}.`,
        });
        stage = "Check cutover gates after move";
        await time(stage, async () => {
          const preprod = after.filter(
            ({ kind, schema }) => kind === "table" && schema === "preprod",
          );
          gates.push(
            await taskHistoryAmountsGate(db, layouts.split),
            await nonemptyPreprodGate(db, preprod),
            await linkNetworkCheckGate(db, "task_event_charge", "taskEvent"),
            await linkNetworkCheckGate(
              db,
              "soko_bot_delegation_job",
              "soko_bot_delegation",
            ),
            await validatedKeysGate(db),
            await orphanGate(
              db,
              after.filter(
                (row) =>
                  row.details.reference &&
                  row.schema !== row.details.reference.schema,
              ),
            ),
          );
        });
      }
      return afterMetrics;
    });
    if (!reverse) {
      stage = "Check placement record";
      let delta: MoveDelta | undefined;
      try {
        delta = await time(stage, async () => {
          let checked: MoveDelta;
          let recordedOutside: OutsideSurfaceWitness | undefined;
          await db.query("BEGIN READ ONLY");
          try {
            await db.query("SET LOCAL row_security = off");
            await lockSchemas(db);
            ({ delta: checked, outside: recordedOutside } =
              await checkPendingMove(db, endpointDigest, runId));
          } catch (error) {
            await db.query("ROLLBACK").catch(() => {});
            throw error;
          }
          await db.query("ROLLBACK");
          const witnessBound =
            outsideBefore === undefined ||
            (recordedOutside?.format === outsideBefore.witness.format &&
              recordedOutside.root === outsideBefore.witness.root);
          catalogChecks.push({
            name: stage,
            pass: witnessBound,
            detail: witnessBound
              ? `Pending for this move. ${renameCounts(checked.keys.length)}`
              : "Recorded outside surface witness differs from preflight.",
          });
          return checked;
        });
      } finally {
        comparisons.push(
          ...compareMetrics(
            baselineMetrics,
            capturedMetrics,
            baselineCatalog,
            false,
            undefined,
            delta?.keys,
          ),
        );
        catalogChecks.push(
          ...compareInventory(
            baselineCatalog,
            forwardCatalog,
            false,
            delta,
            functionChecksums,
          ),
        );
      }
    }
    if (
      !reverse &&
      [...catalogChecks, ...comparisons, ...gates].every(({ pass }) => pass)
    ) {
      stage = "Exercise trigger writes under application search paths";
      const { checks, evidence } = await time(stage, () =>
        writeSmoke(db, appRoles, probes),
      );
      gates.push(
        ...checks,
        ...triggerFiringChecks(
          triggerCatalog
            .filter(({ kind }) => kind === "trigger")
            .map(({ schema, table, name }) =>
              triggerProbeKey(schema, table, name),
            ),
          evidence,
        ),
      );
      smokeEvidence = evidence;
      stage = "Analyze relocated tables";
      await time(stage, async () => {
        const { rows } = await db.query<{ tables: string }>(`
          SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY schemaname, tablename) AS tables
          FROM pg_catalog.pg_tables WHERE schemaname IN ('shared', 'mainnet', 'preprod')
        `);
        await db.query(`ANALYZE ${rows[0].tables}`);
      });
      stage = "Explain Transaction History list";
      const plans = await time(stage, () =>
        readOnly(db, () => historyGate(db)),
      );
      gates.push(...plans);
      historyRan = plans.length > 0;
    }
  } catch (error) {
    gates.push({
      // A reversal without a completed post-COMMIT verdict has not shown the way back.
      ...(reverse && !verdictRead && { wayBack: true }),
      name: stage,
      pass: false,
      detail: safeError(error),
    });
    // A committed way back whose read died names every recorded table it did not compare.
    if (committed && !verdictRead) {
      const named = new Set([...comparisons, ...gates].map(({ name }) => name));
      for (const { schema, name } of recorded) {
        const check = `Rows and checksum ${qualified(schema, name)}`;
        if (!named.has(check))
          gates.push({
            wayBack: true,
            name: check,
            pass: false,
            detail: "Not compared: the read after COMMIT did not complete.",
          });
      }
    }
  } finally {
    await disconnect(db);
  }
  const report = renderReport(
    timings,
    locks,
    catalogChecks,
    comparisons,
    gates,
    triggerCatalog,
    smokeEvidence,
    historyRan,
    reverse,
    compared,
    recorded.length,
    verdictRead,
    baselineSchemas,
    locksFile,
  );
  await writeJson(join(directory, locksFile), locks);
  if (reverse) {
    await writeFile(`${filename}.final`, report + unresolvedRows, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(`${filename}.final`, filename);
  } else await writeFile(filename, report, { mode: 0o600 });
  const all = [...catalogChecks, ...comparisons, ...gates];
  const wayBackOk = reverse && wayBackPassed(all, recorded.length);
  const failures = all.filter((check) => !check.pass);
  for (const failure of failures)
    log(`FAIL ${failure.name} — ${failure.detail}`);
  if (reverse)
    log(
      `Way back: ${wayBackOk ? "PASS" : "FAIL"}. Drift: ${failures.filter(({ wayBack }) => !wayBack).length} differences in what this check compares.`,
    );
  const failed = failures.length > 0 || (reverse && !wayBackOk);
  log(`${failed ? "FAIL" : "PASS"} — ${filename}`);
  return Number(failed);
}

export function reportError(error: unknown) {
  console.error(safeError(error));
  return 1;
}
