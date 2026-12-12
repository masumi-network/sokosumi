import { createRoute, z } from "@hono/zod-openapi";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterResponse } from "@/helpers/after-response";

import { badRequest, forbidden } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { resolveMemberOrganizationById } from "@/helpers/organization";
import { ok } from "@/helpers/response";
import { publishChatRoomsChanged } from "@/lib/ably/publish";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  CHAT_ROOM_ACCESS,
  restoredChatRoomSchema,
} from "@/schemas/chat-room.schema";

import {
  canManageChatRoomLifecycle,
  mapChatRoomWithSidebarFlags,
  membershipAccessForUser,
  requireArchivedChatRoomUserAccess,
  requireChatRoomUserAccess,
} from "../../helpers";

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
    method: "post",
    path: "/{id}/restore",
    description:
      "Restore a soft-archived organization chat room. Clears archivedAt so the room reappears for remaining members while keeping its existing slug. Only an organization owner/admin may restore. Direct rooms cannot be restored because they cannot be archived.",
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
    },
    responses: {
      200: jsonSuccessResponse(restoredChatRoomSchema, "Room restored"),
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

    const { live, memberUserIds } = await prisma.$transaction(async (tx) => {
      // Active-room helpers filter archivedAt: null — this path needs the
      // opposite. Membership is still required so only people who belonged
      // when it was archived (and stayed) can bring it back.
      const existing = await requireArchivedChatRoomUserAccess(
        id,
        userContext.userId,
        tx,
      );

      if (existing.kind === "direct") {
        throw badRequest("Direct rooms cannot be restored.");
      }

      if (!existing.organizationId) {
        throw badRequest("Organization rooms require an organization.");
      }

      // Guests pass archived-room access but never restore.
      if (
        membershipAccessForUser(existing.userMembers, userContext.userId) ===
        CHAT_ROOM_ACCESS.GUEST
      ) {
        throw forbidden("Guests cannot restore channels.");
      }

      const lockedRooms = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM ${sharedTable("chat_room")}
        WHERE "id" = ${existing.id}::uuid
        FOR UPDATE
      `;
      if (lockedRooms.length === 0) {
        throw badRequest("Room could not be restored.");
      }

      const { role } = await resolveMemberOrganizationById({
        id: existing.organizationId,
        userId: userContext.userId,
        tx,
      });
      if (!canManageChatRoomLifecycle({ role })) {
        throw forbidden(
          "Only an organization owner or admin can restore this room.",
        );
      }

      // Concurrent restore may already have cleared archivedAt under the lock.
      const cleared = await tx.chatRoom.updateMany({
        where: { id: existing.id, archivedAt: { not: null } },
        data: { archivedAt: null },
      });
      if (cleared.count === 0) {
        throw badRequest("Room is not archived.");
      }

      // Re-read via the active helper so the response matches a normal get.
      const live = await requireChatRoomUserAccess(
        existing.id,
        userContext.userId,
        tx,
      );
      return {
        live,
        memberUserIds: live.userMembers.map((member) => member.userId),
      };
    });

    // After commit: sidebar flags Promise.all on the default client (#2559).
    const restored = await mapChatRoomWithSidebarFlags(
      live,
      userContext.userId,
      prisma,
      { unreadCount: 0, unreadMentionCount: 0 },
    );

    // After commit: every member's other tabs move the room back to live.
    afterResponse(() =>
      publishChatRoomsChanged({
        userIds: memberUserIds,
        collections: ["active", "archived"],
        roomId: restored.id,
      }),
    );

    return ok(c, restoredChatRoomSchema.parse(restored));
  });
}
