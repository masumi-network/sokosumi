import { createRoute, z } from "@hono/zod-openapi";
import { NotificationKind } from "@sokosumi/database";
import { waitUntil } from "@vercel/functions";

import { publishChatRoomReadRealtime } from "@/helpers/chat-room-read-realtime";
import {
  findUnreadThreadReplyRows,
  markCoveredThreadReplyRowsRead,
} from "@/helpers/chat-thread-reply-notifications";
import { conflict } from "@/helpers/error";
import {
  cancelNotificationEmails,
  EMAILED_NOTIFICATION_COLUMNS,
  type EmailedNotificationRow,
} from "@/helpers/notification-email-dispatch";
import { publishClearedNotifications } from "@/helpers/notifications";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { chatRoomSchema } from "@/schemas/chat-room.schema";

import { requireChatRoomUserAccess } from "../../helpers";
import { roomParamsSchema } from "../../params";
import { roomSidebarPayload } from "../../room-unread";

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "post",
    path: "/{id}/read",
    description:
      "Mark an organization chat room as read for the current user. Advances room lastReadAt and clears CHAT notifications, except mention and direct-message notifications for replies in Threads the user Participates in that no Thread look covers yet. Does not clear per-thread look state — remaining unread thread replies still contribute to unreadCount.",
    tags: ["Chat Rooms"],
    request: {
      params: roomParamsSchema,
      query: z.object({
        ifRoomRevision: z
          .string()
          .optional()
          .describe("Only mark read if the room still has this revision."),
      }),
    },
    responses: {
      200: jsonSuccessResponse(chatRoomSchema, "Chat room marked read"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Room not found"),
      409: jsonErrorResponse("Room changed since the timeline was loaded"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");
    const readAt = new Date();
    let clearedRows: EmailedNotificationRow[] = [];

    const room = await requireChatRoomUserAccess(
      id,
      userContext.userId,
      prisma,
      {
        verifiedOrganizationId: userContext.activeOrganizationMembership
          ? userContext.organizationId
          : null,
      },
    );

    const { ifRoomRevision } = c.req.valid("query");
    if (
      ifRoomRevision !== undefined &&
      ifRoomRevision !== room.updatedAt.toISOString()
    ) {
      throw conflict("Room changed since the timeline was loaded");
    }

    await prisma.$transaction(async (tx) => {
      await tx.chatRoomReadState.upsert({
        where: {
          roomId_userId: {
            roomId: room.id,
            userId: userContext.userId,
          },
        },
        update: { lastReadAt: readAt, markedUnreadAt: null },
        create: {
          roomId: room.id,
          userId: userContext.userId,
          lastReadAt: readAt,
          markedUnreadAt: null,
        },
      });

      // A Thread reply's row belongs to the Thread, which only a Look reads
      // (SOK-1217). A row written after its Look already covers it is
      // cleared here, or it would wait for the next Look.
      const threadReplyRows = await findUnreadThreadReplyRows(
        [room.id],
        userContext.userId,
        tx,
      );
      const lookedRows = await markCoveredThreadReplyRowsRead(
        threadReplyRows,
        userContext.userId,
        tx,
        readAt,
      );
      const lookedIds = new Set(lookedRows.map((row) => row.id));
      const threadReplyRowIds = threadReplyRows
        .map((row) => row.id)
        .filter((id) => !lookedIds.has(id));

      // Written and read back in one statement, so the rows named below are
      // exactly the ones this write cleared: an email handed over between a
      // read and a separate write would be on no row this route saw. The
      // reader's open tabs are told about each one: a room message stands
      // in the notification center now, and a badge that only ever heard
      // about rows being written would keep counting rows this room no
      // longer has.
      const roomRows = await tx.notification.updateManyAndReturn({
        where: {
          userId: userContext.userId,
          kind: NotificationKind.CHAT,
          referenceId: room.id,
          isRead: false,
          ...(threadReplyRowIds.length > 0
            ? { id: { notIn: threadReplyRowIds } }
            : {}),
        },
        data: {
          isRead: true,
          readAt,
        },
        select: EMAILED_NOTIFICATION_COLUMNS,
      });
      clearedRows = [...lookedRows, ...roomRows];
    });

    waitUntil(
      runAsBackgroundWork(() =>
        publishClearedNotifications(clearedRows.map((row) => row.id)),
      ),
    );
    // The reader is in the room, so the email about it is no longer needed.
    waitUntil(runAsBackgroundWork(() => cancelNotificationEmails(clearedRows)));
    // Seen by: the room hears about this reader within a moment, so the other
    // side is not left waiting on a poll. Best effort — the publisher swallows
    // its own failures and the next room payload carries the same mark.
    //
    // Silent on a room with a guest on it. Read times do not cross the
    // organization boundary, and the mapper's guest rule only covers the
    // payload: Ably capabilities are per channel, never per subscriber, so
    // every member of the room channel sees whatever is published on it and a
    // guest holds `subscribe` like anyone else. Host members there fall back to
    // the mark their next room payload carries, which is the same degradation
    // as a dropped connection.
    const roomHasGuest = room.userMembers.some(
      (member) => member.access === "guest",
    );
    if (!roomHasGuest) {
      waitUntil(
        runAsBackgroundWork(() =>
          publishChatRoomReadRealtime({
            roomId: room.id,
            userId: userContext.userId,
            lastReadAt: readAt,
          }),
        ),
      );
    }

    // Top-level unreads are cleared by lastReadAt; thread replies still use
    // look baseline. Return the real dual-baseline count so the sidebar does
    // not optimistically hide unlooked threads. The mention badge is 0: the
    // top-level rows were cleared above, and the Thread-reply rows left unread
    // drop out of it once lastReadAt has passed them, which it now has.
    return ok(
      c,
      await roomSidebarPayload(room, userContext.userId, prisma, {
        unreadMentionCount: 0,
        useLoadedRoomState: true,
        markedUnreadOverride: false,
      }),
    );
  });
}
