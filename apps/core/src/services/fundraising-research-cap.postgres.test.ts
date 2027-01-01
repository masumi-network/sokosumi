/**
 * The monthly research cap against a real database: parallel searches, and
 * what a failed one leaves counted. Exa is always a stub.
 */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/config/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/config/env")>();
  return {
    ...original,
    getEnv: () => ({
      ...original.getEnv(),
      EXA_API_KEY: "exa-stub",
      FUNDRAISING_EXA_MONTHLY_CAP_USD: 25,
    }),
  };
});

import prisma from "@/lib/db/prisma";
import {
  type ExaAgentRunResult,
  ExaNotStartedError,
  ExaRunFailedError,
  runExaAgent,
} from "@/lib/exa-agent";
import { ExaUnavailableError } from "@/lib/soko-bot/exa";
import {
  createContactList,
  updateContactListMembers,
} from "./contact-lists.service";
import { inContactTransaction, upsertContact } from "./contacts.service";
import type { FundraisingActor } from "./fundraising.service";
import { researchPortfolio } from "./fundraising-paths.service";
import { findInvestors } from "./fundraising-research.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const organizationId = randomUUID();
const workspaceId = randomUUID();
const actor: FundraisingActor = {
  workspaceId,
  userId,
  sokoBotId: null,
  organizationId,
};
const search = { brief: "Seed investors in Europe", size: 10 as const };

const answer = (costUsd: number): ExaAgentRunResult => ({
  runId: "stub",
  structured: null,
  text: null,
  costUsd,
  citations: [],
});

async function spentUsd() {
  const sum = await prisma.contactPeopleSearch.aggregate({
    where: { workspaceId },
    _sum: { costUsdMicros: true },
  });
  return (sum._sum.costUsdMicros ?? 0) / 1_000_000;
}

async function spend(usd: number, createdAt?: Date) {
  await prisma.contactPeopleSearch.create({
    data: {
      workspaceId,
      query: "earlier",
      requested: 1,
      found: 0,
      costUsdMicros: usd * 1_000_000,
      createdByUserId: userId,
      ...(createdAt && { createdAt }),
    },
  });
}

describe.runIf(enabled)("the research cap on PostgreSQL", () => {
  let contactId: string;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Cap",
        email: `research-cap-${userId}@sokosumi.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Research cap",
        slug: `research-cap-${organizationId}`,
      },
    });
    await prisma.member.create({ data: { userId, organizationId } });
    await prisma.workspace.create({
      data: { id: workspaceId, organizationId },
    });
    const list = await inContactTransaction((tx) =>
      createContactList(tx, actor, { name: "Investors", color: "blue" }),
    );
    const contact = await inContactTransaction((tx) =>
      upsertContact(tx, actor, {
        name: "Ann",
        organization: "Ann Capital",
        channels: [],
        upsert: false,
      }),
    );
    contactId = contact.contact.id;
    await inContactTransaction((tx) =>
      updateContactListMembers(tx, actor, list.id, {
        add: [contactId],
        remove: [],
      }),
    );
  });

  beforeEach(async () => {
    await prisma.contactPeopleSearch.deleteMany({ where: { workspaceId } });
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("runs only what fits when searches of both kinds arrive together", async () => {
    await spend(24.5);
    const run = vi.fn(async (input: { effort: string }) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return answer(input.effort === "high" ? 0.5 : 0.1);
    });

    const results = await Promise.allSettled([
      ...Array.from({ length: 5 }, () => findInvestors(actor, search, { run })),
      ...Array.from({ length: 10 }, () =>
        researchPortfolio(actor, contactId, { run }),
      ),
    ]);

    expect(await spentUsd()).toBeLessThanOrEqual(25);
    const ran = results.filter((r) => r.status === "fulfilled").length;
    expect(run).toHaveBeenCalledTimes(ran);
    expect(ran).toBeGreaterThanOrEqual(1);
    for (const result of results)
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({ status: 422 });
  });

  it("lets one of ten parallel searches take the last $0.50", async () => {
    await spend(24.5);
    const run = vi.fn(async () => answer(0.5));

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => findInvestors(actor, search, { run })),
    );

    expect(run).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await spentUsd()).toBe(25);
  });

  it.each([
    ["no run started", new ExaNotStartedError("refused"), 0],
    ["the run cost nothing", new ExaRunFailedError("failed", 0), 0],
    ["the run says its cost", new ExaRunFailedError("failed", 0.2), 0.2],
    ["a failed run says no cost", new ExaRunFailedError("failed", null), 0.5],
    ["the outcome is unknown", new ExaUnavailableError("took too long"), 0.5],
    ["the request broke off", new Error("socket closed"), 0.5],
  ])("when %s, counts what may have been billed", async (_, error, counted) => {
    const run = vi.fn().mockRejectedValue(error);

    await expect(findInvestors(actor, search, { run })).rejects.toThrow();

    expect(await spentUsd()).toBe(counted);
  });

  it.each([
    ["a completed run has no cost", 200, { id: "r", status: "completed" }],
    ["the start request gets a 504", 504, {}],
  ])("keeps the price when %s", async (_, status, body) => {
    await spend(24.5);
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify(body), { status }),
    );
    const deps = {
      run: (input: Parameters<typeof runExaAgent>[0]) =>
        runExaAgent(input, { fetchImpl }),
    };

    await findInvestors(actor, search, deps).catch(() => {});
    await expect(findInvestors(actor, search, deps)).rejects.toMatchObject({
      status: 422,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await spentUsd()).toBe(25);
  });

  it("releases the price when the start request gets a 503", async () => {
    await spend(24.5);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 503 }));
    const deps = {
      run: (input: Parameters<typeof runExaAgent>[0]) =>
        runExaAgent(input, { fetchImpl }),
    };

    await expect(findInvestors(actor, search, deps)).rejects.toThrow();
    expect(await spentUsd()).toBe(24.5);
    await expect(findInvestors(actor, search, deps)).rejects.toMatchObject({
      status: 503,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("records a search that waited across month end in the new month", async () => {
    const newMonth = new Date("2031-02-01T00:00:01.000Z");
    await spend(24.5, newMonth);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2031-01-31T23:59:59.000Z"));
      let waiting: ReturnType<typeof findInvestors> | undefined;
      const run = vi.fn(async () => answer(0.5));
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fundraising-research:${workspaceId}`}::TEXT, 0))`;
        waiting = findInvestors(actor, search, { run });
        waiting.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 200));
        vi.setSystemTime(newMonth);
      });

      await waiting;
      await expect(findInvestors(actor, search, { run })).rejects.toMatchObject(
        { status: 422 },
      );
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
