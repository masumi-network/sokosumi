/**
 * Ticket 54, slice 15d, on the split layout with Preprod on: a Soko Bot's
 * deletion removes its schedules, their runs and their changes in every
 * Network that is on, and names no table of a Network that is off; the admin
 * console and the Calendar read Mainnet's schedules only, and refuse a
 * Preprod schedule as one they do not have; a schedule card reads the tables
 * of the scope it is given.
 */
import { netTable } from "@sokosumi/database/sql-tables";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import: the database module reads the switch once, when it loads.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  if (isSplitLayout(process.env)) vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});
const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => flag.on,
    networksThatAreOn: () => (flag.on ? network.NETWORKS : ["mainnet"]),
    requireNetworkOn: (value: unknown) =>
      flag.on ? network.requireNetwork(value) : network.requireNetworkOn(value),
  };
});
/** Every schedule table named for raw SQL, with its Network. */
const named = vi.hoisted(() => [] as string[]);
vi.mock("@sokosumi/database/sql-tables", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@sokosumi/database/sql-tables")>();
  return {
    ...actual,
    netTable: (...args: Parameters<typeof actual.netTable>) => {
      if (args[1].startsWith("soko_bot_schedule")) named.push(args.join("."));
      return actual.netTable(...args);
    },
  };
});
/** Armed by a case: fails the deletion after its schedules are deleted. */
const fault = vi.hoisted(() => ({ armed: false }));
vi.mock("@/helpers/social-post-quote", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/social-post-quote")>();
  return {
    ...actual,
    cancelUnpublishedSocialPosts: (
      ...args: Parameters<typeof actual.cancelUnpublishedSocialPosts>
    ) => {
      if (fault.armed) {
        fault.armed = false;
        throw new Error("Injected fault after the schedules' delete");
      }
      return actual.cancelUnpublishedSocialPosts(...args);
    },
  };
});
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { readSokoBot } from "@/routes/v1/workspaces/calendar/read-soko-bot";
import {
  cleanScheduleReadersWorld,
  type ScheduleReadersWorld,
  seedNetworkSchedule,
  seedScheduleReadersWorld,
} from "@/test-fixtures/schedule-readers-world";

import { resolveChatResultReference } from "./chat-result-preview.service";
import {
  SokoBotControlPlane,
  SokoBotNotFoundError,
} from "./soko-bot-control-plane.service";
import { deleteSokoBot } from "./soko-bot-deletion.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres")) &&
  onSplitLayout;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const NETWORKS: Network[] = ["mainnet", "preprod"];

/** The admin console reads no runtime here. */
const plane = () => new SokoBotControlPlane({} as never, {} as never);

