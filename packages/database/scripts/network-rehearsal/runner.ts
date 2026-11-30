import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { Client } from "pg";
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
  sqlState,
  tableDestination,
  userSchemas,
} from "./catalog.js";
import {
  type Check,
  layouts,
  ledger,
  nonemptyPreprodGate,
  orphanGate,
  sequenceChecksum,
  sokoBotCatchUpGate,
  statusCounts,
  summarizeTable,
  taskEventTagsGate,
  taskPaymentClaimsGate,
  validatedKeysGate,
} from "./checks.js";
import {
  crossingKeys,
  move,
  recordTiming,
  type Time,
  type Timing,
} from "./move.js";

type Phase = "before" | "after" | "rollback";
type CatalogEntry = ReturnType<typeof publicCatalog>[number];
type Metrics = Awaited<ReturnType<typeof metrics>>;
export type HistoryGate = (db: Client) => Promise<Check[]>;
export type Move = typeof move;

function safeError(error: unknown): string {
  if (error instanceof RehearsalError) return error.message;
  return sqlState(error) + ".";
}

function guardedUrl(input: string | undefined, hosts: string[]) {
  let url: URL;
  try {
    url = new URL(input ?? "");
  } catch {
    throw new RehearsalError(
      "Set NETWORK_REHEARSAL_URL to an isolated PostgreSQL endpoint.",
    );
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    url.pathname.length < 2 ||
    url.hash
  ) {
    throw new RehearsalError(
      "Expected a PostgreSQL TCP URL with an explicit user and database.",
    );
  }
  if (!hosts.includes(url.hostname.toLowerCase())) {
    throw new RehearsalError(
      "Database host refused. Pass its exact hostname with --allow-host.",
    );
  }
  const query = [...url.searchParams];
  if (
    query.length > 1 ||
    query.some(
      ([name, value]) =>
        name !== "sslmode" ||
        !["disable", "require", "verify-full"].includes(value),
    )
  ) {
    throw new RehearsalError(
      "Only sslmode=disable, require or verify-full is allowed as a URL option.",
    );
  }
  if (!url.port) url.port = "5432";
  return url.href;
}

function connection(connectionString: string, readOnly = false) {
  const client = new Client({
    connectionString,
    application_name: readOnly
      ? "network-rehearsal-lock-sampler"
      : "network-rehearsal",
    connectionTimeoutMillis: 5_000,
    options: `-c search_path=pg_catalog -c timezone=UTC -c datestyle=ISO,YMD -c client_min_messages=error -c default_transaction_read_only=${readOnly ? "on" : "off"} -c statement_timeout=300000 -c lock_timeout=5000`,
  });
  client.on("error", () => {
    // In-flight queries surface the SQLSTATE. Idle errors must not print server messages.
  });
  return client;
}

async function readOnly<T>(db: Client, run: () => Promise<T>) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    return await run();
  } finally {
    await db.query("ROLLBACK");
  }
}

