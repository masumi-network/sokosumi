import { randomUUID } from "node:crypto";
import type { SokoBotCalendarEvent } from "@sokosumi/soko-bot";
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

const { holder, liveFetch } = vi.hoisted(() => ({
  holder: {} as {
    calendars?: import("@/services/connected-calendar-events").ConnectedCalendarEvents;
    /** Runs after the bot's connections are listed, before the Calendar reads them. */
    afterIntegrations?: () => Promise<unknown>;
  },
  liveFetch: vi.fn(async () => {
    throw new Error("Read the provider directly");
  }),
}));
// Delivery only: the sync queues through the real helper, in its transaction.
vi.mock("@/helpers/calendar-invalidation", async (load) => ({
  ...(await load<typeof import("@/helpers/calendar-invalidation")>()),
  announceMeetingsChanged: async () => {},
  deliverCalendarInvalidationsNow: async () => {},
}));
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  waitUntil: () => {},
}));
// A bot read that bypasses the Calendar's module reaches the provider here.
vi.mock("@/services/soko-bot-integrations.service", async (load) => {
  const actual =
    await load<typeof import("@/services/soko-bot-integrations.service")>();
  return {
    ...actual,
    activeIntegrationsForBot: async (
      ...args: Parameters<typeof actual.activeIntegrationsForBot>
    ) => {
      const integrations = await actual.activeIntegrationsForBot(...args);
      await holder.afterIntegrations?.();
      return integrations;
    },
    fetchCalendarEvents: liveFetch,
    fetchCalendarPage: liveFetch,
  };
});
vi.mock("@/services/connected-calendar-events", async (load) => {
  const actual =
    await load<typeof import("@/services/connected-calendar-events")>();
  return {
    ...actual,
    get connectedCalendarEvents() {
      return holder.calendars;
    },
  };
});

import prisma from "@/lib/db/prisma";
import {
  createConnectedCalendarEvents,
  STORED_FRESH_MS,
} from "@/services/connected-calendar-events";
import { memoryCalendarEvents } from "@/test/calendar-events-adapter";
import { expectCoreLog } from "@/test/core-log";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const at = (days: number) => new Date(NOW + days * DAY).toISOString();
const WINDOW = { from: at(1), to: at(8) };

function event(
  id: string,
  extra: Partial<SokoBotCalendarEvent> = {},
): SokoBotCalendarEvent {
  return {
    provider: "googlecalendar",
    id,
    title: `Event ${id}`,
    startsAt: at(2),
    endsAt: at(2.05),
    allDay: false,
    location: null,
    attendees: [],
    organizer: null,
    description: null,
    link: null,
    ...extra,
  };
}

