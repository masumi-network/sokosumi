import { createRoute, z } from "@hono/zod-openapi";
import { NotificationKind } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { waitUntil } from "@vercel/functions";
import { badRequest, forbidden, notFound } from "@/helpers/error";
import {
  cancelNotificationEmails,
  EMAILED_NOTIFICATION_COLUMNS,
} from "@/helpers/notification-email-dispatch";
import { jsonErrorResponse } from "@/helpers/openapi";
import { resolveMemberOrganizationById } from "@/helpers/organization";
import { empty } from "@/helpers/response";
import { assertNotSharedSokoBotRoom } from "@/helpers/shared-soko-bot-room";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { CHAT_ROOM_ACCESS } from "@/schemas/chat-room.schema";

import {
  canManageChatRoomLifecycle,
  membershipAccessForUser,
  requireArchivedChatRoomUserAccess,
} from "../helpers";

const paramsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({
      param: { name: "id", in: "path" },
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
});

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "delete",
    path: "/{id}",
    description:
      "Permanently delete a soft-archived organization chat room. Removes the room row and cascaded members, messages, and read states. Only an organization owner or admin may delete. The room must already be archived. Direct rooms cannot be deleted this way.",
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
    },
    responses: {
      204: {
        description: "Room permanently deleted",
      },
      400: jsonErrorResponse("Invalid request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Room not found"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");

    const scheduledEmails = await prisma.$transaction(async (tx) => {
      const existing = await requireArchivedChatRoomUserAccess(
        id,
        userContext.userId,
        tx,
      );

      if (existing.kind === "direct") {
        throw badRequest("Direct rooms cannot be permanently deleted.");
      }

      if (!existing.organizationId) {
        throw badRequest("Organization rooms require an organization.");
      }

      // Guests pass archived-room access but never permanently delete.
      if (
        membershipAccessForUser(existing.userMembers, userContext.userId) ===
        CHAT_ROOM_ACCESS.GUEST
      ) {
        throw forbidden("Guests cannot permanently delete channels.");
      }

      const lockedRooms = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM ${sharedTable("chat_room")}
        WHERE "id" = ${existing.id}::uuid
        FOR UPDATE
      `;
      if (lockedRooms.length === 0) {
        throw badRequest("Room could not be deleted.");
      }

      const { role } = await resolveMemberOrganizationById({
        id: existing.organizationId,
        userId: userContext.userId,
        tx,
      });
      if (!canManageChatRoomLifecycle({ role })) {
        throw forbidden(
          "Only an organization owner or admin can permanently delete this room.",
        );
      }

      await assertNotSharedSokoBotRoom(existing.id, "delete", tx);

      const deleted = await tx.chatRoom.deleteMany({
        where: { id: existing.id, archivedAt: { not: null } },
      });
      if (deleted.count === 0) {
        throw notFound("Room not found");
      }

      // The cascade waits for source-message locks held by email persistence.
      // Read afterwards so their committed provider ids are cancelled too.
      return tx.notification.findMany({
        where: {
          kind: NotificationKind.CHAT,
          referenceId: existing.id,
          emailId: { not: null },
          emailScheduledAt: { gt: new Date() },
        },
        select: EMAILED_NOTIFICATION_COLUMNS,
      });
    });

    waitUntil(
      runAsBackgroundWork(() => cancelNotificationEmails(scheduledEmails)),
    );

    return empty(c);
  });
}
