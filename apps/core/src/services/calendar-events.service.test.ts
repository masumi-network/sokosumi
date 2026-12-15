import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  executeIntegrationTool,
  forgetCalendarEvents,
  recordOwnWrite,
  recordOwnDelete,
} = vi.hoisted(() => ({
  executeIntegrationTool: vi.fn(),
  forgetCalendarEvents: vi.fn(),
  recordOwnWrite: vi.fn(),
  recordOwnDelete: vi.fn(),
}));

vi.mock("@/services/composio-integration-tools.service", async () => {
  const actual = await vi.importActual<
    typeof import("@/services/composio-integration-tools.service")
  >("@/services/composio-integration-tools.service");
  return {
    SokoBotIntegrationError: actual.SokoBotIntegrationError,
    executeIntegrationTool,
  };
});
vi.mock("@/services/connected-calendar-events", () => ({
  connectedCalendarEvents: {
    forget: forgetCalendarEvents,
    recordOwnWrite,
    recordOwnDelete,
  },
}));
const { eventCreate, eventUpdateMany, eventDeleteMany } = vi.hoisted(() => ({
  eventCreate: vi.fn(),
  eventUpdateMany: vi.fn(),
  eventDeleteMany: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBotIntegration: { update: vi.fn().mockResolvedValue({}) },
    calendarEvent: {
      create: eventCreate,
      updateMany: eventUpdateMany,
      deleteMany: eventDeleteMany,
    },
  },
}));

import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";
import { expectCoreLog } from "@/test/core-log";
import {
  createCalendarEvent,
  createNativeCalendarEvent,
  deleteCalendarEvent,
  deleteNativeCalendarEvent,
  updateCalendarEvent,
  updateNativeCalendarEvent,
} from "./calendar-events.service";

const google = {
  id: "conn-1",
  sokoBotId: "bot-1",
  provider: "googlecalendar",
  composioAccountId: "acc-1",
  ownerId: "owner-1",
};
const outlook = { ...google, id: "conn-2", provider: "outlook" };

const input = {
  connectionId: "conn-1",
  title: "Standup",
  startsAt: "2026-12-01T08:00:00.000Z",
  endsAt: "2026-12-01T09:30:00.000Z",
  timeZone: "Europe/Zurich",
  guests: ["ada@example.com"],
  location: null,
  description: null,
  conference: true,
  allDay: false,
};

beforeEach(() => {
  executeIntegrationTool.mockReset();
  forgetCalendarEvents.mockReset();
  recordOwnWrite.mockReset();
  recordOwnDelete.mockReset();
});

