import type { z } from "@hono/zod-openapi";
import { badRequest, forbidden, notFound } from "@/helpers/error";
import { toLocalDateKey } from "@/helpers/task-schedule";
import { field as pick, text as str } from "@/lib/contacts/capture-provider";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import type {
  createCalendarEventRequestSchema,
  updateCalendarEventRequestSchema,
} from "@/schemas/workspace-calendar.schema";
import {
  type ComposioIntegrationAccount,
  executeIntegrationTool,
  SokoBotIntegrationError,
} from "@/services/composio-integration-tools.service";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import {
  normaliseEvent,
  resolveProvider,
} from "@/services/soko-bot-integrations.service";

type CreateInput = z.infer<typeof createCalendarEventRequestSchema>;
type UpdateInput = z.infer<typeof updateCalendarEventRequestSchema>;

export interface CalendarConnectionForWrite {
  id: string;
  sokoBotId: string;
  provider: string;
  composioAccountId: string;
  /** Whose calendar: the stored copy takes the write only for a listed owner. */
  ownerId: string;
}

function integrationOf(
  row: CalendarConnectionForWrite,
): ComposioIntegrationAccount {
  return {
    sokoBotId: row.sokoBotId,
    provider: resolveProvider(row.provider),
    composioAccountId: row.composioAccountId,
  };
}

/** `YYYY-MM-DDTHH:MM:SS` on the wall clock of `timeZone`, the shape both providers take. */
function wallClock(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  const hour = value("hour") === "24" ? "00" : value("hour");
  return `${toLocalDateKey(at, timeZone)}T${hour}:${value("minute")}:${value("second")}`;
}

/** Forget what this instance read, and bump the row so every other instance does too. */
async function forget(row: CalendarConnectionForWrite) {
  connectedCalendarEvents.forget(row.id);
  await prisma.sokoBotIntegration.update({
    where: { id: row.id },
    data: { updatedAt: new Date() },
    select: { id: true },
  });
}

/**
 * Puts the write into the stored copy so the editor sees it at once: the
 * provider's own reply when it carries the event (with its join link and
 * privacy), else what was sent. The copy keeps a join link or privacy flag
 * the event already had. The provider already took the write, so a failure
 * here only waits for the next sync.
 */
async function storeOwnWrite(
  row: CalendarConnectionForWrite,
  write:
    | {
        eventId: string;
        link: string | null;
        reply: unknown;
        input: CreateInput | UpdateInput;
      }
    | { deletedId: string },
) {
  try {
    if ("deletedId" in write) {
      await connectedCalendarEvents.recordOwnDelete(row, write.deletedId);
      return;
    }
    const { eventId, link, reply, input } = write;
    const replied = normaliseEvent(row.provider, reply);
    await connectedCalendarEvents.recordOwnWrite(
      row,
      replied.id === eventId && replied.startsAt
        ? replied
        : {
            provider: row.provider,
            id: eventId,
            title: input.title,
            startsAt: new Date(input.startsAt).toISOString(),
            endsAt: new Date(input.endsAt).toISOString(),
            allDay: input.allDay ?? false,
            location: input.location ?? null,
            attendees: input.guests,
            organizer: null,
            description: input.description ?? null,
            link,
          },
    );
  } catch (error) {
    recordCoreWarning(
      { operation: "calendar_own_write_store", connectionId: row.id },
      {
        message:
          "An event written to a connected calendar is not in its stored copy yet",
        why: "Writing the event to the stored copy failed",
        fix: "The next calendar sync stores it; check the database if it repeats",
        cause: error,
      },
    );
  }
}

function requireTool(
  integration: ComposioIntegrationAccount,
  tool: "createEvent" | "updateEvent" | "deleteEvent",
): string {
  const slug = integration.provider.tools[tool];
  if (!slug)
    throw badRequest(
      `${integration.provider.name} events cannot be written from here`,
    );
  return slug;
}

/**
 * A provider that refuses the write for want of scope answers 403 with a
 * kind the Web form knows: reconnect the calendar to create events here.
 */
function rethrow(error: unknown): never {
  if (error instanceof SokoBotIntegrationError) {
    const text = error.message.toLowerCase();
    if (
      /insufficient|scope|permission|forbidden|unauthori[sz]ed|403|401/.test(
        text,
      )
    ) {
      throw forbidden(
        "The connected calendar allows reading only. Reconnect it to create and edit events here.",
        { kind: "calendar_write_scope" },
      );
    }
    throw badRequest(error.message);
  }
  throw error;
}

function googleArgs(input: CreateInput | UpdateInput) {
  return {
    summary: input.title,
    description: input.description ?? undefined,
    location: input.location ?? undefined,
    attendees: input.guests,
    timezone: input.timeZone,
  };
}

function outlookArgs(input: CreateInput | UpdateInput) {
  return {
    subject: input.title,
    body: input.description ?? undefined,
    location: input.location ?? undefined,
    time_zone: input.timeZone,
    start_datetime: wallClock(new Date(input.startsAt), input.timeZone),
    end_datetime: wallClock(new Date(input.endsAt), input.timeZone),
  };
}

