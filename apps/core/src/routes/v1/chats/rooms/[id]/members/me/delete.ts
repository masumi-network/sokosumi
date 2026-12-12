import { createRoute, z } from "@hono/zod-openapi";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterResponse } from "@/helpers/after-response";

import {
  expireStalePendingInvitations,
  livePendingInvitationWhere,
} from "@/helpers/chat-room-invitation";
import { publishChatRoomMentionStatuses } from "@/helpers/chat-room-mention-status";
import { publishChatRoomMembershipStatusMessagesBestEffort } from "@/helpers/chat-room-message-realtime";
import { badRequest, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { publishChatMembershipRevoked } from "@/lib/ably/publish";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { leftChatRoomSchema } from "@/schemas/chat-room.schema";

import {
  recordMembershipPublishFailures,
  removeOwnedSokoBotsFromChannel,
} from "../../../channel-membership";
import {
  membershipAccessForUser,
  requireChatRoomUserAccess,
} from "../../../helpers";
import { recordChannelMembershipStatus } from "../../../membership-status";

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
    path: "/{id}/members/me",
    description:
      "Leave a chat room. Removes only the caller's membership and read marker; the room and its messages stay for everyone else. Any member can leave. The last member of an organization room cannot leave (ask an owner/admin to archive). The last member of an org-less matched channel may leave; the room is soft-archived in the same transaction. Direct rooms cannot be left.",
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
    },
    responses: {
      200: jsonSuccessResponse(leftChatRoomSchema, "Left the room"),
      400: jsonErrorResponse("Invalid request"),
      401: jsonErrorResponse("Unauthorized"),
      404: jsonErrorResponse("Room not found"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");

    const leftBehindMentionMessageIds: string[] = [];
    const { result, statusMessages } = await prisma.$transaction(async (tx) => {
      // Doubles as the membership check: it only resolves rooms the caller
      // actually belongs to, so leaving twice 404s.
      let existing = await requireChatRoomUserAccess(
        id,
        userContext.userId,
        tx,
      );

      // A DM is addressed by its participant set (`directKey`), which room
      // creation uses to reopen the same row. Dropping one side would leave
      // that key pointing at a conversation its own participant is no longer
      // in, so the DM could resurface with a broken roster.
      if (existing.kind === "direct") {
        throw badRequest("You cannot leave a direct room.");
      }

      // Serialize concurrent leaves so two "last but one" members cannot both
      // exit under READ COMMITTED and leave an empty roster. Matches the
      // FOR UPDATE pattern used on reaction toggles and coworker warmup.
      // Re-read archivedAt under the lock: a concurrent archive can commit
      // after the earlier access check and before we hold the row.
      const lockedRooms = await tx.$queryRaw<
        Array<{ id: string; archivedAt: Date | null }>
      >`
        SELECT "id", "archivedAt" FROM ${sharedTable("chat_room")}
        WHERE "id" = ${existing.id}::uuid
        FOR UPDATE
      `;
      if (lockedRooms.length === 0) {
        throw badRequest("Room could not be left.");
      }
      if (lockedRooms[0]?.archivedAt !== null) {
        throw notFound("Room not found");
      }

      // The pre-lock roster can miss a bot added while this leave waited.
      existing = await requireChatRoomUserAccess(id, userContext.userId, tx);

      // Re-count under the lock — the earlier include snapshot can be stale
      // once a concurrent leave has already deleted its row.
      const remainingUserMemberCount = await tx.chatRoomUserMember.count({
        where: {
          roomId: existing.id,
          userId: { not: userContext.userId },
        },
      });
      // Host-org rooms: last member must ask an org owner/admin to archive —
      // leaving would orphan an empty live roster that still holds the slug.
      // Org-less matched channels allow last-member leave and soft-archive in
      // the same transaction (SOK-908); admin hub can also archive explicitly.
      const isOrgLessMatched =
        existing.organizationId == null &&
        existing.discoverability === "matched";
      if (remainingUserMemberCount === 0 && !isOrgLessMatched) {
        throw badRequest(
          "You are the last member of this room. Ask an organization owner or admin to archive it.",
        );
      }

      // Last host (access=member) leaving while guests / pending invites remain
      // would orphan guest lifecycle with no host to manage the room.
      const callerAccess = membershipAccessForUser(
        existing.userMembers,
        userContext.userId,
      );
      if (callerAccess !== "guest") {
        const remainingHostMembers = await tx.chatRoomUserMember.count({
          where: {
            roomId: existing.id,
            userId: { not: userContext.userId },
            access: "member",
          },
        });
        if (remainingHostMembers === 0) {
          const remainingGuests = await tx.chatRoomUserMember.count({
            where: {
              roomId: existing.id,
              userId: { not: userContext.userId },
              access: "guest",
            },
          });
          const now = new Date();
          if (remainingGuests === 0) {
            await expireStalePendingInvitations(tx, {
              roomId: existing.id,
              now,
            });
          }
          const pendingInviteCount =
            remainingGuests > 0
              ? 0
              : await tx.chatRoomGuestInvitation.count({
                  where: livePendingInvitationWhere(existing.id, now),
                });
          if (remainingGuests > 0 || pendingInviteCount > 0) {
            throw badRequest(
              "You are the last host member of this room. Archive the room or remove guests and pending invitations before leaving.",
            );
          }
        }
      }

      const actor = await tx.user.findUnique({
        where: { id: userContext.userId },
        select: { name: true },
      });
      const actorName = actor?.name?.trim() || "Someone";

      const createdStatus = await recordChannelMembershipStatus(tx, {
        roomId: existing.id,
        roomKind: existing.kind,
        changes: [
          {
            action: "left",
            subject: {
              type: "user",
              id: userContext.userId,
              name: actorName,
            },
          },
        ],
      });

      await tx.chatRoomUserMember.deleteMany({
        where: { roomId: existing.id, userId: userContext.userId },
      });
      leftBehindMentionMessageIds.push(
        ...(
          await removeOwnedSokoBotsFromChannel(tx, existing, userContext.userId)
        ).mentionMessageIds,
      );
      // Drop the read marker too, so rejoining later starts clean rather than
      // resuming a stale position.
      await tx.chatRoomReadState.deleteMany({
        where: { roomId: existing.id, userId: userContext.userId },
      });

      if (remainingUserMemberCount === 0 && isOrgLessMatched) {
        const archived = await tx.chatRoom.updateMany({
          where: { id: existing.id, archivedAt: null },
          data: { archivedAt: new Date() },
        });
        if (archived.count === 0) {
          throw notFound("Room not found");
        }
      }

      return {
        result: { id: existing.id, remainingUserMemberCount },
        statusMessages: createdStatus,
      };
    });

    // After commit: the mentions this leave failed are now stale on every
    // open client until their status is republished.
    afterResponse(() =>
      publishChatRoomMentionStatuses(leftBehindMentionMessageIds),
    );

    // Membership already committed. Status timeline and multi-tab revoke must
    // not gate each other (or fail the leave after the row is gone).
    // awaited-publish: Revocation notice: the removed member's open tabs must drop the room
    // awaited-publish: before this answer says the removal happened.
    const [statusResults, revokeResult] = await Promise.allSettled([
      Promise.all(
        statusMessages.map((message) =>
          publishChatRoomMembershipStatusMessagesBestEffort([message]),
        ),
      ),
      publishChatMembershipRevoked({
        userId: userContext.userId,
        roomId: result.id,
        reason: "left",
      }),
    ]);
    recordMembershipPublishFailures(
      { operation: "chat_room_leave", roomId: result.id },
      [
        ["status_messages", statusResults],
        ["membership_revoked", revokeResult],
      ],
    );

    return ok(c, leftChatRoomSchema.parse(result));
  });
}
