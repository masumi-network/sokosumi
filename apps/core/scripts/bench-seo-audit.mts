/**
 * Times GET /v1/seo/audits/{id} (its handler, response
 * validation and JSON) against the database in `.env`. From apps/core:
 *
 * pnpm exec tsx --env-file=.env scripts/bench-seo-audit.mts [auditId userId workspaceId]
 *
 * Without arguments it seeds a synthetic audit sized like the slowest one in
 * production (10 pages, 24 analyses, 14 full audits of about 430 KB, 3 page checks)
 * and refuses any database that is not local and named `*_bench`
 * (`assertDisposableBenchDatabase`, which reads the connection as pg does).
 * Create one with `createdb sokosumi_bench` and `pnpm --filter
 * @sokosumi/database prisma:apply-baselines <url>`. RUNS sets the timed
 * reads (default 20), TOP prints the slowest statements, PROFILE=<file>
 * writes a CPU profile, OUT=<file> the response body. Pass the ids a seeded
 * run prints to read the same audit again.
 */

import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";

import { Client } from "pg";

const RUNS = Number(process.env.RUNS ?? 20);

interface Statement {
  text: string;
  start: number;
  end: number;
  bytes: number;
}
let log: Statement[] = [];
const query = Client.prototype.query;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  const [first] = args as [unknown];
  const entry: Statement = {
    text:
      typeof first === "string"
        ? first
        : ((first as { text?: string } | undefined)?.text ?? ""),
    start: performance.now(),
    end: 0,
    bytes: 0,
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

const [argAudit, argUser, argWorkspace] = process.argv.slice(2);
const seeding = !(argAudit && argUser && argWorkspace);
// Before any client exists: the connection Prisma opens is the one checked.
if (seeding) {
  const { assertDisposableBenchDatabase } = await import(
    "@/test/disposable-database"
  );
  const { getEnv } = await import("@/config/env");
  assertDisposableBenchDatabase(getEnv().DATABASE_URL);
}

const { default: prisma } = await import("@/lib/db/prisma");
const { OpenAPIHonoWithAuth } = await import("@/lib/hono");
const { preAuthenticatedRequests } = await import("@/middleware/auth");
const { testNetworkScope } = await import("@/test-fixtures/network-scope");
const { createSeoWorkspaceRouter } = await import(
  "@/routes/v1/projects/[id]/seo"
);
const { default: report } = await import(
  "@/test-fixtures/cmo-seo-audit-report.json",
  { with: { type: "json" } }
);

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

async function seed() {
  const userId = randomUUID();
  const workspaceId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "SEO bench owner",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspace: { create: { id: workspaceId } },
    },
  });
  const audit = await prisma.seoAudit.create({
    data: { workspaceId, createdById: userId, name: "SEO bench audit" },
  });
  const urls = Array.from(
    { length: 10 },
    (_, index) => `https://example.test/page-${index}`,
  );
  await prisma.projectSeoPage.createMany({
    data: urls.map((url, index) => ({
      auditId: audit.id,
      url,
      relationship: index ? "related" : "primary",
    })),
  });
  const pages = await prisma.projectSeoPage.findMany({
    where: { auditId: audit.id },
    select: { id: true },
  });
  const pageIds = pages.map((page) => page.id);
  const checkTasks: string[] = [];
  for (let index = 0; index < 24; index++) {
    const task = await prisma.task.create({
      data: {
        name: `SEO bench check ${index}`,
        workspaceId,
        ownerId: userId,
        status: "COMPLETED",
      },
    });
    checkTasks.push(task.id);
    await prisma.projectSeoAnalysis.createMany({
      data: {
        auditId: audit.id,
        kind: "audit_full",
        requestedBy: userId,
        taskId: task.id,
        idempotencyKey: randomUUID(),
        requestHash: randomUUID(),
        pageIds,
        request: { pageIds, padding: "x".repeat(2400) },
      },
    });
  }
  // Production's slow audit: 14 full audits of about 430 KB (keywords,
  // checks and findings for every page) and 3 page checks of about 50 KB.
  const site = new URL(report.pageUrls[0]).origin;
  const onPage = <T extends { pageUrl: string }>(items: T[], url: string) =>
    items.map((item) => ({
      ...item,
      // The report's root URL ends in a slash; a selected page does not.
      pageUrl: item.pageUrl.replace(site, url).replace(/\/$/, ""),
    }));
  const full = (url: string) => url.replace(/\/page-\d+$/, "");
  for (let index = 0; index < 17; index++) {
    const observedAt = new Date(Date.now() - index * 86_400_000);
    const kind = index % 6 === 5 ? "page_check" : "audit_full";
    const covered = kind === "audit_full" ? urls : urls.slice(0, 1);
    const row = await prisma.projectSeoObservation.create({
      data: {
        auditId: audit.id,
        kind,
        source: "seo_coworker",
        sourceKey: `bench:${randomUUID()}`,
        // Production's audits come from Tasks: the index and site evidence reads parse those.
        sourceTaskId: checkTasks[index],
        pageIds: kind === "audit_full" ? pageIds : pageIds.slice(0, 1),
        artifactHash: randomUUID(),
        payload: {
          ...report,
          kind,
          pageUrls: covered,
          observedAt: observedAt.toISOString(),
          checks: covered.flatMap((url) => onPage(report.checks, url)),
          findings: covered.flatMap((url) => onPage(report.findings, url)),
          // In scope, so each read verifies the actions that have a Task.
          actions: onPage(report.actions, urls[0]),
          keywords:
            kind === "audit_full"
              ? covered.flatMap((url, page) =>
                  Array.from({ length: 3 }, (_, copy) =>
                    onPage(report.keywords, full(url)).map((item) => ({
                      ...item,
                      pageUrl: url,
                      keyword: `${item.keyword} ${page} ${copy}`,
                    })),
                  ).flat(),
                )
              : [],
        },
        observedAt,
      },
    });
    // Every action of an older full audit has a Task completed an hour later.
    if (kind === "audit_full" && index > 0)
      for (const action of report.actions) {
        const task = await prisma.task.create({
          data: {
            name: `SEO bench fix ${index} ${action.id}`,
            workspaceId,
            ownerId: userId,
            status: "COMPLETED",
            events: {
              create: {
                status: "COMPLETED",
                createdAt: new Date(observedAt.getTime() + 3_600_000),
              },
            },
          },
        });
        await prisma.projectSeoActionTask.create({
          data: {
            auditId: audit.id,
            observationId: row.id,
            actionId: action.id,
            taskId: task.id,
            idempotencyKey: randomUUID(),
          },
        });
      }
  }
  // 52 Search Console syncs: 4 daily metrics, 50 query rows, 49 tracked
  // keywords, 25 countries and 5 index verdicts, about 26 KB each.
  const day = (offset: number) =>
    new Date(Date.UTC(2026, 11, 15) - offset * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const series = (days: number, end: number) =>
    Array.from({ length: days }, (_, index) => day(end + days - 1 - index));
  for (let index = 0; index < 52; index++) {
    const end = index * 2;
    const dates = series(90, end);
    const keyword = (number: number) => ({
      keyword: `bench keyword ${number}`,
      countryCode: "DE",
      points: series(3, end).map((date) => ({
        date,
        clicks: number % 4,
        impressions: 20 + number,
        position: 4 + (number % 9),
      })),
    });
    const observedAt = new Date(Date.parse(day(end)) + 43_200_000);
    await prisma.projectSeoObservation.createMany({
      data: {
        auditId: audit.id,
        kind: "metrics",
        source: "search_console",
        sourceKey: `bench:${randomUUID()}`,
        ownerId: userId,
        visibility: "PRIVATE",
        pageIds,
        artifactHash: randomUUID(),
        observedAt,
        payload: {
          provider: "search_console",
          propertyId: "sc-domain:example.test",
          pageUrls: urls,
          channel: "organic",
          from: dates[0],
          to: dates.at(-1),
          timeZone: "America/Los_Angeles",
          observedAt: observedAt.toISOString(),
          collectedAt: observedAt.toISOString(),
          coverage: "complete",
          notes: [],
          metrics: ["clicks", "impressions", "ctr", "position"].map(
            (key, metric) => ({
              key,
              label: key,
              unit: ["count", "count", "ratio", "position"][metric],
              value: 10 + metric,
              points: dates.map((date, point) => ({
                date,
                value: metric === 2 ? 0.05 : 3 + ((point * 7) % 40),
              })),
            }),
          ),
          queries: {
            rowLimit: 250,
            truncated: false,
            rows: Array.from({ length: 50 }, (_, row) => ({
              query: `bench query ${row}`,
              pageUrl: urls[row % urls.length],
              clicks: row % 5,
              impressions: 40 + row,
              ctr: 0.05,
              averagePosition: 3 + (row % 20),
            })),
          },
          keywordSeries: {
            rowLimit: 10_000,
            truncated: false,
            keywords: Array.from({ length: 25 }, (_, number) =>
              keyword(number),
            ),
          },
          keywordSeriesMore: Array.from({ length: 24 }, (_, number) =>
            keyword(25 + number),
          ),
          countries: {
            rowLimit: 250,
            truncated: false,
            rows: Array.from({ length: 25 }, (_, row) => ({
              key: String.fromCharCode(65 + (row % 26), 65 + ((row * 7) % 26)),
              clicks: row,
              impressions: 50 + row,
              ctr: 0.04,
              averagePosition: 5,
            })),
          },
          indexedPages: urls.slice(0, 5).map((pageUrl) => ({
            pageUrl,
            verdict: "PASS",
            coverageState: "Submitted and indexed",
            robotsTxtState: "ALLOWED",
            lastCrawlTime: observedAt.toISOString(),
            googleCanonical: pageUrl,
            userCanonical: pageUrl,
          })),
          inspectionCache: {
            key: "a".repeat(64),
            readUrls: urls.slice(0, 5),
            checkedAt: Object.fromEntries(
              urls.slice(0, 5).map((url) => [url, observedAt.toISOString()]),
            ),
          },
        },
      },
    });
  }
  console.log(`seeded: ${audit.id} ${userId} ${workspaceId}`);
  return { auditId: audit.id, userId, workspaceId };
}

