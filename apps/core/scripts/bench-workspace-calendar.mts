/**
 * Times GET /v1/workspaces/calendar's read (every layer, as the Web calendar
 * page asks for it) against the database in `.env`, with the connected
 * calendars' provider read replaced by a fixed delay. From apps/core on
 * mini-dev, with a Neon branch of production (`pnpm db:up`):
 *
 * node ../../scripts/agent-db/with-db.mjs -- pnpm exec tsx --env-file=.env scripts/bench-workspace-calendar.mts <workspaceId> <userId>
 *
 * PROVIDER_MS sets the provider delay (default 1200, about one Composio
 * Google Calendar list call), RUNS the timed reads per scenario (default 20).
 * It prints p50/p95 per scenario, the SQL statements per read, and any
 * statement that locks or writes a row.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "pg";

const [workspaceId, userId] = process.argv.slice(2);
if (!workspaceId || !userId) {
  throw new Error("Usage: bench-workspace-calendar.mts <workspaceId> <userId>");
}
const PROVIDER_MS = Number(process.env.PROVIDER_MS ?? 1200);
const RUNS = Number(process.env.RUNS ?? 20);

// A stand-in for Composio that answers every tool call after PROVIDER_MS.
let providerCalls = 0;
const provider = createServer((request, response) => {
  providerCalls++;
  request.resume();
  setTimeout(() => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ successful: true, data: { items: [] } }));
  }, PROVIDER_MS);
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const { port } = provider.address() as AddressInfo;
process.env.COMPOSIO_API_BASE_URL = `http://127.0.0.1:${port}`;
process.env.COMPOSIO_API_KEY = "bench";

const statements: string[] = [];
const durations = new Map<string, number[]>();
const query = Client.prototype.query;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  const [first] = args as [unknown];
  const text =
    typeof first === "string"
      ? first
      : ((first as { text?: string } | undefined)?.text ?? "");
  statements.push(text);
  const started = performance.now();
  const record = () => {
    const key = text.replace(/\s+/g, " ").slice(0, 140);
    durations.set(key, [
      ...(durations.get(key) ?? []),
      performance.now() - started,
    ]);
  };
  const last = args.at(-1);
  if (typeof last === "function") {
    args[args.length - 1] = (...results: unknown[]) => {
      record();
      return (last as (...a: unknown[]) => unknown)(...results);
    };
  }
  const result = (query as (...a: unknown[]) => unknown).apply(this, args);
  if (result instanceof Promise) void result.then(record, () => {});
  return result;
} as never;

const { readWorkspaceCalendar, parseWorkspaceCalendarQuery } = await import(
  "@/routes/v1/workspaces/calendar/read"
);
const { connectedCalendarEvents } = await import(
  "@/services/connected-calendar-events"
);
const { buildHumanTaskVisibilitySql, buildHumanTaskVisibilityWhere } =
  await import("@/helpers/task-visibility");
const { CALENDAR_TYPES } = await import("@/schemas/workspace-calendar.schema");

const DAY = 24 * 60 * 60 * 1000;
const start = new Date();
start.setUTCHours(0, 0, 0, 0);

function read(days: number, offsetDays = 0) {
  const from = new Date(start.getTime() + offsetDays * DAY);
  const to = new Date(from.getTime() + days * DAY);
  return readWorkspaceCalendar(
    workspaceId,
    userId,
    parseWorkspaceCalendarQuery({
      from: from.toISOString(),
      to: to.toISOString(),
      types: [...CALENDAR_TYPES],
      timeZone: "Europe/Berlin",
      collapse: days > 7 ? "day" : undefined,
      limit: 3000,
    } as never),
    {
      access: {
        taskSql: buildHumanTaskVisibilitySql(userId),
        scheduleReader: { kind: "user", userId },
        task: buildHumanTaskVisibilityWhere(userId),
      },
    },
  );
}

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

async function scenario(
  name: string,
  run: (index: number) => Promise<void>,
  /** Untimed, after each read. */
  between?: () => Promise<void>,
) {
  const times: number[] = [];
  statements.length = 0;
  durations.clear();
  providerCalls = 0;
  for (let index = 0; index < RUNS; index++) {
    const started = performance.now();
    await run(index);
    times.push(performance.now() - started);
    await between?.();
  }
  const locking = statements.filter((text) =>
    /\bFOR (NO KEY )?UPDATE\b|\bFOR (KEY )?SHARE\b|^\s*(UPDATE|INSERT|DELETE)\b/i.test(
      text,
    ),
  );
  console.log(
    `${name}: p50 ${percentile(times, 0.5).toFixed(0)} ms, p95 ${percentile(times, 0.95).toFixed(0)} ms, ` +
      `${(statements.length / RUNS).toFixed(1)} statements/read, ` +
      `${(providerCalls / RUNS).toFixed(1)} provider calls/read, ` +
      `${locking.length} locking or writing statements`,
  );
  for (const text of new Set(locking)) {
    console.log(`  ${text.replace(/\s+/g, " ").slice(0, 160)}`);
  }
  if (process.env.TOP) {
    const slowest = [...durations]
      .map(([text, ms]) => ({ text, p50: percentile(ms, 0.5), n: ms.length }))
      .sort((a, b) => b.p50 - a.p50)
      .slice(0, Number(process.env.TOP));
    for (const { text, p50, n } of slowest) {
      console.log(`  ${p50.toFixed(0)} ms x${n}: ${text}`);
    }
  }
}

const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4);
await read(7); // warm the pool and the Prisma clients
await read(42);
await scenario("month, cache warm (same range again)", async () => {
  await read(42);
});
await scenario(`month, cache warm, ${CONCURRENCY} opens at once`, async () => {
  await Promise.all(Array.from({ length: CONCURRENCY }, () => read(42)));
});
await scenario("week, cache warm (same range again)", async () => {
  await read(7);
});
// A Calendar kept open re-reads on focus and on every invalidation; the
// clock moves a minute between reads so the five-minute cache can expire.
const realNow = Date.now;
let skewMs = 0;
Date.now = () => realNow() + skewMs;
await scenario(
  "week kept open, re-read every minute",
  async () => {
    skewMs += 60 * 1000;
    await read(7);
  },
  // Let a background refresh, when one started, land before the next read.
  () => sleep(PROVIDER_MS + 100),
);
await scenario(
  "week re-read an hour later (copy expired)",
  async () => {
    skewMs += 60 * 60 * 1000;
    await read(7);
  },
  () => sleep(PROVIDER_MS + 100),
);
Date.now = realNow;
await scenario("week, every read a new range (cache miss)", async (index) => {
  connectedCalendarEvents.forget();
  await read(7, index % 7);
});
await scenario("month, every read a new range (cache miss)", async (index) => {
  connectedCalendarEvents.forget();
  await read(42, index % 2);
});
process.exit(0);
