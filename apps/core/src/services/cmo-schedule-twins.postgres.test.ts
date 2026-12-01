/**
 * Ticket 54, slice 15e: a Project's time zone from its bots' built-in
 * rhythms (`planTimeZones`). On the split layout it is one raw read joining
 * Mainnet's rhythms to the shared bots; on today's layout it is
 * `origin/main`'s Prisma call. Both answer the same hostile rows with the
 * same Map, on the pool and inside a shared transaction. The rows are seeded
 * here: a Project with two bots, a bot with rhythms and a custom schedule
 * (only rhythms count), a bot without a Project, a Project without rhythms,
 * an id that is no Project, and (split, Preprod on) a Preprod rhythm of the
 * same Project. A Project's rows can differ in zone and no order is
 * promised, so the cases assert the set of zones a Project's rhythms hold,
 * never which row came first.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import: the database module reads the switch once, when it loads.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  if (isSplitLayout(process.env)) vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { planTimeZones } from "@/services/marketing-strategy.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));
const NOW = new Date("2030-01-07T00:30:00.000Z");
const RHYTHM = "cmo-daily-run";

interface World {
  userId: string;
  workspaceId: string;
  /** Two bots, rhythms in two zones. */
  twoBots: string;
  /** One bot: a rhythm in New York and a custom schedule in Kolkata. */
  rhythmAndCustom: string;
  /** One bot with only a custom schedule. */
  customOnly: string;
  /** No bot. */
  noBot: string;
  /** Only a Preprod rhythm (split). */
  preprodOnly: string;
  /** The Project of the bot written inside a transaction. */
  inTransaction: string;
  twoBotsFirst: string;
  twoBotsSecond: string;
  rhythmAndCustomBot: string;
  customOnlyBot: string;
  preprodOnlyBot: string;
  inTransactionBot: string;
  personalBot: string;
}

let world: World;

const schedule = (
  sokoBotId: string,
  timezone: string,
  systemKey: string | null,
) => ({
  sokoBotId,
  workspaceId: world.workspaceId,
  name: `${timezone} ${systemKey ?? "custom"}`,
  timezone,
  cronExpression: "0 9 * * *",
  prompt: "Check in.",
  nextRunAt: new Date(NOW.getTime() + 60_000),
  systemKey,
});

async function seed(): Promise<World> {
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Time zone owner",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
  const workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
  const project = async (name: string) =>
    (await prisma.project.create({ data: { workspaceId, name } })).id;
  const bot = async (projectId: string | null) =>
    (
      await prisma.sokoBot.create({
        data: {
          workspaceId,
          projectId,
          userId: projectId ? null : userId,
          versionId: "v36",
        },
      })
    ).id;
  const twoBots = await project("Two bots");
  const rhythmAndCustom = await project("Rhythm and custom");
  const customOnly = await project("Custom only");
  const noBot = await project("No bot");
  const preprodOnly = await project("Preprod only");
  const inTransaction = await project("In a transaction");
  const created: World = {
    userId,
    workspaceId,
    twoBots,
    rhythmAndCustom,
    customOnly,
    noBot,
    preprodOnly,
    inTransaction,
    twoBotsFirst: await bot(twoBots),
    twoBotsSecond: await bot(twoBots),
    rhythmAndCustomBot: await bot(rhythmAndCustom),
    customOnlyBot: await bot(customOnly),
    preprodOnlyBot: await bot(preprodOnly),
    inTransactionBot: await bot(inTransaction),
    personalBot: await bot(null),
  };
  world = created;
  const mainnet = createNetworkScope("mainnet").networkDb.sokoBotSchedule;
  await mainnet.createMany({
    data: [
      schedule(created.twoBotsFirst, "Europe/Berlin", RHYTHM),
      schedule(created.twoBotsSecond, "Asia/Tokyo", RHYTHM),
      schedule(created.rhythmAndCustomBot, "America/New_York", RHYTHM),
      schedule(created.rhythmAndCustomBot, "Asia/Kolkata", null),
      schedule(created.customOnlyBot, "Africa/Cairo", null),
      schedule(created.personalBot, "Pacific/Auckland", RHYTHM),
    ],
  });
  if (onSplitLayout)
    await createNetworkScope("preprod").networkDb.sokoBotSchedule.createMany({
      data: [
        schedule(created.rhythmAndCustomBot, "Asia/Seoul", RHYTHM),
        schedule(created.preprodOnlyBot, "Asia/Seoul", RHYTHM),
      ],
    });
  return created;
}

/**
 * The expected zones, written out: a Project and the zones its rhythms hold.
 * A Project with none is absent from the Map.
 */