async function catalog(db: Client, phase: Phase) {
  if (phase !== "after") return readCatalog(db, ["public"]);
  return [
    ...(await readCatalog(db, ["mainnet", "shared", "public"])),
    ...(await readCatalog(db, ["preprod"], ["preprod", "shared", "public"])),
  ].sort((a, b) => {
    const left = objectKey(a);
    const right = objectKey(b);
    return left < right ? -1 : Number(left !== right);
  });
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
    const targetSchemas =
      !reverse && schema === "mainnet" ? [schema, "preprod"] : [schema];
    for (const target of targetSchemas) {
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
  url: string,
  time: Time,
  mode: "move" | "rollback",
  locks: LockObservation[],
  log: (message: string) => void,
  runMove: Move,
) {
  const sampler = connection(url, true);
  const abort = new AbortController();
  try {
    await sampler.connect();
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
        () => runMove(db, time, mode, log),
      );
    } finally {
      abort.abort();
      const error = await sampled;
      if (error) throw new RehearsalError(`Lock sampler: ${error}`);
    }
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

function renderReport(
  timings: Timing[],
  locks: LockObservation[],
  foreignKeys: Check[],
  comparisons: Check[],
  gates: Check[],
) {
  const pass = [...foreignKeys, ...comparisons, ...gates].every(
    ({ pass }) => pass,
  );
  const longest = locks
    .toSorted((a, b) => b.last - b.first - (a.last - a.first))
    .slice(0, 10);
  return [
    `# Network rehearsal — ${pass ? "PASS" : "FAIL"}\n`,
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
    "",
  ].join("\n");
}

async function writeJson(path: string, value: unknown) {
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}

interface Arguments {
  mode: "run" | "dry-run" | "rollback";
  hosts: string[];
  directory: string;
}
function parseArguments(args: string[]): Arguments {
  const [mode, ...values] = args;
  if (mode !== "run" && mode !== "dry-run" && mode !== "rollback") {
    throw new RehearsalError(
      "Usage: network-rehearsal.mts run|dry-run|rollback --allow-host HOST [--allow-host HOST] --output-dir PATH",
    );
  }
  const hosts: string[] = [];
  let directory = "";
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!value || value.startsWith("--"))
      throw new RehearsalError("Expected a value for each option.");
    if (name === "--allow-host") hosts.push(value.toLowerCase());
    else if (name === "--output-dir" && !directory) directory = value;
    else throw new RehearsalError("Expected --allow-host or --output-dir.");
  }
  if (!hosts.length || (mode !== "dry-run" && !directory)) {
    throw new RehearsalError(
      "Pass --allow-host and, for run or rollback, --output-dir.",
    );
  }
  return { mode, hosts, directory };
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
  historyGate: HistoryGate,
  runMove: Move = move,
) {
  const { mode, hosts, directory } = parseArguments(args);
  const url = guardedUrl(input, hosts);
  const { hostname, port, pathname } = new URL(url);
  const databaseChecksum = digest(JSON.stringify([hostname, port, pathname]));
  const db = connection(url);
  const log = console.log;
  const locks: LockObservation[] = [];
  const timings: Timing[] = [];
  const catalogChecks: Check[] = [];
  const comparisons: Check[] = [];
  const gates: Check[] = [];
  const time = recordTiming(timings);
  if (mode === "dry-run") {
    try {
      await db.connect();
      await runMove(db, time, mode, log);
    } finally {
      await db.end();
    }
    return 0;
  }

  const reverse = mode === "rollback";
  if (!reverse) await mkdir(directory, { mode: 0o700 });
  const filename = join(
    directory,
    reverse ? "rollback-report.md" : "report.md",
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
          asOf: string;
          catalog: CatalogEntry[];
          metrics: Metrics;
        })
      : undefined;
    if (baseline && baseline.databaseChecksum !== databaseChecksum) {
      throw new RehearsalError("The baseline belongs to a different database.");
    }
    const asOf = baseline ? new Date(baseline.asOf) : new Date();
    stage = "Connect to isolated database";
    await db.connect();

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
        beforeCatalog = publicCatalog(before);
        await writeJson(join(directory, "catalog.before.json"), beforeCatalog);
        stage = "Capture counts and balances before";
        beforeMetrics = await time(stage, () =>
          metrics(db, before, "before", asOf, log),
        );
        stage = "Check cutover gates before move";
        await time(stage, async () => {
          gates.push(
            await taskPaymentClaimsGate(db, layouts.public),
            await taskEventTagsGate(db, layouts.public),
            await sokoBotCatchUpGate(db, layouts.public),
            await orphanGate(db, crossingKeys(before)),
            await validatedKeysGate(db),
          );
        });
      });
      await writeJson(join(directory, "baseline.json"), {
        databaseChecksum,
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
    await timedMove(
      db,
      url,
      time,
      reverse ? "rollback" : "move",
      locks,
      log,
      runMove,
    );
    const phase = reverse ? "rollback" : "after";
    await readOnly(db, async () => {
      stage = `Capture catalog ${phase}`;
      const after = await time(stage, () => catalog(db, phase));
      await writeJson(
        join(directory, `catalog.${phase}.json`),
        publicCatalog(after),
      );
      catalogChecks.push(
        ...compareInventory(baselineCatalog, publicCatalog(after), reverse),
      );
      if (!reverse) catalogChecks.push(...fkChecks(before, after));

      stage = `Capture counts and balances ${phase}`;
      const afterMetrics = await time(stage, () =>
        metrics(db, after, phase, asOf, log),
      );
      await writeJson(join(directory, `metrics.${phase}.json`), afterMetrics);
      comparisons.push(
        ...compareMetrics(
          baselineMetrics,
          afterMetrics,
          baselineCatalog,
          reverse,
        ),
      );
      if (!reverse) {
        stage = "Check cutover gates after move";
        await time(stage, async () => {
          const preprod = after.filter(
            ({ kind, schema }) => kind === "table" && schema === "preprod",
          );
          gates.push(
            await nonemptyPreprodGate(db, preprod),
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
      stage = "Analyze relocated tables";
      await time(stage, async () => {
        const { rows } = await db.query<{ tables: string }>(`
          SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY schemaname, tablename) AS tables
          FROM pg_catalog.pg_tables WHERE schemaname IN ('shared', 'mainnet', 'preprod')
        `);
        await db.query(`ANALYZE ${rows[0].tables}`);
      });
      stage = "Explain Transaction History list";
      gates.push(
        ...(await time(stage, () => readOnly(db, () => historyGate(db)))),
      );
    }
  } catch (error) {
    gates.push({ name: stage, pass: false, detail: safeError(error) });
  } finally {
    await db.end();
  }
  const report = renderReport(
    timings,
    locks,
    catalogChecks,
    comparisons,
    gates,
  );
  await writeFile(filename, report, { mode: 0o600 });
  const failures = [...catalogChecks, ...comparisons, ...gates].filter(
    (check) => !check.pass,
  );
  for (const failure of failures)
    log(`FAIL ${failure.name} — ${failure.detail}`);
  log(`${failures.length ? "FAIL" : "PASS"} — ${filename}`);
  return Number(failures.length > 0);
}

export function reportError(error: unknown) {
  console.error(safeError(error));
  return 1;
}
