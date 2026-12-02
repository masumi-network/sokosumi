import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

// `ensureEvalLanes` reuses eval lane 1 when an earlier file made it in this
// worker's database, so this file's outcome depended on what ran before it. A
// copy of the migrated template, made before any Core module opens a pool,
// holds no lane: the file makes the lane itself every time.
const laneDatabase = await vi.hoisted(async () => {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (
    process.env.RUN_DATABASE_INTEGRATION_TESTS !== "true" ||
    !source?.startsWith("postgres")
  )
    return undefined;
  const { copyPostgresTestDatabase } = await import(
    "@/test/postgres-database-copy"
  );
  const copy = await copyPostgresTestDatabase(source, "eval_lane_test");
  vi.stubEnv("DATABASE_URL", copy.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
  return copy;
});
const pools = vi.hoisted(() => [] as Pool[]);

// The lanes are real; only the model, the credits and outside calls are not.
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: vi.fn(),
    attachDatabasePool: (pool: Pool) => {
      pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/lib/credits/balance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/credits/balance")>()),
  getCredits: vi.fn(async () => 1_000_000),
}));
vi.mock("@/services/soko-bot-version.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/soko-bot-version.service")
  >()),
  getDefaultSokoBotVersionId: vi.fn(async () => "v33"),
  isRunnableSokoBotVersionId: vi.fn(async () => true),
  resolveSokoBotVersion: vi.fn(async (id: string) => ({
    id,
    model: `model-of-${id}`,
  })),
}));
vi.mock("@/services/soko-bot-turns-sync.service", () => ({
  sokoBotTurnsSyncService: { syncActiveTurns: vi.fn(async () => undefined) },
}));
vi.mock("@/services/evals/eval-case-runner", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/evals/eval-case-runner")
  >()),
  startEvalCase: vi.fn(async () => ({
    kind: "started",
    turnId: null,
    state: { started: true },
  })),
  pollEvalCase: vi.fn(async () => ({ kind: "waiting" })),
}));

import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { pollEvalCase, startEvalCase } from "@/services/evals/eval-case-runner";
import {
  getEvalLane,
  pauseEvalLanes,
} from "@/services/evals/eval-lanes.service";
import { createEvalRun } from "@/services/evals/eval-runs.service";
import { withFixtureSchemas } from "@/test/split-layout";
import mount from "./post";

const CASE = "ambiguous-request";
const originalVercelEnv = process.env.VERCEL_ENV;

async function tick(): Promise<{ runId: string | null; completed: boolean }> {
  const app = new OpenAPIHonoWithAuth();
  mount(app);
  const response = await app.request("/tick", { method: "POST" });
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.data;
}

async function runState(runId: string) {
  const run = await prisma.evalRun.findUniqueOrThrow({
    where: { id: runId },
    include: { results: true },
  });
  return {
    status: run.status,
    results: run.results.map((result) => result.status),
  };
}

describe.skipIf(!enabled)(
  "POST /admin/evals/tick on the database's lanes",
  () => {
    beforeAll(async () => {
      // Whatever ran before this file in the worker, its database holds no lane.
      expect(
        await prisma.organization.count({
          where: { slug: "sokosumi-evals-1" },
        }),
      ).toBe(0);
    });

    beforeEach(async () => {
      await prisma.evalRun.deleteMany({});
    });

    // Not `unstubAllEnvs`: that would also give back the lane database's URLs.
    afterEach(() => {
      vi.stubEnv("VERCEL_ENV", originalVercelEnv);
    });

    afterAll(async () => {
      try {
        await prisma.evalRun.deleteMany({});
        await prisma.$disconnect();
        await Promise.all(pools.map((pool) => pool.end()));
      } finally {
        vi.unstubAllEnvs();
        await laneDatabase?.drop();
      }
    });

    it("waits while another environment's run holds the lanes: its bot and turn stay as they are", async () => {
      vi.stubEnv("VERCEL_ENV", "");
      const first = await createEvalRun({ trigger: "MANUAL", caseIds: [CASE] });
      expect(first.environment).toBe("local");
      expect((await tick()).runId).toBe(first.id);
      const lane = await getEvalLane(1);
      // The case's turn, still running on the lane's bot.
      const turn = await withFixtureSchemas((tx) =>
        tx.sokoBotTurn.create({
          data: {
            sokoBotId: lane.sokoBotId,
            requestedByUserId: lane.userId,
            workspaceId: lane.workspaceId,
            source: "CHAT",
            status: "RUNNING",
            clientTurnId: randomUUID(),
            userMessage: "Lane turn",
            capabilityNames: [],
            deadlineAt: new Date(Date.now() + 600_000),
          },
        }),
      );
      try {
        vi.stubEnv("VERCEL_ENV", "preview");
        const second = await createEvalRun({
          trigger: "MANUAL",
          caseIds: [CASE],
          sokoBotVersionId: "v-under-test",
        });
        expect(second.environment).toBe("preview");
        vi.mocked(startEvalCase).mockClear();
        vi.mocked(pollEvalCase).mockClear();

        const ticked = await tick();

        const [bot, laneTurn] = await withFixtureSchemas(async (tx) => [
          await tx.sokoBot.findUniqueOrThrow({ where: { id: lane.sokoBotId } }),
          await tx.sokoBotTurn.findUniqueOrThrow({ where: { id: turn.id } }),
        ]);
        expect(bot.versionId).toBe("v33");
        expect(laneTurn).toMatchObject({ status: "RUNNING", errorKind: null });
        expect(ticked).toMatchObject({ runId: null, completed: false });
        expect(await runState(second.id)).toEqual({
          status: "QUEUED",
          results: ["PENDING"],
        });
        expect(await runState(first.id)).toEqual({
          status: "RUNNING",
          results: ["RUNNING"],
        });
        expect(startEvalCase).not.toHaveBeenCalled();
        expect(pollEvalCase).not.toHaveBeenCalled();
      } finally {
        await withFixtureSchemas((tx) =>
          tx.sokoBotTurn.delete({ where: { id: turn.id } }),
        );
        // Preparing the lane unpaused its Cuso; a finished run pauses both
        // bots, and later files on this database expect that.
        await pauseEvalLanes(1);
      }
    });
  },
);
