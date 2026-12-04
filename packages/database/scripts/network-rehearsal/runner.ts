import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { Client, type ClientConfig } from "pg";
import {
  type CatalogEntry,
  type CatalogObject,
  compareInventory,
  destination,
  equivalent,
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
  linkNetworkCheckGate,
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
  move,
  recordedIdentity,
  recordTiming,
  type Time,
  type Timing,
} from "./move.js";
import type { ProbeSet } from "./write-probes.js";

type Phase = "before" | "after" | "rollback";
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
    options: `-c timezone=UTC -c datestyle=ISO,YMD -c client_min_messages=error -c default_transaction_read_only=${readOnly ? "on" : "off"} -c statement_timeout=300000 -c lock_timeout=5000`,
  });
  client.on("error", () => {
    // In-flight queries surface the SQLSTATE. Idle errors must not print server messages.
  });
  return client;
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
        ...(reverse && destination(row) !== "public" && { wayBack: true }),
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
        ...(reverse && { wayBack: true }),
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
  log: (message: string) => void,
  runMove: Move,
  runId: string,
) {
  const sampler = connection(config, true);
  const abort = new AbortController();
  try {
    await sampler.connect();
    await sampler.query("SET search_path = pg_catalog");
    const {
      rows: [{ pid: samplerPid }],
    } = await sampler.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    const {
      rows: [row],
    } = await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    const sampled = sampleLocks(sampler, row.pid, abort.signal, locks).then(
      () => null,
      (error: unknown) => safeError(error),
    );
    try {
      await time(
        mode === "move" ? "Move transaction" : "Rollback transaction",
        () => runMove(db, time, mode, log, runId),
      );
    } finally {
      abort.abort();
      const error = await sampled;
      if (error) throw new RehearsalError(`Lock sampler: ${error}`);
    }
    return samplerPid;
  } finally {
    await sampler.end();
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
          checkTable(all.filter(({ wayBack }) => wayBack)),
          `\n## Drift: ${drift.length} differences\n`,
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
      await db.end();
    }
    return 0;
  }

  const reverse = mode === "rollback";
  if (!reverse) await mkdir(directory, { mode: 0o700 });
  // A reversal may be asked for again (it refused, or its check could not be
  // proven): each attempt keeps its own evidence.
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

    stage = reverse ? "Reverse move" : "Move schemas";
    // A reversal that committed while its check could not be proven is not
    // reversed again: asked again on the old layout, only the check runs.
    let sampler: number | undefined;
    if (
      !reverse ||
      (await userSchemas(db)).some((schema) =>
        ["shared", "mainnet", "preprod"].includes(schema),
      )
    )
      sampler = await timedMove(
        db,
        pgConfig,
        time,
        reverse ? "rollback" : "move",
        locks,
        log,
        runMove,
        runId,
      );
    const phase = reverse ? "rollback" : "after";
    if (reverse) {
      stage = "Check for other client sessions";
      // The server ends a backend some time after its client has gone. The
      // sampler is this run's own session: give it five seconds to leave.
      const deadline = performance.now() + 5_000;
      while (
        sampler &&
        performance.now() < deadline &&
        (
          await db.query(
            "SELECT FROM pg_catalog.pg_stat_activity WHERE pid = $1",
            [sampler],
          )
        ).rowCount
      )
        await setTimeout(10);
      // Before the snapshot: a session still connected may hold a write that
      // lands after it. One that ended before this statement is in the
      // snapshot. A role that is not a superuser cannot read another role's
      // backend type: such a session counts when it has a login role, and
      // does not when it has none (an autovacuum worker).
      const {
        rows: [{ others }],
      } = await db.query<{ others: number }>(
        `SELECT count(*)::int AS others FROM pg_catalog.pg_stat_activity
         WHERE datname = pg_catalog.current_database() AND pid <> pg_catalog.pg_backend_pid()
           AND (backend_type = 'client backend' OR (backend_type IS NULL AND usesysid IS NOT NULL))`,
      );
      gates.push({
        wayBack: true,
        name: "No other client session during the check",
        pass: !others,
        detail: `${others} other client sessions. Ask for the rollback again once they are gone: only this check runs.`,
      });
    }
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
      // The marker is the mover's own write: the identity check below reads
      // it, the comparison with the baseline leaves it out.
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
        const found = new Set(after.map(objectKey));
        const missing = baselineCatalog.filter(
          (row) =>
            !row.table &&
            destination(row) !== "public" &&
            !found.has(objectKey(row)),
        );
        gates.push(
          {
            wayBack: true,
            name: "Schemas are the baseline's",
            pass: equivalent(schemas, expected.toSorted()),
            detail: `Expected ${expected.join(", ")}. Found ${schemas.join(", ")}.`,
          },
          {
            wayBack: true,
            name: "Every moved object is in public under its name",
            pass: !missing.length,
            detail: `Missing: ${missing.map(objectName).join(", ") || "none"}.`,
          },
        );
      }
      catalogChecks.push(
        ...compareInventory(
          baselineCatalog,
          publicCatalog(comparable),
          reverse,
        ),
      );
      if (!reverse) {
        const identity = await recordedIdentity(db, runId).then(
          (objects) => `${objects.length} recorded objects.`,
          (error: unknown) => error,
        );
        catalogChecks.push(...fkChecks(before, after), {
          name: "Recorded move marker and identity",
          pass: typeof identity === "string",
          detail: typeof identity === "string" ? identity : safeError(identity),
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
      // A reversal that stopped has not shown the way back.
      ...(reverse && { wayBack: true }),
      name: stage,
      pass: false,
      detail: safeError(error),
    });
  } finally {
    await db.end();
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
  );
  await writeFile(filename, report, { mode: 0o600 });
  const failures = [...catalogChecks, ...comparisons, ...gates].filter(
    (check) => !check.pass,
  );
  for (const failure of failures)
    log(`FAIL ${failure.name} — ${failure.detail}`);
  if (reverse)
    log(
      `Way back: ${wayBackPassed([...comparisons, ...gates]) ? "PASS" : "FAIL"}. Drift: ${failures.filter(({ wayBack }) => !wayBack).length} differences.`,
    );
  log(`${failures.length ? "FAIL" : "PASS"} — ${filename}`);
  return Number(failures.length > 0);
}

export function reportError(error: unknown) {
  console.error(safeError(error));
  return 1;
}