describe.runIf(enabled)("schedule readers and deleters per Network", () => {
  let world: ScheduleReadersWorld;

  beforeEach(async () => {
    flag.on = true;
    named.length = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    world = await seedScheduleReadersWorld(NOW);
  });

  afterEach(async () => {
    vi.useRealTimers();
    flag.on = true;
    fault.armed = false;
    await cleanScheduleReadersWorld(world, NETWORKS);
    flag.on = false;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.$disconnect();
  });

  /** Rows of `sokoBotId`'s schedules in the six tables, per Network. */
  async function scheduleRows(sokoBotId: string) {
    const rows: Record<string, number> = {};
    for (const network of NETWORKS) {
      const [counts] = await prisma.$queryRaw<
        { schedules: number; runs: number; changes: number }[]
      >`
        SELECT
          (SELECT count(*)::int FROM ${netTable(network, "soko_bot_schedule")}
            WHERE "sokoBotId" = ${sokoBotId}::uuid) AS schedules,
          (SELECT count(*)::int FROM ${netTable(network, "soko_bot_schedule_run")} r
            WHERE NOT EXISTS (SELECT 1 FROM ${netTable(network, "soko_bot_schedule")} s
              WHERE s."id" = r."scheduleId")) AS runs,
          (SELECT count(*)::int FROM ${netTable(network, "soko_bot_schedule_run_change")} c
            WHERE NOT EXISTS (SELECT 1 FROM ${netTable(network, "soko_bot_schedule")} s
              WHERE s."id" = c."scheduleId")) AS changes
      `;
      rows[`${network}.schedules`] = counts?.schedules ?? -1;
      rows[`${network}.runs without a schedule`] = counts?.runs ?? -1;
      rows[`${network}.changes without a schedule`] = counts?.changes ?? -1;
    }
    return rows;
  }

  /** The bot's runs and changes, by their schedules' ids, per Network. */
  async function ownedRows(scheduleIds: Record<Network, string>) {
    const rows: Record<string, number> = {};
    for (const network of NETWORKS) {
      const db = createNetworkScope(network).networkDb;
      const scheduleId = scheduleIds[network];
      rows[`${network}.runs`] = await db.sokoBotScheduleRun.count({
        where: { scheduleId },
      });
      rows[`${network}.changes`] = await db.sokoBotScheduleRunChange.count({
        where: { scheduleId },
      });
    }
    return rows;
  }

  const empty = {
    "mainnet.schedules": 0,
    "mainnet.runs without a schedule": 0,
    "mainnet.changes without a schedule": 0,
    "preprod.schedules": 0,
    "preprod.runs without a schedule": 0,
    "preprod.changes without a schedule": 0,
  };

  it("rows 1 and 3: a deleted bot leaves no schedule, run or change in either Network", async () => {
    const preprod = await seedNetworkSchedule(
      world,
      "preprod",
      world.bots.personal,
    );
    expect((await deleteSokoBot(world.bots.personal)).outcome).toBe("deleted");
    expect(named).toEqual([
      "mainnet.soko_bot_schedule",
      "preprod.soko_bot_schedule",
    ]);
    expect(await scheduleRows(world.bots.personal)).toEqual(empty);
    expect(
      await ownedRows({
        mainnet: world.schedules.personal,
        preprod: preprod.scheduleId,
      }),
    ).toEqual({
      "mainnet.runs": 0,
      "mainnet.changes": 0,
      "preprod.runs": 0,
      "preprod.changes": 0,
    });
  });

  it("row 2: a tombstone keeps no schedule in either Network", async () => {
    const preprod = await seedNetworkSchedule(
      world,
      "preprod",
      world.bots.member,
      world.workspaceId,
    );
    await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        ownerId: world.memberId,
        name: "Bot's task",
        creatorSokoBotId: world.bots.member,
      },
    });
    expect((await deleteSokoBot(world.bots.member)).outcome).toBe("tombstoned");
    expect(await scheduleRows(world.bots.member)).toEqual(empty);
    expect(
      await ownedRows({
        mainnet: world.schedules.ownBotOtherAsked,
        preprod: preprod.scheduleId,
      }),
    ).toEqual({
      "mainnet.runs": 0,
      "mainnet.changes": 0,
      "preprod.runs": 0,
      "preprod.changes": 0,
    });
  });

  it("row 3: with Preprod off a tombstone's Preprod rows stay and its table is not named", async () => {
    const preprod = await seedNetworkSchedule(
      world,
      "preprod",
      world.bots.member,
      world.workspaceId,
    );
    await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        ownerId: world.memberId,
        name: "Bot's task",
        creatorSokoBotId: world.bots.member,
      },
    });
    flag.on = false;
    named.length = 0;
    expect((await deleteSokoBot(world.bots.member)).outcome).toBe("tombstoned");
    expect(named).toEqual(["mainnet.soko_bot_schedule"]);
    flag.on = true;
    expect(
      await createNetworkScope("preprod").networkDb.sokoBotSchedule.findMany({
        where: { sokoBotId: world.bots.member },
        select: { id: true },
      }),
    ).toEqual([{ id: preprod.scheduleId }]);
    expect(
      await createNetworkScope("mainnet").networkDb.sokoBotSchedule.count({
        where: { sokoBotId: world.bots.member },
      }),
    ).toBe(0);
  });

  it("row 4: a deletion that fails after the schedules' delete keeps them in both Networks", async () => {
    await seedNetworkSchedule(world, "preprod", world.bots.personal);
    const before = await scheduleRows(world.bots.personal);
    expect(before).toMatchObject({
      "mainnet.schedules": 1,
      "preprod.schedules": 1,
    });
    fault.armed = true;
    await expect(deleteSokoBot(world.bots.personal)).rejects.toThrow(
      "Injected fault after the schedules' delete",
    );
    expect(await scheduleRows(world.bots.personal)).toEqual(before);
  });

  it("rows 6 and 7: the admin console refuses a Preprod schedule and its run as ones the bot does not have", async () => {
    const preprod = await seedNetworkSchedule(
      world,
      "preprod",
      world.bots.personal,
    );
    const refusal = async (
      action: "DISABLE_SCHEDULE" | "RETRY_SCHEDULE_RUN",
      targetId: string,
    ) => {
      const operationId = `preprod-${action}`;
      const error = await plane()
        .performAdminAction({
          sokoBotId: world.bots.personal,
          operatorId: world.memberId,
          action,
          targetId,
          reason: "Test",
          operationId,
        })
        .then(
          () => null,
          (thrown: Error) => ({
            notFound: thrown instanceof SokoBotNotFoundError,
            message: thrown.message,
          }),
        );
      const records = await prisma.sokoBotAdminAction.findMany({
        where: { operationId },
        select: { status: true },
        orderBy: { status: "asc" },
      });
      return { error, records };
    };
    expect(await refusal("DISABLE_SCHEDULE", preprod.scheduleId)).toEqual({
      error: {
        notFound: true,
        message: "Soko Bot schedule not found",
      },
      records: [{ status: "ATTEMPTED" }, { status: "FAILED" }],
    });
    expect(await refusal("RETRY_SCHEDULE_RUN", preprod.runId)).toEqual({
      error: {
        notFound: true,
        message: "Recoverable Soko Bot schedule run not found",
      },
      records: [{ status: "ATTEMPTED" }, { status: "FAILED" }],
    });
    expect(
      await createNetworkScope("preprod").networkDb.sokoBotSchedule.findUnique({
        where: { id: preprod.scheduleId },
        select: { enabled: true },
      }),
    ).toEqual({ enabled: true });
  });

  it("rows 9 to 11: the admin console and the Calendar show Mainnet's schedules only", async () => {
    // One schedule in Mainnet, two in Preprod: a count of the wrong Network
    // differs.
    await seedNetworkSchedule(world, "preprod", world.bots.personal);
    await seedNetworkSchedule(world, "preprod", world.bots.personal);
    // A failing bot is on the attention list too.
    await prisma.sokoBot.update({
      where: { id: world.bots.personal },
      data: { consecutiveTurnFailures: 1 },
    });
    expect(
      (await plane().getForAdmin(world.bots.personal)).schedules.map(
        (schedule) => schedule.id,
      ),
    ).toEqual([world.schedules.personal]);
    const fleet = await plane().listForAdmin(world.bots.personal);
    const counts = (bots: typeof fleet.items) =>
      bots
        .filter((bot) => bot.id === world.bots.personal)
        .map((bot) => [bot.id, bot._count.schedules]);
    expect({
      page: counts(fleet.items),
      attention: counts(fleet.summary.attention),
    }).toEqual({
      page: [[world.bots.personal, 1]],
      attention: [[world.bots.personal, 1]],
    });
    const { items } = await readSokoBot({
      workspaceId: world.personalWorkspaceId,
      userId: world.memberId,
      query: {
        from: NOW,
        to: new Date(NOW.getTime() + 3 * 60 * 60 * 1_000),
        cursor: null,
        requestedCursor: null,
        limit: 50,
        scope: "workspace",
      },
      options: {},
    });
    expect(
      new Set(
        items.flatMap((item) =>
          item.kind === "sokoBotRun" ? [item.scheduleId] : [],
        ),
      ),
    ).toEqual(new Set([world.schedules.personal]));
  });

  it("row 12: a schedule card reads the tables of the scope it is given", async () => {
    const preprod = await seedNetworkSchedule(
      world,
      "preprod",
      world.bots.personal,
    );
    const shown = (network: Network, id: string) =>
      resolveChatResultReference({
        networkScope: createNetworkScope(network),
        reference: { kind: "bot_schedule", id },
        actor: {
          userId: world.memberId,
          workspaceId: world.personalWorkspaceId,
        },
      }).then(
        (card) => card.data.title,
        (error: { status?: number }) => {
          if (error.status === 404) return 404;
          throw error;
        },
      );
    expect({
      "mainnet scope, mainnet schedule": await shown(
        "mainnet",
        world.schedules.personal,
      ),
      "mainnet scope, preprod schedule": await shown(
        "mainnet",
        preprod.scheduleId,
      ),
      "preprod scope, preprod schedule": await shown(
        "preprod",
        preprod.scheduleId,
      ),
      "preprod scope, mainnet schedule": await shown(
        "preprod",
        world.schedules.personal,
      ),
    }).toEqual({
      "mainnet scope, mainnet schedule": "personal",
      "mainnet scope, preprod schedule": 404,
      "preprod scope, preprod schedule": "preprod schedule",
      "preprod scope, mainnet schedule": 404,
    });
  });
});
