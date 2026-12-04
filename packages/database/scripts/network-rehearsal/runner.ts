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
  sokoBotScheduleTagsGate,
  statusCounts,
  summarizeTable,
  type TriggerProbeEvidence,
  taskEventTagsGate,
  taskPaymentClaimsGate,
  triggerFiringChecks,
  triggerProbeKey,
  validatedKeysGate,
  writeSmoke,
} from "./checks.js";
import { rehearsalDestination } from "./destination.js";
import {
  crossingKeys,
  matchesMoveMarker,
  move,
  recordTiming,
  type Time,
  type Timing,
} from "./move.js";
import type { ProbeSet } from "./write-probes.js";

type Phase = "before" | "after" | "rollback";
type CatalogEntry = ReturnType<typeof publicCatalog>[number];
type Metrics = Awaited<ReturnType<typeof metrics>>;

export { taskPaymentClaimsGate };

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

function connection(config: ClientConfig, readOnly = false) {
  const client = new Client({
    ...config,
    application_name: readOnly
      ? "network-rehearsal-lock-sampler"
      : "network-rehearsal",
    connectionTimeoutMillis: 5_000,
    query_timeout: 360_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    options: `-c timezone=UTC -c datestyle=ISO,YMD -c client_min_messages=error -c default_transaction_read_only=${readOnly ? "on" : "off"} -c statement_timeout=300000 -c lock_timeout=5000 -c idle_in_transaction_session_timeout=60000 -c idle_session_timeout=360000 -c transaction_timeout=900000 -c default_transaction_isolation=read\\ committed`,
  });
  client.on("error", () => {
    // In-flight queries surface the SQLSTATE. Idle errors must not print server messages.
  });
  return client;
}

