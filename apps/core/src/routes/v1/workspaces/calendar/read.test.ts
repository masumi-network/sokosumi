import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  integrationFindMany,
  nativeFindMany,
  fetchEvents,
  scheduleFindMany,
  scheduleRunFindMany,
  scheduleRunCount,
} = vi.hoisted(() => ({
  integrationFindMany: vi.fn(),
  nativeFindMany: vi.fn(),
  fetchEvents: vi.fn(),
  scheduleFindMany: vi.fn(),
  scheduleRunFindMany: vi.fn(),
  scheduleRunCount: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotIntegration: { findMany: integrationFindMany },
    calendarEvent: { findMany: nativeFindMany },
  },
}));
vi.mock("@/services/soko-bot-integrations.service", async (load) => ({
  ...(await load<object>()),
  fetchCalendarEvents: fetchEvents,
}));
vi.mock("@/lib/db/network-scope", async (load) => ({
  ...(await load<object>()),
  createNetworkScope: () => ({ sharedDb: {}, networkDb: {} }),
  sharedTxAsNetworkDb: () => ({
    sokoBotSchedule: { findMany: scheduleFindMany },
    sokoBotScheduleRun: {
      findMany: scheduleRunFindMany,
      count: scheduleRunCount,
    },
  }),
}));

import { LIMITS } from "@/config/constants";
import {
  SOKOSUMI_CALENDAR_ID,
  workspaceCalendarQuerySchema,
} from "@/schemas/workspace-calendar.schema";

import { parseWorkspaceCalendarQuery, readWorkspaceCalendar } from "./read";
import { clearMeetingsCache } from "./read-meetings";

const WORKSPACE = "11111111-1111-7111-8111-111111111111";
const OWNER = { id: "user-owner", name: "Patrick", image: null };
/** Vercel's limit for a buffered function response. */
const VERCEL_RESPONSE_BYTES = 4.5 * 1024 * 1024;
const FROM = new Date(Date.now() + 24 * 60 * 60 * 1000);