const target = seeding
  ? await seed()
  : { auditId: argAudit, userId: argUser, workspaceId: argWorkspace };

const app = new OpenAPIHonoWithAuth();
app.use("*", async (c, next) => {
  c.set("requestId", "seo-audit-bench");
  c.set("isAuthenticated", true);
  c.set("networkScope", testNetworkScope());
  c.set("authContext", {
    actor: "user",
    userId: target.userId,
    organizationId: null,
    role: "user",
  });
  c.set("workspaceContext", {
    workspaceId: target.workspaceId,
    userId: target.userId,
    organizationId: null,
  });
  await next();
});
app.onError((error, c) => c.json({ error: String(error) }, 500));
// The audit read itself, without the session lookup every route shares.
app.route("/seo/audits/:id", createSeoWorkspaceRouter("audit"));

const read = async () => {
  const request = new Request(`http://localhost/seo/audits/${target.auditId}`);
  preAuthenticatedRequests.set(request, {
    isAuthenticated: true,
    authContext: {
      actor: "user",
      userId: target.userId,
      organizationId: null,
      role: "user",
    },
  } as never);
  const response = await app.request(request);
  const body = await response.text();
  if (response.status !== 200)
    throw new Error(`${response.status}: ${body.slice(0, 500)}`);
  return body;
};

