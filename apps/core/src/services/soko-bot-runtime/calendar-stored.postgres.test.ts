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
  },
  liveFetch: vi.fn(async () => {
    throw new Error("Read the provider directly");
  }),
}));
vi.mock("@/helpers/calendar-invalidation", () => ({
  announceMeetingsChanged: async () => {},
}));
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  waitUntil: () => {},
}));
// A bot read that bypasses the Calendar's module reaches the provider here.
vi.mock("@/services/soko-bot-integrations.service", async (load) => ({
  ...(await load<object>()),
  fetchCalendarEvents: liveFetch,
  fetchCalendarPage: liveFetch,
}));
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
import { createConnectedCalendarEvents } from "@/services/connected-calendar-events";
import { memoryCalendarEvents } from "@/test/calendar-events-adapter";
import { expectCoreLog } from "@/test/core-log";

import { listCalendarEvents } from "./calendar";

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

  const ask = (sokoBotId = ownerBot) =>
    listCalendarEvents(
      {
        grant: { capabilities: ["list_calendar_events"] },
        turn: {
          id: randomUUID(),
          sokoBotId,
          workspaceId,
          actingUserId: sokoBotId === ownerBot ? ownerId : teammateId,
          source: "CHAT",
          chainDepth: 0,
        },
      },
      WINDOW,
    );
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
});