/** An own event with every field at its longest, in 3-byte characters. */
function longestEvent(index: number) {
  const startsAt = new Date(FROM.getTime() + index * 60_000);
  return {
    id: `event-${String(index).padStart(4, "0")}`,
    title: "会".repeat(300),
    startsAt,
    endsAt: new Date(startsAt.getTime() + 30 * 60_000),
    allDay: false,
    location: "場".repeat(500),
    description: "議".repeat(5000),
    guests: Array.from(
      { length: 50 },
      (_, guest) => `guest-${guest}@example.com`,
    ),
    visibility: "SHARED",
    user: OWNER,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function schedule(index: number, cron: string) {
  return {
    id: `4444444${index}-4444-7444-8444-444444444444`,
    name: `Schedule ${index}`,
    enabled: true,
    timezone: "UTC",
    cronExpression: cron,
    runOnce: false,
    nextRunAt: FROM,
    runChanges: [],
    sokoBot: {
      id: "55555555-5555-7555-8555-555555555555",
      name: "Soko Bot",
      userId: OWNER.id,
      projectId: null,
      versionId: null,
      status: "ACTIVE",
      proactivePaused: false,
      project: null,
      user: OWNER,
      createdByUser: null,
    },
  };
}

/** One page, through the route's own query schema, as a client sends it. */
function read(
  cursor?: string,
  {
    types = "meetings",
    limit = LIMITS.CALENDAR_MAX_PAGE_LIMIT,
    days = 7,
  }: { types?: string; limit?: number; days?: number } = {},
) {
  const parsed = workspaceCalendarQuerySchema.safeParse({
    from: FROM.toISOString(),
    to: new Date(FROM.getTime() + days * DAY_MS).toISOString(),
    types,
    limit: String(limit),
    ...(cursor && { cursor }),
  });
  if (!parsed.success) throw new Error(parsed.error.message);
  return readWorkspaceCalendar(
    WORKSPACE,
    OWNER.id,
    parseWorkspaceCalendarQuery(parsed.data),
  );
}

describe("readWorkspaceCalendar", () => {
  beforeEach(() => {
    clearMeetingsCache();
    integrationFindMany.mockResolvedValue([]);
    nativeFindMany.mockResolvedValue([]);
    scheduleFindMany.mockResolvedValue([]);
    scheduleRunFindMany.mockResolvedValue([]);
    scheduleRunCount.mockResolvedValue(0);
  });

  it("keeps a page of the longest entries under Vercel's response limit and pages on", async () => {
    const events = Array.from(
      { length: LIMITS.CALENDAR_MAX_PAGE_LIMIT },
      (_, index) => longestEvent(index),
    );
    nativeFindMany.mockResolvedValue(events);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { items, pagination } = await read(cursor);
      const body = JSON.stringify({ data: items, meta: { pagination } });
      expect(Buffer.byteLength(body)).toBeLessThan(VERCEL_RESPONSE_BYTES);
      seen.push(...items.map((item) => item.id));
      cursor = pagination.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 50);

    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(
      events.map((event) => `meeting:${SOKOSUMI_CALENDAR_ID}:${event.id}`),
    );
  });

  it("fills a page to the limit when the entries are short", async () => {
    nativeFindMany.mockResolvedValue(
      Array.from(
        { length: LIMITS.CALENDAR_MAX_PAGE_LIMIT + 1 },
        (_, index) => ({
          ...longestEvent(index),
          title: "Standup",
          location: null,
          description: null,
          guests: [],
        }),
      ),
    );

    const { items, pagination } = await read();

    expect(items).toHaveLength(LIMITS.CALENDAR_MAX_PAGE_LIMIT);
    expect(pagination.nextCursor).not.toBeNull();
  });

  it("pages on from a page cut by size that ends on a provider event with a long id", async () => {
    integrationFindMany.mockResolvedValue([
      {
        id: "22222222-2222-7222-8222-222222222222",
        sokoBotId: "33333333-3333-7333-8333-333333333333",
        provider: "googlecalendar",
        composioAccountId: "acc",
        connectorUserId: null,
        cursor: null,
        updatedAt: new Date(0),
        calendarVisibility: "SHARED",
        hiddenCalendarEventIds: [],
        sokoBot: { user: OWNER },
      },
    ]);
    // Google allows event ids of up to 1024 characters.
    const events = Array.from({ length: 400 }, (_, index) => {
      const startsAt = new Date(FROM.getTime() + index * 60_000);
      return {
        provider: "googlecalendar",
        id: `${String(index).padStart(4, "0")}${"e".repeat(1020)}`,
        title: "Board call",
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 30 * 60_000).toISOString(),
        allDay: false,
        location: null,
        attendees: [],
        organizer: null,
        description: "議".repeat(5000),
        link: null,
      };
    });
    fetchEvents.mockResolvedValue(events);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { items, pagination } = await read(cursor);
      seen.push(...items.map((item) => item.id));
      cursor = pagination.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 20);

    expect(pages).toBeGreaterThan(1);
    expect(seen).toHaveLength(events.length);
    expect(new Set(seen).size).toBe(events.length);
  });

  it("totals the Soko Bot runs that paging returns", async () => {
    scheduleFindMany.mockResolvedValue([
      schedule(1, "0 9 * * *"),
      schedule(2, "0 17 * * *"),
    ]);

    const totals: number[] = [];
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { items, pagination } = await read(cursor, {
        types: "sokoBot",
        limit: LIMITS.DEFAULT_PAGINATION_LIMIT,
        days: 14,
      });
      totals.push(pagination.total);
      seen.push(...items.map((item) => item.id));
      cursor = pagination.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);

    expect(seen).toHaveLength(28);
    expect(new Set(seen).size).toBe(28);
    expect(totals[0]).toBe(28);
  });

  it.each([101, 1000])("totals all 672 runs at limit %i", async (limit) => {
    scheduleFindMany.mockResolvedValue([schedule(1, "*/15 * * * *")]);

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 8; page++) {
      const { items, pagination } = await read(cursor, {
        types: "sokoBot",
        limit,
      });
      expect(pagination.total).toBe(672);
      seen.push(...items.map((item) => item.id));
      cursor = pagination.nextCursor ?? undefined;
      if (!cursor) break;
    }

    expect(cursor).toBeUndefined();
    expect(seen).toHaveLength(672);
    expect(new Set(seen).size).toBe(672);
  });

  it("includes Soko Bot history beyond the large page read in the total", async () => {
    const paused = { ...schedule(1, "*/15 * * * *"), enabled: false };
    const runs = Array.from({ length: 104 }, (_, index) => ({
      scheduleId: paused.id,
      scheduledFor: new Date(FROM.getTime() + index * 60_000),
      status: "COMPLETED",
    }));
    scheduleFindMany.mockResolvedValue([paused]);
    scheduleRunFindMany.mockResolvedValue(runs.slice(0, 103));
    scheduleRunCount.mockResolvedValue(runs.length);

    const { items, pagination } = await read(undefined, {
      types: "sokoBot",
      limit: 101,
    });

    expect(items).toHaveLength(101);
    expect(pagination.total).toBe(104);
    expect(pagination.nextCursor).not.toBeNull();
  });
});