// OUT=<file> keeps one response body, to compare two versions of the read.
const first = await read(); // warm the pool, the Prisma clients and the schemas
if (process.env.OUT) await writeFile(process.env.OUT, first);
const times: number[] = [];
const cpu: number[] = [];
const counts: number[] = [];
let bytes = 0;
const durations = new Map<string, { ms: number[]; bytes: number }>();
const session = process.env.PROFILE ? new Session() : null;
if (session) {
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.start");
}
for (let index = 0; index < RUNS; index++) {
  log = [];
  const started = performance.now();
  const cpuStarted = process.cpuUsage();
  bytes = (await read()).length;
  times.push(performance.now() - started);
  const used = process.cpuUsage(cpuStarted);
  cpu.push((used.user + used.system) / 1000);
  counts.push(log.length);
  // Any statement that is not a read, on the last read (should be none).
  if (index === RUNS - 1)
    for (const { text } of log)
      if (
        !/^\s*(SELECT|WITH|BEGIN|COMMIT|SET TRANSACTION|SHOW|DEALLOCATE)\b/i.test(
          text,
        )
      )
        console.log(`  WRITE? ${text.replace(/\s+/g, " ").slice(0, 200)}`);
  // BIG=1 lists each statement over 100 KiB on the last read.
  if (process.env.BIG && index === RUNS - 1)
    for (const { text, bytes: size } of log)
      if (size > 102_400)
        console.log(
          `  ${(size / 1024).toFixed(0)} KiB: ${text.replace(/\s+/g, " ").slice(0, 400)}`,
        );
  for (const statement of log) {
    const key = statement.text.replace(/\s+/g, " ").slice(0, 140);
    const entry = durations.get(key) ?? { ms: [], bytes: 0 };
    entry.ms.push(statement.end - statement.start);
    entry.bytes += statement.bytes / RUNS;
    durations.set(key, entry);
  }
}
if (session && process.env.PROFILE) {
  const { profile } = await session.post("Profiler.stop");
  await writeFile(process.env.PROFILE, JSON.stringify(profile));
  session.disconnect();
  // Milliseconds per read spent in each Core function and below it: names only, no data.
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map<number, number>();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parents.set(child, node.id);
  const inclusive = new Map<string, number>();
  for (const [index, sample] of (profile.samples ?? []).entries()) {
    const seen = new Set<string>();
    for (let id: number | undefined = sample; id; id = parents.get(id)) {
      const { functionName, url, lineNumber } = nodes.get(id)!.callFrame;
      if (!url.includes("/src/")) continue;
      const name = `${functionName || "(anonymous)"} ${url.replace(/.*\/src\//, "")}:${lineNumber + 1}`;
      if (seen.has(name)) continue;
      seen.add(name);
      inclusive.set(
        name,
        (inclusive.get(name) ?? 0) + (profile.timeDeltas?.[index] ?? 0),
      );
    }
  }
  for (const [name, us] of [...inclusive]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40))
    console.log(`  ${(us / 1000 / RUNS).toFixed(1).padStart(7)} ms ${name}`);
}
const rowBytes = [...durations.values()].reduce((sum, d) => sum + d.bytes, 0);
console.log(
  `${target.auditId}: p50 ${percentile(times, 0.5).toFixed(0)} ms, p95 ${percentile(times, 0.95).toFixed(0)} ms, ` +
    `${percentile(counts, 0.5)} statements/read, ${(rowBytes / 1024).toFixed(0)} KiB rows/read, ` +
    `CPU p50 ${percentile(cpu, 0.5).toFixed(0)} ms, ${(bytes / 1024).toFixed(0)} KiB response`,
);
if (process.env.TOP) {
  const slowest = [...durations]
    .map(([text, d]) => ({
      text,
      p50: percentile(d.ms, 0.5),
      kib: d.bytes / 1024,
    }))
    .sort((a, b) => b.p50 - a.p50)
    .slice(0, Number(process.env.TOP));
  for (const { text, p50, kib } of slowest)
    console.log(`  ${p50.toFixed(0)} ms ${kib.toFixed(0)} KiB: ${text}`);
}
process.exit(0);
