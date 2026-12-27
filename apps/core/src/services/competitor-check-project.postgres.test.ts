import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";

const readers = vi.hoisted(() => ({
  readCompetitorPage: vi.fn(),
  searchExa: vi.fn(),
  startCmoTurn: vi.fn(),
  /** Runs once, inside a bot's charge, after its daily limit was read. */
  afterLimitRead: null as (() => Promise<void>) | null,
}));
vi.mock("@/config/env", async (original) => {
  const actual = await original<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      EXA_API_KEY: "test-key",
      META_AD_LIBRARY_ACCESS_TOKEN: undefined,
    }),
  };
});
vi.mock("@/lib/competitors/page-read", async (original) => ({
  ...(await original<typeof import("@/lib/competitors/page-read")>()),
  readCompetitorPage: readers.readCompetitorPage,
  discoverCompetitorFromHomepage: vi.fn(async () => ({})),
}));
vi.mock("@/lib/soko-bot/exa", () => ({ searchExa: readers.searchExa }));
vi.mock("@/lib/soko-bot/daily-credit-cap", async (original) => {
  const actual =
    await original<typeof import("@/lib/soko-bot/daily-credit-cap")>();
  return {
    ...actual,
    dailyCreditCapRefusal: async (
      ...args: Parameters<typeof actual.dailyCreditCapRefusal>
    ) => {
      const refusal = await actual.dailyCreditCapRefusal(...args);
      const run = readers.afterLimitRead;
      readers.afterLimitRead = null;
      await run?.();
      return refusal;
    },
  };
});
vi.mock("@/lib/competitors/model", () => ({ askCompetitorModel: vi.fn() }));
vi.mock("@/helpers/cuso-low-credit-notification", () => ({
  notifyCusoLowCreditsAfterCharge: vi.fn(),
}));
vi.mock("@/services/cmo-cuso.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-cuso.service")>()),
  cmoRunnerUserId: vi.fn(async () => "runner"),
  startCmoTurn: readers.startCmoTurn,
}));

import { creditBucketRepository } from "@sokosumi/database/repositories";
import { sharedTable } from "@sokosumi/database/sql-tables";

import { COMPETITOR_CHECK_CREDITS } from "@/lib/competitors/price";
import prisma from "@/lib/db/prisma";
import { dailyCreditCapRefusalNow } from "@/lib/soko-bot/daily-credit-cap";
import {
  FIRST_WATCH_DELAY_MS,
  runCusoCompetitorCheck,
} from "@/services/cmo-competitors.service";
import { runProjectCompetitorCheck } from "@/services/competitor-check.service";
import { syncCompetitorChecks } from "@/services/competitor-check-sync.service";
import {
  addTrackedCompetitor,
  competitorChecksOnFor,
  setCompetitorChecks,
} from "@/services/competitors.service";
import { backendPid, untilAllWaitOn } from "@/test/lock-wait";
import {
  deleteSeededCusos,
  type SeededProject,
  seedCuso,
  seedProject,
} from "@/test-fixtures/cmo-competitors-db";

const mainnetDb = createNetworkScope("mainnet").networkDb;

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const CREDIT = 10_000_000_000n;
const DAY = 86_400_000;
const MONDAY = new Date("2026-11-16T09:00:00Z");

async function poolCredits(project: SeededProject): Promise<bigint> {
  const cents = await prisma.$transaction((tx) =>
    creditBucketRepository.getNetworkBalance(
      "mainnet",
      null,
      project.organizationId,
      tx,
    ),
  );
  return cents / CREDIT;
}

async function tracking(
  project: SeededProject,
  ...competitors: string[]
): Promise<void> {
  for (const name of competitors)
    await addTrackedCompetitor(project.projectId, {
      name,
      websiteUrl: `https://${name.toLowerCase()}.example/`,
    });
}

