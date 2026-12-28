/**
 * Times GET /v1/cmo/projects/{projectId}'s read (`requireOverview`, every
 * layer the route runs) against the database in `.env`. From apps/core on
 * mini-dev, with a Neon branch of production (`pnpm db:up`):
 *
 * node ../../scripts/agent-db/with-db.mjs -- pnpm exec tsx --env-file=.env scripts/bench-cmo-overview.mts [projectId userId]
 *
 * PARALLEL runs that many reads at once and times the batch.
 * IDLE_MS waits that long before each read (6000 empties the pool, as a
 * quiet gap does in production).
 * Without arguments it picks the live Cusos with the most report cards and
 * Social posts. RUNS sets the timed reads per Cuso (default 20), TOP prints
 * the slowest statements. It prints p50/p95, the SQL statements per read,
 * one database round trip (`SELECT 1`), and the read's depth: the longest
 * chain of statements that each waited for the one before.
 */

import { writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "pg";

const RUNS = Number(process.env.RUNS ?? 20);
const IDLE_MS = Number(process.env.IDLE_MS ?? 0);
const PARALLEL = Number(process.env.PARALLEL ?? 1);

interface Statement {
  text: string;
  start: number;
  end: number;
  client: Client;
  values: unknown;
  bytes: number;
  caller: string;
}
let log: Statement[] = [];
const query = Client.prototype.query;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  const [first] = args as [unknown];
  const text =
    typeof first === "string"
      ? first
      : ((first as { text?: string } | undefined)?.text ?? "");
  const entry: Statement = {
    text,
    start: performance.now(),
    end: 0,
    client: this,
    values: (first as { values?: unknown } | undefined)?.values ?? args[1],
    bytes: 0,
    // STACKS=1 names the Core function that sent each statement.
    caller: process.env.STACKS
      ? (new Error().stack ?? "")
          .split("\n")
          .filter(
            (line) => line.includes("/src/") && !line.includes("/lib/db/"),
          )
          .slice(0, 2)
          .map((line) =>
            line
              .trim()
              .replace(/^at /, "")
              .replace(/\(.*\/src\//, "("),
          )
          .join(" < ")
      : "",
  };
  log.push(entry);
  const record = (result?: unknown) => {
    entry.end = performance.now();
    const rows = (result as { rows?: unknown[] } | undefined)?.rows;
    entry.bytes = rows ? JSON.stringify(rows).length : 0;
  };
  const last = args.at(-1);
  if (typeof last === "function") {
    args[args.length - 1] = (...results: unknown[]) => {
      record(results[1]);
      return (last as (...a: unknown[]) => unknown)(...results);
    };
  }
  const result = (query as (...a: unknown[]) => unknown).apply(this, args);
  if (result instanceof Promise) void result.then(record, () => {});
  return result;
} as never;

const { requireOverview } = await import("@/routes/v1/cmo/helpers");
const { sharedTable } = await import("@sokosumi/database/sql-tables");
const { CMO_SOKO_BOT_VERSION_IDS } = await import("@sokosumi/soko-bot");
const { default: prisma } = await import("@/lib/db/prisma");

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

/** Longest chain of statements where each started after the previous ended. */
function depth(statements: Statement[]) {
  const sorted = [...statements].sort((a, b) => a.start - b.start);
  const chain: number[] = [];
  for (const [index, statement] of sorted.entries()) {
    let best = 0;
    for (let before = 0; before < index; before++) {
      if (sorted[before].end <= statement.start)
        best = Math.max(best, chain[before]);
    }
    chain.push(best + 1);
  }
  return Math.max(0, ...chain);
}

const targets: { projectId: string; userId: string }[] = [];
const [argProject, argUser] = process.argv.slice(2);
if (argProject && argUser) {
  targets.push({ projectId: argProject, userId: argUser });
} else {
  targets.push(
    ...(await prisma.$queryRaw<{ projectId: string; userId: string }[]>`
      SELECT b."projectId"::text AS "projectId", m."userId"
      FROM ${sharedTable("soko_bot")} AS b
      JOIN ${sharedTable("project")} AS p ON p."id" = b."projectId"
      JOIN ${sharedTable("workspace")} AS w ON w."id" = p."workspaceId"
      JOIN ${sharedTable("member")} AS m
        ON m."organizationId" = w."organizationId" AND m."role" = 'owner'
      WHERE b."versionId" = ANY(${[...CMO_SOKO_BOT_VERSION_IDS]}::text[])
        AND b."deletedAt" IS NULL AND b."archivedAt" IS NULL
        AND b."userId" IS NULL AND b."sharedRoomId" IS NOT NULL
        AND w."userId" IS NULL
      ORDER BY (
        SELECT count(*) FROM ${sharedTable("social_post")} AS s
        WHERE s."projectId" = b."projectId"
      ) DESC
      LIMIT ${Number(process.env.CUSOS ?? 3)}
    `),
  );
}

log = [];
const rttTimes: number[] = [];
for (let index = 0; index < 10; index++) {
  const started = performance.now();
  await prisma.$queryRaw`SELECT 1`;
  rttTimes.push(performance.now() - started);
}
console.log(
  `SELECT 1 round trip: p50 ${percentile(rttTimes, 0.5).toFixed(0)} ms`,
);

for (const target of targets) {
  await requireOverview(target); // warm the pool and the Prisma clients
  const times: number[] = [];
  const counts: number[] = [];
  const clients: number[] = [];
  const depths: number[] = [];
  const cpu: number[] = [];
  let bytes = 0;
  const durations = new Map<string, number[]>();
  const received = new Map<string, number>();
  // PROFILE=<file> writes a CPU profile of the timed reads (not the warm-up).
  const session = process.env.PROFILE ? new Session() : null;
  if (session) {
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
  }
  for (let index = 0; index < RUNS; index++) {
    // Past the pool's 5 s idleTimeoutMillis: every connection is new, as
    // after a quiet gap in production.
    if (IDLE_MS) await sleep(IDLE_MS);
    log = [];
    const started = performance.now();
    const cpuStarted = process.cpuUsage();
    // PARALLEL reads at once, as one instance serves several page loads.
    const [overview] = await Promise.all(
      Array.from({ length: PARALLEL }, () => requireOverview(target)),
    );
    times.push(performance.now() - started);
    const used = process.cpuUsage(cpuStarted);
    cpu.push((used.user + used.system) / 1000);
    bytes = JSON.stringify(overview).length;
    counts.push(log.length);
    clients.push(new Set(log.map((statement) => statement.client)).size);
    if (process.env.TIMELINE && index === RUNS - 1) {
      const zero = log[0]?.start ?? 0;
      const ids = new Map<Client, number>();
      for (const { text, start, end, client, caller } of log) {
        ids.set(client, ids.get(client) ?? ids.size);
        console.log(
          `  ${(start - zero).toFixed(0).padStart(4)}-${(end - zero).toFixed(0).padStart(4)} c${ids.get(client)} ${text.replace(/\s+/g, " ").trim().slice(0, 70)} ${caller}`,
        );
      }
    }
    depths.push(depth(log));
    for (const { text, start, end, bytes } of log) {
      const key = text.replace(/\s+/g, " ").slice(0, 160);
      durations.set(key, [...(durations.get(key) ?? []), end - start]);
      received.set(key, bytes);
    }
  }
  if (session && process.env.PROFILE) {
    const { profile } = await session.post("Profiler.stop");
    await writeFile(process.env.PROFILE, JSON.stringify(profile));
    session.disconnect();
  }
  console.log(
    `${target.projectId}: p50 ${percentile(times, 0.5).toFixed(0)} ms, p95 ${percentile(times, 0.95).toFixed(0)} ms, ` +
      `${percentile(counts, 0.5)} statements/read, ` +
      `${([...received.values()].reduce((sum, b) => sum + b, 0) / 1024).toFixed(0)} KiB rows/read, ${percentile(clients, 0.5)} connections, depth ${percentile(depths, 0.5)}, ` +
      `CPU p50 ${percentile(cpu, 0.5).toFixed(0)} ms, ${(bytes / 1024).toFixed(0)} KiB JSON`,
  );
  if (process.env.TOP) {
    const slowest = [...durations]
      .map(([text, ms]) => ({ text, p50: percentile(ms, 0.5), n: ms.length }))
      .sort((a, b) => b.p50 - a.p50)
      .slice(0, Number(process.env.TOP));
    for (const { text, p50, n } of slowest) {
      const kib = ((received.get(text) ?? 0) / 1024).toFixed(0);
      console.log(`  ${p50.toFixed(0)} ms x${n / RUNS} ${kib} KiB: ${text}`);
    }
  }
}
if (process.env.EXPLAIN) {
  // The read's statements over EXPLAIN_MS, planned and run once more.
  const slow = log.filter(
    ({ start, end, text }) =>
      end - start > Number(process.env.EXPLAIN_MS ?? 40) &&
      /^\s*(SELECT|WITH)\b/i.test(text),
  );
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  for (const { text, values } of slow) {
    const { rows } = await client.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, BUFFERS) ${text}`,
      values as unknown[],
    );
    console.log(`--- ${text.replace(/\s+/g, " ").trim().slice(0, 200)}`);
    for (const row of rows) console.log(row["QUERY PLAN"]);
  }
  await client.end();
}
process.exit(0);
