import { beforeEach, describe, expect, it, vi } from "vitest";

const { integrationFindMany, nativeFindMany } = vi.hoisted(() => ({
  integrationFindMany: vi.fn(),
  nativeFindMany: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotIntegration: { findMany: integrationFindMany },
    calendarEvent: { findMany: nativeFindMany },
  },
}));

import { LIMITS } from "@/config/constants";
import { SOKOSUMI_CALENDAR_ID } from "@/schemas/workspace-calendar.schema";

import { parseWorkspaceCalendarQuery, readWorkspaceCalendar } from "./read";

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

function read(cursor?: string) {
  return readWorkspaceCalendar(
    WORKSPACE,
    OWNER.id,
    parseWorkspaceCalendarQuery({
      from: FROM.toISOString(),
      to: new Date(FROM.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      types: ["meetings"],
      limit: LIMITS.CALENDAR_MAX_PAGE_LIMIT,
      scope: "workspace",
      ...(cursor && { cursor }),
    }),
  );
}

describe("readWorkspaceCalendar", () => {
  beforeEach(() => {
    integrationFindMany.mockResolvedValue([]);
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
});
