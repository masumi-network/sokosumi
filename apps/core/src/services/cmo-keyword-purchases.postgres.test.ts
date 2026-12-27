/**
 * Keyword searches cost provider money. `reserveKeywordRun` holds the
 * Project's row, so on a real PostgreSQL two requests must never both buy the
 * same search or the day's last one.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-keyword-purchases.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import prisma from "@/lib/db/prisma";
import { backendPid, untilAllWaitOn } from "@/test/lock-wait";
import { CmoConflictError } from "./cmo-cuso.service";
import {
  beginKeywordCharge,
  CMO_KEYWORD_SEARCHES_PER_DAY,
  closeKeywordCharge,
  keywordRunTotals,
  keywordSearchesLeft,
  reserveKeywordRun,
} from "./cmo-keyword-purchases";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const projectId = randomUUID();
const NOW = new Date("2026-11-12T12:00:00.000Z");
const DAY = 86_400_000;

const reserve = (key: string) =>
  reserveKeywordRun(projectId, key, NOW, DAY, () => true);

const PROJECT_LOCK =
  /^\s*SELECT "id" FROM \S*"project"\s+WHERE "id" = \$1::uuid\s+FOR UPDATE\s*$/;

/** Both requests wait on the Project's row, then run one after the other. */
async function together(...keys: string[]) {
  let results:
    | Promise<PromiseSettledResult<Awaited<ReturnType<typeof reserve>>>[]>
    | undefined;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM ${sharedTable("project")} WHERE "id" = ${projectId}::uuid FOR UPDATE`;
      results = Promise.allSettled(keys.map(reserve));
      await untilAllWaitOn(await backendPid(tx), PROJECT_LOCK, keys.length);
    },
    { timeout: 20_000 },
  );
  return (await results) ?? [];
}

const runs = () =>
  prisma.projectSeoResearch.count({
    where: { projectId, kind: "keyword_research_run" },
  });

describe.skipIf(!enabled)("keyword purchases", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Keyword fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: {
          create: {
            projects: { create: { id: projectId, name: "Keyword fixture" } },
          },
        },
      },
    });
  });

  beforeEach(async () => {
    await prisma.projectSeoResearch.deleteMany({ where: { projectId } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it.each([
    ["the same search", 0, ["shoes", "shoes"]],
    [
      "the day's last search",
      CMO_KEYWORD_SEARCHES_PER_DAY - 1,
      ["shoes", "hats"],
    ],
  ])("sells %s to one of two requests", async (_name, bought, keys) => {
    await prisma.projectSeoResearch.createMany({
      data: Array.from({ length: bought }, (_, index) => ({
        projectId,
        kind: "keyword_ideas",
        key: `earlier-${index}`,
        payload: {},
        observedAt: NOW,
      })),
    });

    const results = await together(...keys);

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      results.find((result) => result.status === "rejected"),
    ).toMatchObject({ reason: expect.any(CmoConflictError) });
    expect(await runs()).toBe(1);
  });

  it("answers a cached search without a purchase", async () => {
    await prisma.projectSeoResearch.create({
      data: {
        projectId,
        kind: "keyword_ideas",
        key: "shoes",
        payload: { ideas: [] },
        observedAt: NOW,
      },
    });
    expect(await reserve("shoes")).toEqual({
      cached: { payload: { ideas: [] }, observedAt: NOW },
    });
    expect(await runs()).toBe(0);
    expect(await keywordSearchesLeft(projectId, NOW)).toBe(
      CMO_KEYWORD_SEARCHES_PER_DAY - 1,
    );
  });

  it("adds up the receipts and has no total while one is open", async () => {
    const run = await reserve("shoes");
    if (!run.runId) throw new Error("Expected a new run");
    const first = await beginKeywordCharge(projectId, run.runId, "ideas", NOW);
    const second = await beginKeywordCharge(projectId, run.runId, "model", NOW);
    await closeKeywordCharge(first.id, "ideas", "ok", 0.1, "ref");
    expect(await keywordRunTotals(projectId, run.runId)).toEqual({
      knownUsd: 0.1,
      totalUsd: null,
    });
    await closeKeywordCharge(second.id, "model", "failed", 0.2, null);
    expect(await keywordRunTotals(projectId, run.runId)).toEqual({
      knownUsd: 0.3,
      totalUsd: 0.3,
    });
  });
});