function checks(project: SeededProject) {
  return prisma.competitorCheck.findMany({
    where: { projectId: project.projectId },
    orderBy: { createdAt: "asc" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  readers.afterLimitRead = null;
  readers.readCompetitorPage.mockImplementation(async (url: string) => ({
    url,
    html: "<html></html>",
    lines: Array.from({ length: 12 }, (_unused, index) => `Line ${index}`),
  }));
  readers.searchExa.mockResolvedValue({ results: [], costUsd: 0.007 });
});

afterEach(async () => {
  if (enabled) await deleteSeededCusos();
});

describe.skipIf(!enabled)("a Project's own weekly check (PostgreSQL)", () => {
  it("runs only once a member turned it on, and the organization pays once", async () => {
    const project = await seedProject(100n);
    await tracking(project, "Calendly", "Zcal");
    expect(await runProjectCompetitorCheck(project.projectId, MONDAY)).toBe(
      "paused",
    );
    expect(await checks(project)).toEqual([]);

    await setCompetitorChecks(project.projectId, true);
    expect(await runProjectCompetitorCheck(project.projectId, MONDAY)).toBe(
      "checked",
    );
    expect(
      await runProjectCompetitorCheck(
        project.projectId,
        new Date(MONDAY.getTime() + DAY),
      ),
    ).toBe("not_due");
    const price = BigInt(COMPETITOR_CHECK_CREDITS * 2);
    expect(await poolCredits(project)).toBe(100n - price);
    const [check] = await checks(project);
    expect(check).toMatchObject({
      competitorCount: 2,
      chargedCents: price * CREDIT,
    });
    const debit = await mainnetDb.transaction.findUniqueOrThrow({
      where: { id: check?.transactionId ?? "" },
    });
    expect(debit).toMatchObject({
      amount: -price * CREDIT,
      organizationId: project.organizationId,
      userId: null,
    });

    expect(
      await runProjectCompetitorCheck(
        project.projectId,
        new Date(MONDAY.getTime() + 7 * DAY),
      ),
    ).toBe("checked");
    expect(await poolCredits(project)).toBe(100n - 2n * price);
  });

  it("redoes a check that died, without charging it again", async () => {
    const project = await seedProject(100n);
    await tracking(project, "Calendly");
    await setCompetitorChecks(project.projectId, true);
    await runProjectCompetitorCheck(project.projectId, MONDAY);
    const charged = await poolCredits(project);
    await prisma.competitorCheck.updateMany({
      where: { projectId: project.projectId },
      data: { finishedAt: null },
    });
    expect(
      await runProjectCompetitorCheck(
        project.projectId,
        new Date(MONDAY.getTime() + 2 * 3_600_000),
      ),
    ).toBe("checked");
    expect(await poolCredits(project)).toBe(charged);
    expect(await checks(project)).toHaveLength(1);
  });

  it("does not run, and charges nothing, when the credits do not cover it", async () => {
    const project = await seedProject(5n);
    await tracking(project, "Calendly", "Zcal");
    await setCompetitorChecks(project.projectId, true);
    expect(await runProjectCompetitorCheck(project.projectId, MONDAY)).toBe(
      "unfunded",
    );
    expect(await poolCredits(project)).toBe(5n);
    expect(await checks(project)).toEqual([]);
    expect(readers.readCompetitorPage).not.toHaveBeenCalled();
  });

  it("counts a check a bot started toward its daily limit, and runs none over it", async () => {
    const project = await seedProject(100n);
    await tracking(project, "Calendly");
    await setCompetitorChecks(project.projectId, true);
    const { id: botId } = await prisma.sokoBot.create({
      data: {
        workspaceId: project.workspaceId,
        projectId: project.projectId,
        createdByUserId: project.userId,
        dailyCreditCap: COMPETITOR_CHECK_CREDITS - 1,
      },
    });
    try {
      expect(
        await runProjectCompetitorCheck(project.projectId, MONDAY, botId),
      ).toBe("unfunded");
      expect(await checks(project)).toEqual([]);
      expect(await poolCredits(project)).toBe(100n);
      expect(readers.readCompetitorPage).not.toHaveBeenCalled();

      await prisma.sokoBot.update({
        where: { id: botId },
        data: { dailyCreditCap: COMPETITOR_CHECK_CREDITS },
      });
      expect(
        await runProjectCompetitorCheck(project.projectId, MONDAY, botId),
      ).toBe("checked");
      const [check] = await checks(project);
      expect(
        await mainnetDb.sokoBotUsage.findMany({ where: { sokoBotId: botId } }),
      ).toMatchObject([
        {
          cents: check?.chargedCents,
          transactionId: check?.transactionId,
          organizationId: project.organizationId,
        },
      ]);
      expect(await dailyCreditCapRefusalNow(botId, 1n)).toContain("so 0 are");

      // Nobody's bot: the weekly sync's check is not held to the limit.
      expect(
        await runProjectCompetitorCheck(
          project.projectId,
          new Date(MONDAY.getTime() + 7 * DAY),
        ),
      ).toBe("checked");
    } finally {
      await mainnetDb.sokoBotUsage.deleteMany({ where: { sokoBotId: botId } });
      await prisma.sokoBot.delete({ where: { id: botId } });
    }
  });

  it("offers a bot the competitor tools only while a Project it works in has the check on", async () => {
    const project = await seedProject(0n);
    const other = await seedProject(0n);
    const personal = { projectId: null, workspaceId: project.workspaceId };
    const projectBot = {
      projectId: project.projectId,
      workspaceId: project.workspaceId,
    };
    expect(await competitorChecksOnFor(personal)).toBe(false);
    await setCompetitorChecks(other.projectId, true);
    // Another workspace's Project does not count.
    expect(await competitorChecksOnFor(personal)).toBe(false);
    await setCompetitorChecks(project.projectId, true);
    expect(await competitorChecksOnFor(personal)).toBe(true);
    expect(await competitorChecksOnFor(projectBot)).toBe(true);
    expect(
      await competitorChecksOnFor({
        projectId: other.projectId,
        workspaceId: project.workspaceId,
      }),
    ).toBe(false);
  });

  it("stops when it is turned off and keeps the day it was first turned on", async () => {
    const project = await seedProject(100n);
    await tracking(project, "Calendly");
    await setCompetitorChecks(project.projectId, true);
    const since = async () =>
      (
        await prisma.project.findUniqueOrThrow({
          where: { id: project.projectId },
          select: { competitorChecksSince: true },
        })
      ).competitorChecksSince;
    const first = await since();
    await setCompetitorChecks(project.projectId, true);
    expect(await since()).toEqual(first);
    await setCompetitorChecks(project.projectId, false);
    expect(await since()).toBeNull();
    expect(await runProjectCompetitorCheck(project.projectId, MONDAY)).toBe(
      "paused",
    );
  });
});

describe.skipIf(!enabled)("two runs of one check (PostgreSQL)", () => {
  const PRICE = BigInt(COMPETITOR_CHECK_CREDITS);
  const HOUR = 3_600_000;
  /** Two hours after it started, a check that never finished is run again. */
  const RETRY = new Date(MONDAY.getTime() + 2 * HOUR);

  async function trackedProject(): Promise<SeededProject> {
    const project = await seedProject(100n);
    await tracking(project, "Calendly");
    await setCompetitorChecks(project.projectId, true);
    return project;
  }

  /** A check that died before its charge. */
  function diedUncharged(project: SeededProject) {
    return prisma.competitorCheck.create({
      data: {
        projectId: project.projectId,
        day: MONDAY.toISOString().slice(0, 10),
        createdAt: MONDAY,
      },
    });
  }

  async function withBot(
    project: SeededProject,
    dailyCreditCap: number | null,
    run: (botId: string) => Promise<void>,
  ): Promise<void> {
    const { id } = await prisma.sokoBot.create({
      data: {
        workspaceId: project.workspaceId,
        projectId: project.projectId,
        createdByUserId: project.userId,
        dailyCreditCap,
      },
    });
    try {
      await run(id);
    } finally {
      await mainnetDb.sokoBotUsage.deleteMany({ where: { sokoBotId: id } });
      await prisma.sokoBot.delete({ where: { id } });
    }
  }

  function limit(sokoBotId: string, dailyCreditCap: number | null) {
    return prisma.sokoBot.update({
      where: { id: sokoBotId },
      data: { dailyCreditCap },
    });
  }

  it("starts and charges one check when two runs meet at midnight UTC", async () => {
    const project = await trackedProject();
    let runs: Promise<string[]> | undefined;
    await prisma.$transaction(
      async (tx) => {
        // Stops both runs at their first statement that needs the Project row.
        await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${project.projectId}::uuid FOR UPDATE`;
        runs = Promise.all(
          ["2026-11-16T23:59:59Z", "2026-11-17T00:00:01Z"].map((now) =>
            runProjectCompetitorCheck(project.projectId, new Date(now)),
          ),
        );
        runs.catch(() => undefined);
        await untilAllWaitOn(
          await backendPid(tx),
          /NO KEY UPDATE|INSERT INTO .*competitor_check/,
          2,
        );
      },
      { timeout: 15_000 },
    );

    expect((await runs)?.sort()).toEqual(["checked", "not_due"]);
    expect(await checks(project)).toHaveLength(1);
    expect(await poolCredits(project)).toBe(100n - PRICE);
  });

  it("keeps a check another run paid for while a bot's retry was refused", async () => {
    const project = await trackedProject();
    const died = await diedUncharged(project);
    await withBot(project, COMPETITOR_CHECK_CREDITS - 1, async (botId) => {
      readers.afterLimitRead = async () => {
        expect(await runProjectCompetitorCheck(project.projectId, RETRY)).toBe(
          "checked",
        );
      };
      expect(
        await runProjectCompetitorCheck(project.projectId, RETRY, botId),
      ).toBe("unfunded");
    });

    expect(await runProjectCompetitorCheck(project.projectId, RETRY)).toBe(
      "not_due",
    );
    expect(await checks(project)).toMatchObject([{ id: died.id }]);
    expect(await poolCredits(project)).toBe(100n - PRICE);
  });

  it("charges nothing for a check a refused retry removed first", async () => {
    const project = await trackedProject();
    await diedUncharged(project);
    await withBot(project, null, async (payingBot) => {
      await withBot(project, COMPETITOR_CHECK_CREDITS - 1, async (refused) => {
        readers.afterLimitRead = async () => {
          expect(
            await runProjectCompetitorCheck(project.projectId, RETRY, refused),
          ).toBe("unfunded");
        };
        expect(
          await runProjectCompetitorCheck(project.projectId, RETRY, payingBot),
        ).toBe("unfunded");
      });
    });

    expect(await checks(project)).toEqual([]);
    expect(await poolCredits(project)).toBe(100n);
  });

  it("keeps a Cuso's check another run paid for while his retry was refused", async () => {
    const cuso = await seedCuso(100n);
    await tracking(cuso, "Calendly");
    const died = await diedUncharged(cuso);
    await limit(cuso.sokoBotId, COMPETITOR_CHECK_CREDITS - 1);
    readers.afterLimitRead = async () => {
      await limit(cuso.sokoBotId, null);
      // Paid, and not finished yet when the refused retry cleans up.
      readers.readCompetitorPage.mockImplementationOnce(async () => {
        paid();
        await cleanedUp;
        return null;
      });
      paying = runCusoCompetitorCheck(cuso, RETRY);
      paying.catch(() => undefined);
      await isPaid;
    };
    let paying: Promise<string> | undefined;
    let paid = () => {};
    const isPaid = new Promise<void>((resolve) => {
      paid = resolve;
    });
    let release = () => {};
    const cleanedUp = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      expect(await runCusoCompetitorCheck(cuso, RETRY)).toBe("unfunded");
    } finally {
      release();
    }

    expect(await paying).toBe("checked");
    expect(await runCusoCompetitorCheck(cuso, RETRY)).toBe("not_due");
    expect(await checks(cuso)).toMatchObject([{ id: died.id }]);
    expect(
      await mainnetDb.sokoBotUsage.count({
        where: { sokoBotId: cuso.sokoBotId },
      }),
    ).toBe(1);
  });

  it("charges a Cuso nothing for a check his refused retry removed first", async () => {
    const cuso = await seedCuso(100n);
    await tracking(cuso, "Calendly");
    await diedUncharged(cuso);
    readers.afterLimitRead = async () => {
      await limit(cuso.sokoBotId, COMPETITOR_CHECK_CREDITS - 1);
      expect(await runCusoCompetitorCheck(cuso, RETRY)).toBe("unfunded");
      await limit(cuso.sokoBotId, null);
    };
    // The debit and its mark on the check roll back together.
    await expect(runCusoCompetitorCheck(cuso, RETRY)).rejects.toThrow();

    expect(await checks(cuso)).toEqual([]);
    expect(
      await mainnetDb.sokoBotUsage.count({
        where: { sokoBotId: cuso.sokoBotId },
      }),
    ).toBe(0);
  });
});

describe.skipIf(!enabled)("the weekly competitor sync (PostgreSQL)", () => {
  it("checks paid Cusos and the Projects that turned it on, each on its own payer", async () => {
    const cuso = await seedCuso(100n);
    const on = await seedProject(100n);
    const off = await seedProject(100n);
    for (const project of [cuso, on, off]) await tracking(project, "Calendly");
    await setCompetitorChecks(on.projectId, true);
    // A CMO Project is checked once, as its Cuso, whatever its own switch says.
    await prisma.project.update({
      where: { id: cuso.projectId },
      data: { competitorChecksSince: MONDAY },
    });

    const counts = await syncCompetitorChecks(() => true, MONDAY);

    expect(counts).toMatchObject({ checked: 2, failed: 0 });
    expect(await checks(off)).toEqual([]);
    const [own] = await checks(on);
    expect(own?.transactionId).toEqual(expect.any(String));
    const cusoChecks = await checks(cuso);
    expect(cusoChecks).toHaveLength(1);
    expect(cusoChecks[0]?.transactionId).toBeNull();
    expect(
      await mainnetDb.sokoBotUsage.count({
        where: {
          sokoBotId: cuso.sokoBotId,
          idempotencyKey: `cmo-competitor-check:${cusoChecks[0]?.id}`,
        },
      }),
    ).toBe(1);
    // Only Cuso writes the week's feed after his check: his first one a few
    // hours later, not on the founder's first screen.
    expect(readers.startCmoTurn).not.toHaveBeenCalled();
    await syncCompetitorChecks(
      () => true,
      new Date(MONDAY.getTime() + FIRST_WATCH_DELAY_MS),
    );
    expect(readers.startCmoTurn).toHaveBeenCalledTimes(1);
  });
});
