import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeIntegrationTool, clearMeetingsCache } = vi.hoisted(() => ({
  executeIntegrationTool: vi.fn(),
  clearMeetingsCache: vi.fn(),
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
vi.mock("@/routes/v1/workspaces/calendar/read-meetings", () => ({
  clearMeetingsCache,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBotIntegration: { update: vi.fn().mockResolvedValue({}) } },
}));

import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";
import {
  createCalendarEvent,
  deleteCalendarEvent,
  updateCalendarEvent,
} from "./calendar-events.service";

const google = {
  id: "conn-1",
  sokoBotId: "bot-1",
  provider: "googlecalendar",
  composioAccountId: "acc-1",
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
};

beforeEach(() => {
  executeIntegrationTool.mockReset();
  clearMeetingsCache.mockReset();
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
    expect(clearMeetingsCache).toHaveBeenCalledWith("conn-1");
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
    expect(clearMeetingsCache).not.toHaveBeenCalled();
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
  });

  it("deletes through the provider's delete tool and clears the cache", async () => {
    executeIntegrationTool.mockResolvedValue({});
    await deleteCalendarEvent(outlook, "AAMk");
    expect(executeIntegrationTool).toHaveBeenCalledWith(
      expect.objectContaining({ composioAccountId: "acc-1" }),
      "OUTLOOK_DELETE_CALENDAR_EVENT",
      { event_id: "AAMk" },
    );
    expect(clearMeetingsCache).toHaveBeenCalledWith("conn-2");
  });
});