describe("createCalendarEvent", () => {
  it("writes a Google event on the wall clock of the zone and clears that connection's cache", async () => {
    executeIntegrationTool.mockResolvedValue({
      response_data: { id: "evt_1", htmlLink: "https://calendar.google.com/x" },
    });
    const result = await createCalendarEvent(google, input);
    expect(result).toEqual({
      eventId: "evt_1",
      link: "https://calendar.google.com/x",
    });
    const [, slug, args] = executeIntegrationTool.mock.calls[0];
    expect(slug).toBe("GOOGLECALENDAR_CREATE_EVENT");
    expect(args).toMatchObject({
      summary: "Standup",
      start_datetime: "2026-12-01T09:00:00",
      event_duration_hour: 1,
      event_duration_minutes: 30,
      timezone: "Europe/Zurich",
      attendees: ["ada@example.com"],
      create_meeting_room: true,
      calendar_id: "primary",
    });
    expect(forgetCalendarEvents).toHaveBeenCalledWith("conn-1");
    // The stored copy shows it before the next sync, written through the
    // account the provider took it on.
    expect(recordOwnWrite).toHaveBeenCalledWith(google, {
      provider: "googlecalendar",
      id: "evt_1",
      title: "Standup",
      startsAt: "2026-12-01T08:00:00.000Z",
      endsAt: "2026-12-01T09:30:00.000Z",
      allDay: false,
      location: null,
      attendees: ["ada@example.com"],
      organizer: null,
      description: null,
      link: "https://calendar.google.com/x",
    });
  });

  it("stores the provider's own event, with its Meet link and privacy, when the reply carries it", async () => {
    executeIntegrationTool.mockResolvedValue({
      response_data: {
        id: "evt_1",
        summary: "Standup",
        htmlLink: "https://calendar.google.com/x",
        hangoutLink: "https://meet.google.com/abc",
        visibility: "private",
        start: { dateTime: "2026-12-01T08:00:00Z" },
        end: { dateTime: "2026-12-01T09:30:00Z" },
      },
    });
    await createCalendarEvent(google, input);
    expect(recordOwnWrite).toHaveBeenCalledWith(
      google,
      expect.objectContaining({
        id: "evt_1",
        startsAt: "2026-12-01T08:00:00.000Z",
        joinUrl: "https://meet.google.com/abc",
        visibility: "private",
      }),
    );
  });

  it("stores an Outlook event's Teams link from the reply", async () => {
    executeIntegrationTool.mockResolvedValue({
      data: {
        id: "AAMk",
        subject: "Standup",
        start: { dateTime: "2026-12-01T08:00:00Z" },
        end: { dateTime: "2026-12-01T09:30:00Z" },
        onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/x" },
      },
    });
    await updateCalendarEvent(outlook, "AAMk", input);
    expect(recordOwnWrite).toHaveBeenCalledWith(
      outlook,
      expect.objectContaining({
        id: "AAMk",
        joinUrl: "https://teams.microsoft.com/l/x",
      }),
    );
  });

  it("still answers the write when the stored copy cannot take it", async () => {
    expectCoreLog(
      "warn",
      "An event written to a connected calendar is not in its stored copy yet",
    );
    executeIntegrationTool.mockResolvedValue({
      response_data: { id: "evt_1" },
    });
    recordOwnWrite.mockRejectedValue(new Error("database down"));
    await expect(createCalendarEvent(google, input)).resolves.toMatchObject({
      eventId: "evt_1",
    });
  });

  it("writes an Outlook event with start and end and a Teams link", async () => {
    executeIntegrationTool.mockResolvedValue({
      data: { id: "AAMk", webLink: "https://outlook.office.com/x" },
    });
    const result = await createCalendarEvent(outlook, input);
    expect(result.eventId).toBe("AAMk");
    const [, slug, args] = executeIntegrationTool.mock.calls[0];
    expect(slug).toBe("OUTLOOK_CALENDAR_CREATE_EVENT");
    expect(args).toMatchObject({
      subject: "Standup",
      start_datetime: "2026-12-01T09:00:00",
      end_datetime: "2026-12-01T10:30:00",
      time_zone: "Europe/Zurich",
      attendees_info: [{ email: "ada@example.com", type: "required" }],
      is_online_meeting: true,
      online_meeting_provider: "teamsForBusiness",
    });
  });

  it("refuses an end before the start without calling the provider", async () => {
    await expect(
      createCalendarEvent(google, { ...input, endsAt: input.startsAt }),
    ).rejects.toMatchObject({ status: 400 });
    expect(executeIntegrationTool).not.toHaveBeenCalled();
  });

  it("turns a scope refusal into 403 calendar_write_scope", async () => {
    executeIntegrationTool.mockRejectedValue(
      new SokoBotIntegrationError(
        "Request had insufficient authentication scopes",
        "UPSTREAM",
      ),
    );
    await expect(createCalendarEvent(google, input)).rejects.toMatchObject({
      status: 403,
      cause: { kind: "calendar_write_scope" },
    });
    expect(forgetCalendarEvents).not.toHaveBeenCalled();
  });

  it("passes any other provider error on as 400 with its message", async () => {
    executeIntegrationTool.mockRejectedValue(
      new SokoBotIntegrationError("Calendar is read only here", "UPSTREAM"),
    );
    await expect(createCalendarEvent(google, input)).rejects.toMatchObject({
      status: 400,
      message: "Calendar is read only here",
    });
  });
});