async function disconnect(db: Client) {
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

async function metrics(
  db: Client,
  rows: CatalogObject[],
  phase: Phase,
  asOf: Date,
  log: (message: string) => void,
) {
  const tables = rows.filter(({ kind }) =>
    ["table", "partitioned table", "materialized view"].includes(kind),
  );
  const totals: Record<string, Awaited<ReturnType<typeof summarizeTable>>> = {};
  for (const [index, row] of tables.entries()) {
    try {
      totals[qualified(row.schema, row.name)] = await summarizeTable(db, row);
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
    sequences[qualified(row.schema, row.name)] = await sequenceChecksum(
      db,
      row,
    );
  }
  const layout = layouts[phase === "after" ? "split" : "public"];
  return {
    tables: totals,
    sequences,
    balances: await ledger(db, layout, asOf),
    states: await statusCounts(db, layout),
  };
}

function equivalent(expected: unknown, actual: unknown) {
  return JSON.stringify(expected) === JSON.stringify(actual);
}

function compareInventory(
  before: CatalogEntry[],
  after: CatalogEntry[],
  reverse: boolean,
): Check[] {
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
    if (before.tables[source]) {
      const expected = before.tables[source];
      const actual = after.tables[target];
      const pass = equivalent(expected, actual);
      checks.push({
        name: `Rows and checksum ${target}`,
        pass,
        detail: !actual
          ? "Destination table missing."
          : `Rows ${expected.count} → ${actual.count}. Checksum ${expected.checksum} → ${actual.checksum}.`,
      });
    }
    if (before.sequences[source]) {
      checks.push({
        name: `Sequence state ${target}`,
        pass: before.sequences[source] === after.sequences[target],
        detail: `${before.sequences[source]} → ${after.sequences[target] ?? "missing"}`,
      });
    }
  }
  for (const kind of ["balances", "states"] as const) {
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
  run: (pid: number, started: string) => Promise<void>,
) {
  const {
    rows: [backend],
  } = await db.query<{ pid: number; started: string }>(
    mode === "move"
      ? "SELECT pg_backend_pid() AS pid"
      : "SELECT pid, backend_start::text AS started FROM pg_catalog.pg_stat_activity WHERE pid = pg_catalog.pg_backend_pid()",
  );
  const sampler = connection(config, true);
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
  const observer = connection(config);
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
) {
  const all = [...foreignKeys, ...comparisons, ...gates];
  const pass = all.every(({ pass }) => pass);
  const drift = all.filter(({ pass, wayBack }) => !pass && !wayBack);
  const longest = locks
    .toSorted((a, b) => b.last - b.first - (a.last - a.first))
    .slice(0, 10);
  return [
    `# Network rehearsal — ${pass ? "PASS" : "FAIL"}\n`,
    ...(reverse
      ? [
          // Two verdicts: reopening on the old layout with drift is the
          // operator's decision.
          `## Way back: ${wayBackPassed(all) ? "PASS" : "FAIL"}\n`,
          "The way back compares rows of the moved tables. All other comparisons, including unmoved tables, appear under Drift.\n",
          ...timings
            .filter((row) => row.name === "Read recorded rows")
            .map(
              (row) =>
                `Rows read under ACCESS EXCLUSIVE in ${(row.milliseconds / 1000).toFixed(3)} s.\n`,
            ),
          checkTable(all.filter(({ wayBack }) => wayBack)),
          `\n## Drift: ${drift.length} differences in what this check compares\n`,
          `Compared with the baseline, after COMMIT: the catalog rows of \`public\` of the kinds the baseline holds (${compared.join(", ")}), the schema set, the rows of every table, sequence states, balances and states. NOT COMPARED: a property those rows do not hold (replica identity, column storage) and every other object class (publications, operators). Zero differences says nothing about them.\n`,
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
    "- NOT CHECKED: Trigger semantics beyond firing, and application behavior beyond the selected login roles. Ticket 19 owns the replacement bodies. TRUNCATE is not probed.",
    "- NOT CHECKED: Ticket 54's crossing-key design and delete paths. The move retains native constraints.",
    "- NOT CHECKED: Ticket 33 share cutover, cursor and lock key changes, and ticket 18 fresh baselines and Prisma drift.",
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

const wayBackPassed = (checks: Check[]) =>
  checks.some(({ wayBack }) => wayBack) &&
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

function crossingInventory(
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
      detail: `${pass ? "Native in the rehearsal; ticket 54 undecided" : "Missing native constraint"}.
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
    expectedCrossingKeys: readonly CrossingKey[];
    runMove?: Move;
    probes?: () => ProbeSet;
  },
) {
  const { mode, hosts, directory, roles } = parseArguments(args);
  const { pgConfig, databaseChecksum } = rehearsalDestination(input, hosts);
  const db = connection(pgConfig);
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
  let committed = false;
  let compared: string[] = [];
  const time = recordTiming(timings);
  if (mode === "dry-run") {
    try {
      await db.connect();
      await db.query("SET search_path = pg_catalog");
      await runMove(db, time, mode, log, randomUUID());
      log("Dry-run DDL and transaction gates completed and were rolled back.");
      log(
        "NOT CHECKED: Post-move checks require a committed forward rehearsal.",
      );
    } finally {
      await disconnect(db);
    }
    return 0;
  }

  const reverse = mode === "rollback";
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
  // Reserve the report before any mutation. A retry cannot overwrite
  // earlier evidence or reverse a database without a place for its verdict.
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
          catalog: CatalogEntry[];
          metrics: Metrics;
        })
      : undefined;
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
    if (!reverse) {
      stage = "Validate public layout before capture";
      const schemas = await userSchemas(db);
      if (!equivalent(schemas, ["public"])) {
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
        stage = "Check cutover gates before move";
        await time(stage, async () => {
          gates.push(
            await taskPaymentClaimsGate(db, layouts.public),
            await taskEventTagsGate(db, layouts.public),
            await sokoBotScheduleTagsGate(db, layouts.public),
            await historyJobTagsGate(db, layouts.public),
            await sokoBotCatchUpGate(db, layouts.public),
            await orphanGate(db, crossingKeys(before)),
            await validatedKeysGate(db),
            crossingInventory(before, expectedCrossingKeys),
          );
        });
      });
      await writeJson(join(directory, "baseline.json"), {
        databaseChecksum,
        runId,
        asOf,
        catalog: beforeCatalog,
        metrics: beforeMetrics,
      });
      if (gates.some(({ pass }) => !pass))
        throw new RehearsalError(
          "Pre-move gates failed. The move did not run.",
        );
    }
    if (!beforeCatalog || !beforeMetrics)
      throw new RehearsalError("Baseline evidence missing.");
    const baselineCatalog = beforeCatalog;
    const baselineMetrics = beforeMetrics;
    compared = [...new Set(baselineCatalog.map(({ kind }) => kind))].sort();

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
        const verdict: Check[] = [];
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
            async (rows, transaction) => {
              xid = transaction;
              for (const [name, actual] of Object.entries(rows)) {
                const target = qualified("public", name);
                const expected = baselineMetrics.tables[target];
                verdict.push({
                  wayBack: true,
                  name: `Rows before COMMIT ${target}`,
                  pass: equivalent(expected, actual),
                  detail: `Rows ${expected?.count ?? "missing"} → ${actual.count}. Checksum ${expected?.checksum ?? "missing"} → ${actual.checksum}.`,
                });
              }
              pendingRows = table(
                ["Check", "Rows", "Evidence"],
                verdict.map((row) => [
                  row.name,
                  row.pass ? "equal" : "different",
                  row.detail,
                ]),
              );
              await writeFile(
                filename,
                `# COMMIT pending for transaction ${xid}\n\nCheck pg_xact_status('${xid}'::xid8) for the outcome.\n\n${pendingRows}\n`,
                { flush: true },
              );
            },
          );
        } catch (first) {
          if (!reverse || !sent || !xid) throw first;
          db.connection.stream.destroy();
          const status = await commitOutcome(pgConfig, pid, started, xid);
          if (status === "aborted") throw first;
          if (status !== "committed") {
            unresolvedRows = `\n## Rows before COMMIT for transaction ${xid}\n\n${pendingRows}\n`;
            throw new RehearsalError(
              `COMMIT outcome unknown for transaction ${xid}. Read pg_xact_status(${xid}) before you act.`,
            );
          }
          receipt = ` COMMIT reply lost; PostgreSQL reports transaction ${xid} committed.`;
        }
        // The mover has committed. The way back's verdict is what the
        // reversal read under its locks, and nothing read from here on can
        // fail it: any later difference is drift.
        committed = true;
        if (reverse) {
          comparisons.push(
            {
              wayBack: true,
              name: "Reversal committed",
              pass: true,
              detail: `${verdict.length} recorded tables read under its locks.${receipt}`,
            },
            ...verdict,
          );
          stage = "After COMMIT: capture restored catalog";
        }
      },
    );
    const phase = reverse ? "rollback" : "after";
    await readOnly(db, async () => {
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
            (row) => row.kind !== "schema comment" || row.schema !== "mainnet",
          );
      if (reverse) {
        const schemas = await userSchemas(db);
        const expected = baselineCatalog
          .filter(({ kind }) => kind === "schema")
          .map(({ schema }) => schema);
        gates.push({
          name: "Schemas are the baseline's",
          pass: equivalent(schemas, expected.toSorted()),
          detail: `Expected ${expected.join(", ")}. Found ${schemas.join(", ")}.`,
        });
      }
      catalogChecks.push(
        ...compareInventory(
          baselineCatalog,
          publicCatalog(comparable),
          reverse,
        ),
      );
      if (!reverse) {
        catalogChecks.push(...fkChecks(before, after), {
          name: "Recorded move marker and catalog digest",
          pass: matchesMoveMarker(after, runId),
          detail:
            "The marker must identify this rehearsal and its committed catalog.",
        });
      }

      stage = `Capture counts and balances ${phase}`;
      const afterMetrics = await time(stage, () =>
        metrics(db, after, phase, asOf, log),
      );
      await writeJson(
        join(directory, `metrics.${phase}${attempt}.json`),
        afterMetrics,
      );
      comparisons.push(
        ...compareMetrics(
          baselineMetrics,
          afterMetrics,
          baselineCatalog,
          reverse,
        ),
      );
      if (!reverse) {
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
        stage = "Check cutover gates after move";
        await time(stage, async () => {
          const preprod = after.filter(
            ({ kind, schema }) => kind === "table" && schema === "preprod",
          );
          gates.push(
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
    });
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
      // A reversal that did not commit has not shown the way back.
      ...(reverse && !committed && { wayBack: true }),
      name: stage,
      pass: false,
      detail: safeError(error),
    });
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
  );
  if (reverse) {
    await writeFile(`${filename}.final`, report + unresolvedRows, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(`${filename}.final`, filename);
  } else await writeFile(filename, report, { mode: 0o600 });
  const failures = [...catalogChecks, ...comparisons, ...gates].filter(
    (check) => !check.pass,
  );
  for (const failure of failures)
    log(`FAIL ${failure.name} — ${failure.detail}`);
  if (reverse)
    log(
      `Way back: ${wayBackPassed([...comparisons, ...gates]) ? "PASS" : "FAIL"}. Drift: ${failures.filter(({ wayBack }) => !wayBack).length} differences in what this check compares.`,
    );
  log(`${failures.length ? "FAIL" : "PASS"} — ${filename}`);
  return Number(failures.length > 0);
}

export function reportError(error: unknown) {
  console.error(safeError(error));
  return 1;
}
