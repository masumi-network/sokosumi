import { createHash } from "node:crypto";
import { z } from "@hono/zod-openapi";

import { badRequest } from "@/helpers/error";
import {
  CALENDAR_CURSOR_LIMIT,
  CALENDAR_TYPES,
} from "@/schemas/workspace-calendar.schema";

import type {
  WorkspaceCalendarReadOptions,
  WorkspaceCalendarReadQuery,
} from "./read-shared.js";

const positionSchema = z.strictObject({
  id: z.string(),
  scheduledAt: z.iso.datetime(),
});

const rangeCursorSchema = z.strictObject({
  version: z.literal(1),
  fingerprint: z.string().length(22),
  total: z.number().int().nonnegative(),
  positions: z.partialRecord(z.enum(CALENDAR_TYPES), positionSchema.nullable()),
});

export type CalendarRangeCursor = z.infer<typeof rangeCursorSchema>;

export function decodeCalendarCursor(cursor: string): CalendarRangeCursor {
  let value: unknown;
  try {
    if (!/^[\w-]+$/.test(cursor) || cursor.length > CALENDAR_CURSOR_LIMIT) {
      throw new Error("Invalid encoding");
    }
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw badRequest("cursor is invalid");
  }
  const parsed = rangeCursorSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  if (positionSchema.safeParse(value).success) {
    throw badRequest(
      "cursor is from an older Calendar read. Start over without the cursor.",
    );
  }
  throw badRequest("cursor is invalid");
}

export function encodeCalendarCursor(cursor: CalendarRangeCursor): string {
  const encoded = Buffer.from(JSON.stringify(cursor)).toString("base64url");
  if (encoded.length > CALENDAR_CURSOR_LIMIT) {
    throw new Error("Calendar cursor exceeds 4,096 characters");
  }
  return encoded;
}

export function calendarQueryFingerprint(
  query: WorkspaceCalendarReadQuery,
  types: readonly string[],
  workspaceId: string,
  userId: string,
  { projectId, sourceId }: WorkspaceCalendarReadOptions,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        workspaceId,
        userId,
        projectId,
        sourceId,
        query.from,
        query.to,
        types.toSorted(),
        query.collapse,
        query.timeZone,
        query.scope,
        query.status,
        query.assigneeId,
        query.assigneeUserId,
        query.viewAs,
        query.agendaOnly,
      ]),
    )
    .digest("base64url")
    .slice(0, 22);
}