describe.runIf(enabled)("Soko Bot calendar reads", () => {
  const provider = memoryCalendarEvents();
  const ownerId = randomUUID();
  const teammateId = randomUUID();
  const organizationId = randomUUID();
  let workspaceId = "";
  let ownerBot = "";
  let teammateBot = "";
  let connection = "";
  let teammateConnection = "";

  /** The bot's read as its readers see it: events, and calendars that failed. */
  const ask = async (sokoBotId = ownerBot, provider?: string) => {
    const reads = await holder.calendars!.readForBot(
      sokoBotId,
      { from: new Date(WINDOW.from), to: new Date(WINDOW.to) },
      provider,
    );
    return {
      events: reads.flatMap((read) => ("events" in read ? read.events : [])),
      failedSources: reads.filter((read) => "error" in read).length,
    };
  };
  const sync = () =>
    holder.calendars!.sync({ msRemaining: () => Number.POSITIVE_INFINITY });

  async function connect(sokoBotId: string, calendarVisibility: string) {
    return (
      await prisma.sokoBotIntegration.create({
        data: {
          sokoBotId,
          provider: "googlecalendar",
          status: "ACTIVE",
          composioAccountId: randomUUID(),
          calendarVisibility: calendarVisibility as "BUSY",
        },
      })
    ).id;
  }

  beforeAll(async () => {
    for (const id of [ownerId, teammateId])
      await prisma.user.create({
        data: {
          id,
          name: id === ownerId ? "Owner" : "Teammate",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Bot calendar",
        slug: `bot-calendar-${organizationId.slice(0, 8)}`,
        createdAt: new Date(),
      },
    });
    await prisma.member.createMany({
      data: [ownerId, teammateId].map((userId) => ({ userId, organizationId })),
    });
    workspaceId = (await prisma.workspace.create({ data: { organizationId } }))
      .id;
    const bot = async (userId: string) =>
      (
        await prisma.sokoBot.create({
          data: { userId, workspaceId, versionId: "v36", status: "RUNNING" },
        })
      ).id;
    ownerBot = await bot(ownerId);
    teammateBot = await bot(teammateId);
  });

  beforeEach(async () => {
    provider.reset();
    holder.afterIntegrations = undefined;
    liveFetch.mockClear();
    holder.calendars = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [ownerId, teammateId],
    });
    connection = await connect(ownerBot, "BUSY");
    teammateConnection = await connect(teammateBot, "SHARED");
  });

  afterEach(async () => {
    await prisma.sokoBotIntegration.deleteMany({
      where: { sokoBotId: { in: [ownerBot, teammateBot] } },
    });
  });

  afterAll(async () => {
    await prisma.sokoBot.deleteMany({
      where: { id: { in: [ownerBot, teammateBot] } },
    });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, teammateId] } },
    });
  });

  it("reads a current stored copy without asking the provider", async () => {
    provider.set(connection, [event("stored")]);
    await sync();
    provider.reset();

    const result = await ask();

    expect(result.events.map(({ id }) => id)).toEqual(["stored"]);
    expect(result.failedSources).toBe(0);
    expect(provider.reads).toEqual([]);
    expect(liveFetch).not.toHaveBeenCalled();
  });

  it("reads live before the first sync lands", async () => {
    provider.set(connection, [event("live")]);

    const result = await ask();

    expect(result.events.map(({ id }) => id)).toEqual(["live"]);
    expect(provider.reads.map(({ connectionId }) => connectionId)).toContain(
      connection,
    );
    expect(liveFetch).not.toHaveBeenCalled();
  });

  it("reads live while the sync has failed, and reports a failed source when live fails too", async () => {
    expectCoreLog("warn", "A connected calendar could not be read", 2);
    provider.set(connection, new Error("provider down"));
    await sync();
    provider.set(connection, [event("live")]);
    expect((await ask()).events.map(({ id }) => id)).toEqual(["live"]);

    holder.calendars = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [ownerId, teammateId],
    });
    provider.set(connection, new Error("still down"));
    const failed = await ask();
    expect(failed.events).toEqual([]);
    expect(failed.failedSources).toBe(1);
  });

  it("never shows one member's bot a teammate's calendar, even a shared one", async () => {
    provider.set(connection, [event("owner")]);
    provider.set(teammateConnection, [event("teammate")]);
    await sync();

    expect((await ask(ownerBot)).events.map(({ id }) => id)).toEqual(["owner"]);
    expect((await ask(teammateBot)).events.map(({ id }) => id)).toEqual([
      "teammate",
    ]);
  });

  it("shows the owner's bot the owner's events whatever the owner shares or hides from teammates", async () => {
    provider.set(connection, [
      event("hidden", { title: "Doctor" }),
      event("busy", { startsAt: at(3), endsAt: at(3.05) }),
    ]);
    await prisma.sokoBotIntegration.update({
      where: { id: connection },
      data: {
        calendarVisibility: "PRIVATE",
        hiddenCalendarEventIds: ["hidden"],
      },
    });
    await sync();

    const result = await ask();
    expect(result.events.map(({ id, title }) => [id, title])).toEqual([
      ["hidden", "Doctor"],
      ["busy", "Event busy"],
    ]);
    // The teammate's bot reads only the teammate's own calendar.
    expect((await ask(teammateBot)).events).toEqual([]);
  });

  it("reads a bot with no owner live, as before", async () => {
    const projectBot = (
      await prisma.sokoBot.create({
        data: { workspaceId, versionId: "v36", status: "RUNNING" },
      })
    ).id;
    try {
      const projectConnection = await connect(projectBot, "BUSY");
      provider.set(projectConnection, [event("project")]);
      expect((await ask(projectBot)).events.map(({ id }) => id)).toEqual([
        "project",
      ]);
    } finally {
      await prisma.sokoBotIntegration.deleteMany({
        where: { sokoBotId: projectBot },
      });
      await prisma.sokoBot.delete({ where: { id: projectBot } });
    }
  });

  it("never reads a connection live that was disconnected while the read ran", async () => {
    provider.set(connection, [event("revoked")]);
    holder.afterIntegrations = () =>
      prisma.sokoBotIntegration.update({
        where: { id: connection },
        data: { status: "REVOKED" },
      });

    expect(await ask()).toEqual({ events: [], failedSources: 0 });
    expect(provider.reads).toEqual([]);
  });

  it("never answers from a live copy older than a stored copy may be once its refresh fails", async () => {
    expectCoreLog("warn", "A connected calendar could not be read");
    // Sync off for the owner: every read is live, through the cache.
    holder.calendars = createConnectedCalendarEvents(provider.adapter, {
      syncEnabled: () => true,
      syncUserIds: () => [],
    });
    provider.set(connection, [event("earlier")]);
    expect((await ask()).events.map(({ id }) => id)).toEqual(["earlier"]);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + STORED_FRESH_MS + 60_000);
      provider.set(connection, new Error("provider down"));
      expect(await ask()).toEqual({ events: [], failedSources: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads only the calendars of the provider asked for", async () => {
    const outlook = (
      await prisma.sokoBotIntegration.create({
        data: {
          sokoBotId: ownerBot,
          provider: "outlook",
          status: "ACTIVE",
          composioAccountId: randomUUID(),
        },
      })
    ).id;
    provider.set(connection, [event("google")]);
    provider.set(outlook, [event("outlook", { provider: "outlook" })]);

    expect((await ask(ownerBot, "outlook")).events.map(({ id }) => id)).toEqual(
      ["outlook"],
    );
    expect(
      new Set(provider.reads.map(({ connectionId }) => connectionId)),
    ).toEqual(new Set([outlook]));
  });
});