function assertRange(input: CreateInput | UpdateInput) {
  if (new Date(input.endsAt) <= new Date(input.startsAt))
    throw badRequest("endsAt must be after startsAt");
}

function resultOf(data: Record<string, unknown>, fallbackId?: string) {
  const payload = pick(data, "response_data", "data") ?? data;
  return {
    eventId:
      str(pick(payload, "id")) || str(pick(data, "id")) || fallbackId || "",
    link: str(pick(payload, "htmlLink", "webLink")) || null,
    reply: payload,
  };
}

/** Writes a new event to the person's own calendar through their Soko Bot connection. */
export async function createCalendarEvent(
  row: CalendarConnectionForWrite,
  input: CreateInput,
) {
  assertRange(input);
  const integration = integrationOf(row);
  const slug = requireTool(integration, "createEvent");
  const google = integration.provider.id === "googlecalendar";
  const minutes = Math.round(
    (new Date(input.endsAt).getTime() - new Date(input.startsAt).getTime()) /
      60_000,
  );
  const args = google
    ? {
        ...googleArgs(input),
        calendar_id: "primary",
        start_datetime: wallClock(new Date(input.startsAt), input.timeZone),
        event_duration_hour: Math.floor(minutes / 60),
        event_duration_minutes: minutes % 60,
        create_meeting_room: input.conference,
        send_updates: "all",
      }
    : {
        ...outlookArgs(input),
        attendees_info: input.guests.map((email) => ({
          email,
          type: "required",
        })),
        is_online_meeting: input.conference,
        ...(input.conference
          ? { online_meeting_provider: "teamsForBusiness" }
          : {}),
      };
  try {
    const data = await executeIntegrationTool(integration, slug, args);
    await forget(row);
    const { reply, ...result } = resultOf(data);
    if (!result.eventId)
      throw badRequest("The calendar did not return the new event");
    await storeOwnWrite(row, { ...result, reply, input });
    return result;
  } catch (error) {
    rethrow(error);
  }
}

export async function updateCalendarEvent(
  row: CalendarConnectionForWrite,
  eventId: string,
  input: UpdateInput,
) {
  assertRange(input);
  const integration = integrationOf(row);
  const slug = requireTool(integration, "updateEvent");
  const google = integration.provider.id === "googlecalendar";
  const args = google
    ? {
        ...googleArgs(input),
        event_id: eventId,
        calendar_id: "primary",
        start_time: wallClock(new Date(input.startsAt), input.timeZone),
        end_time: wallClock(new Date(input.endsAt), input.timeZone),
        send_updates: "all",
      }
    : {
        ...outlookArgs(input),
        event_id: eventId,
        attendees: input.guests.map((email) => ({ email, type: "required" })),
      };
  try {
    const data = await executeIntegrationTool(integration, slug, args);
    await forget(row);
    const { reply, ...result } = resultOf(data, eventId);
    await storeOwnWrite(row, { ...result, reply, input });
    return result;
  } catch (error) {
    rethrow(error);
  }
}

export async function deleteCalendarEvent(
  row: CalendarConnectionForWrite,
  eventId: string,
) {
  const integration = integrationOf(row);
  const slug = requireTool(integration, "deleteEvent");
  const google = integration.provider.id === "googlecalendar";
  const args = google
    ? { event_id: eventId, calendar_id: "primary", send_updates: "all" }
    : { event_id: eventId };
  try {
    await executeIntegrationTool(integration, slug, args);
    await forget(row);
    await storeOwnWrite(row, { deletedId: eventId });
  } catch (error) {
    rethrow(error);
  }
}

// ---------------------------------------------------------------------------
// Own events: the person's Sokosumi calendar (ADR 0089, "Own events"). Stored
// here, written only by their owner, never sent to a provider.
// ---------------------------------------------------------------------------

const nativeData = (input: CreateInput | UpdateInput) => ({
  title: input.title,
  startsAt: new Date(input.startsAt),
  endsAt: new Date(input.endsAt),
  ...(input.allDay === undefined ? {} : { allDay: input.allDay }),
  location: input.location,
  description: input.description,
  guests: input.guests,
  ...(input.visibility ? { visibility: input.visibility } : {}),
});

export async function createNativeCalendarEvent(
  workspaceId: string,
  userId: string,
  input: CreateInput,
) {
  assertRange(input);
  const row = await prisma.calendarEvent.create({
    data: { ...nativeData(input), workspaceId, userId },
    select: { id: true },
  });
  return { eventId: row.id, link: null };
}

/** 404 when the event is not the caller's own in this workspace. */
export async function updateNativeCalendarEvent(
  workspaceId: string,
  userId: string,
  eventId: string,
  input: UpdateInput,
) {
  assertRange(input);
  const { count } = await prisma.calendarEvent.updateMany({
    where: { id: eventId, workspaceId, userId },
    data: nativeData(input),
  });
  if (!count) throw notFound("Calendar event not found");
  return { eventId, link: null };
}

export async function deleteNativeCalendarEvent(
  workspaceId: string,
  userId: string,
  eventId: string,
) {
  const { count } = await prisma.calendarEvent.deleteMany({
    where: { id: eventId, workspaceId, userId },
  });
  if (!count) throw notFound("Calendar event not found");
}