function expectedZones(): [string, string[]][] {
  return [
    [world.twoBots, ["Europe/Berlin", "Asia/Tokyo"]],
    [world.rhythmAndCustom, ["America/New_York"]],
  ];
}

function expectMap(zones: Map<string, string>, ids: string[]) {
  const wanted = expectedZones().filter(([id]) => ids.includes(id));
  expect([...zones.keys()].sort()).toEqual(wanted.map(([id]) => id).sort());
  for (const [id, allowed] of wanted) expect(allowed).toContain(zones.get(id));
}

/** The same sets through Mainnet's client without the relation, the shared bots read apart. */
async function zonesByProject(ids: string[]) {
  const bots = await prisma.sokoBot.findMany({
    where: { projectId: { in: ids } },
    select: { id: true, projectId: true },
  });
  const rows = await createNetworkScope(
    "mainnet",
  ).networkDb.sokoBotSchedule.findMany({
    where: {
      sokoBotId: { in: bots.map((b) => b.id) },
      systemKey: { not: null },
    },
    select: { sokoBotId: true, timezone: true },
  });
  const byProject = new Map<string, Set<string>>();
  for (const { sokoBotId, timezone } of rows) {
    const projectId = bots.find((b) => b.id === sokoBotId)?.projectId;
    if (!projectId) continue;
    byProject.set(
      projectId,
      (byProject.get(projectId) ?? new Set()).add(timezone),
    );
  }
  return byProject;
}

class Rollback extends Error {}

describe.runIf(enabled)("a Project's time zone from its rhythms", () => {
  beforeAll(async () => {
    await seed();
  });

  afterAll(async () => {
    await prisma.sokoBot.deleteMany({
      where: { workspaceId: world.workspaceId },
    });
    await prisma.project.deleteMany({
      where: { workspaceId: world.workspaceId },
    });
    await prisma.workspace.deleteMany({ where: { id: world.workspaceId } });
    await prisma.user.deleteMany({ where: { id: world.userId } });
    await prisma.$disconnect();
  });

  const ids = () => [
    world.twoBots,
    world.rhythmAndCustom,
    world.customOnly,
    world.noBot,
    world.preprodOnly,
    randomUUID(),
  ];

  it("holds each Project's rhythms' zones on the pool", async () => {
    const asked = ids();
    expectMap(await planTimeZones(asked), asked);
  });

  it("holds the same zones inside a shared transaction", async () => {
    const asked = ids();
    expectMap(
      await prisma.$transaction((tx) => planTimeZones(asked, tx)),
      asked,
    );
  });

  it("agrees with Mainnet's client read without the relation", async () => {
    const asked = ids();
    const independent = await zonesByProject(asked);
    const zones = await planTimeZones(asked);
    expect([...zones.keys()].sort()).toEqual([...independent.keys()].sort());
    for (const [id, zone] of zones) expect(independent.get(id)).toContain(zone);
    expect(independent.get(world.twoBots)).toEqual(
      new Set(["Europe/Berlin", "Asia/Tokyo"]),
    );
  });

  it("answers an empty list with an empty Map", async () => {
    expect((await planTimeZones([])).size).toBe(0);
  });

  it("leaves out a bot without a Project", async () => {
    const zones = await planTimeZones([world.twoBots]);
    expect([...zones.values()]).not.toContain("Pacific/Auckland");
  });

  it("reads a rhythm the caller's own transaction wrote, which the pool does not see", async () => {
    const written = createNetworkScope("mainnet");
    const seenInside: Map<string, string>[] = [];
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO ${written.networkTable("soko_bot_schedule")}
            ("id", "updatedAt", "sokoBotId", "workspaceId", "name", "timezone",
             "cronExpression", "prompt", "nextRunAt", "systemKey")
          VALUES (${randomUUID()}::uuid, now(), ${world.inTransactionBot}::uuid,
            ${world.workspaceId}::uuid, 'Written inside', 'Pacific/Fiji',
            '0 9 * * *', 'Check in.', now(), ${RHYTHM})`;
        seenInside.push(await planTimeZones([world.inTransaction], tx));
        seenInside.push(await planTimeZones([world.inTransaction]));
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    expect(seenInside[0]?.get(world.inTransaction)).toBe("Pacific/Fiji");
    expect(seenInside[1]?.has(world.inTransaction)).toBe(false);
    expect((await planTimeZones([world.inTransaction])).size).toBe(0);
  });

  describe.runIf(onSplitLayout)("with Preprod on", () => {
    it("never reads Preprod's rhythm of the same Project", async () => {
      const zones = await planTimeZones([
        world.rhythmAndCustom,
        world.preprodOnly,
      ]);
      expect(zones.get(world.rhythmAndCustom)).toBe("America/New_York");
      expect(zones.has(world.preprodOnly)).toBe(false);
    });
  });
});