describe("updateCalendarEvent and deleteCalendarEvent", () => {
  it("patches a Google event by id and keeps the id when the provider answers without one", async () => {
    executeIntegrationTool.mockResolvedValue({});
    const result = await updateCalendarEvent(google, "evt_9", input);
    expect(result).toEqual({ eventId: "evt_9", link: null });
    const [, slug, args] = executeIntegrationTool.mock.calls[0];
    expect(slug).toBe("GOOGLECALENDAR_PATCH_EVENT");
    expect(args).toMatchObject({
      event_id: "evt_9",
      calendar_id: "primary",
      start_time: "2026-12-01T09:00:00",
      end_time: "2026-12-01T10:30:00",
    });
    expect(recordOwnWrite).toHaveBeenCalledWith(
      google,
      expect.objectContaining({ id: "evt_9", title: "Standup" }),
    );
  });

  it("deletes through the provider's delete tool and clears the cache", async () => {
    executeIntegrationTool.mockResolvedValue({});
    await deleteCalendarEvent(outlook, "AAMk");
    expect(executeIntegrationTool).toHaveBeenCalledWith(
      expect.objectContaining({ composioAccountId: "acc-1" }),
      "OUTLOOK_DELETE_CALENDAR_EVENT",
      { event_id: "AAMk" },
    );
    expect(forgetCalendarEvents).toHaveBeenCalledWith("conn-2");
    expect(recordOwnDelete).toHaveBeenCalledWith(outlook, "AAMk");
  });
});

describe("own events on the Sokosumi calendar", () => {
  beforeEach(() => {
    eventCreate.mockReset();
    eventUpdateMany.mockReset();
    eventDeleteMany.mockReset();
  });

  it("creates for the caller in the workspace and never calls a provider", async () => {
    eventCreate.mockResolvedValue({ id: "evt-9" });
    const result = await createNativeCalendarEvent("ws-1", "user-1", {
      ...input,
      visibility: "SHARED",
    });
    expect(result).toEqual({ eventId: "evt-9", link: null });
    expect(eventCreate.mock.calls[0][0].data).toMatchObject({
      workspaceId: "ws-1",
      userId: "user-1",
      title: "Standup",
      visibility: "SHARED",
    });
    expect(executeIntegrationTool).not.toHaveBeenCalled();
  });

  it("leaves visibility to the column default when none is sent", async () => {
    eventCreate.mockResolvedValue({ id: "evt-9" });
    const { allDay: _unset, ...withoutAllDay } = input;
    await createNativeCalendarEvent("ws-1", "user-1", withoutAllDay);
    // Prisma refuses a key that is explicitly undefined.
    const data = eventCreate.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("visibility");
    expect(data).not.toHaveProperty("allDay");
  });

  it("refuses an end before the start", async () => {
    await expect(
      createNativeCalendarEvent("ws-1", "user-1", {
        ...input,
        endsAt: input.startsAt,
      }),
    ).rejects.toThrow("endsAt must be after startsAt");
  });

  it("updates and deletes only the owner's own row, else 404", async () => {
    eventUpdateMany.mockResolvedValue({ count: 1 });
    await updateNativeCalendarEvent("ws-1", "user-1", "evt-9", input);
    expect(eventUpdateMany.mock.calls[0][0].where).toEqual({
      id: "evt-9",
      workspaceId: "ws-1",
      userId: "user-1",
    });
    eventUpdateMany.mockResolvedValue({ count: 0 });
    await expect(
      updateNativeCalendarEvent("ws-1", "user-2", "evt-9", input),
    ).rejects.toThrow("Calendar event not found");
    eventDeleteMany.mockResolvedValue({ count: 0 });
    await expect(
      deleteNativeCalendarEvent("ws-1", "user-2", "evt-9"),
    ).rejects.toThrow("Calendar event not found");
    eventDeleteMany.mockResolvedValue({ count: 1 });
    await deleteNativeCalendarEvent("ws-1", "user-1", "evt-9");
    expect(eventDeleteMany.mock.lastCall?.[0].where).toEqual({
      id: "evt-9",
      workspaceId: "ws-1",
      userId: "user-1",
    });
  });
});
