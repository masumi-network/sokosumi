import { createRoute, z } from "@hono/zod-openapi";
import { Prisma } from "@sokosumi/database";
import { extractFileLikeLinks, extractHttpLinks } from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";

import { rewriteChatNotificationPreviews } from "@/helpers/chat-notification-fanout";
import {
  publishChatRoomMessageRealtime,
  publishChatRoomMessageRealtimeById,
} from "@/helpers/chat-room-message-realtime";
import {
  asMetadataRecord,
  readUnfurlsFromMetadata,
} from "@/helpers/chat-room-message-unfurl-metadata";
import { publishChatRoomPinnedMessageRealtime } from "@/helpers/chat-room-pinned-message-realtime";
import { forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { type ChatRoomFileOwner, deleteChatRoomFilesIfOwned } from "@/lib/blob";
import { deleteChatRoomUnfurlSnapshotsIfOwned } from "@/lib/chat-unfurl-snapshot";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import {
  isCoworkerAuthContext,
  requireUserAuthContext,
} from "@/middleware/auth";
import { chatRoomMessageSchema } from "@/schemas/chat-room.schema";

import {
  chatRoomMessageInclude,
  mapChatRoomMessage,
  requireChatRoomCoworkerAccess,
  requireChatRoomUserMembership,
  withChatRoomReplyCount,
} from "../../../helpers";
import { assertChatRoomContentMessage } from "../../../membership-status";

const paramsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({
      param: { name: "id", in: "path" },
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
  messageId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "messageId", in: "path" },
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
});

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "delete",
    path: "/{id}/messages/{messageId}",
    description:
      "Soft-delete a room message the current user authored. Idempotent for already-deleted messages.",
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
    },
    responses: {
      200: jsonSuccessResponse(
        chatRoomMessageSchema,
        "Room message soft-deleted",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Message not found"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    // A Coworker deletes only its own messages (a Buzz agent deleting on Buzz).
    const authContext = c.var.authContext;
    const fileOwner: ChatRoomFileOwner = isCoworkerAuthContext(authContext)
      ? { kind: "coworker", coworkerId: authContext.coworkerId }
      : { kind: "user", userId: requireUserAuthContext(authContext).userId };
    const coworkerId =
      fileOwner.kind === "coworker" ? fileOwner.coworkerId : null;
    const userId = fileOwner.kind === "user" ? fileOwner.userId : null;
    const { id, messageId } = c.req.valid("param");

    const { message, newlySoftDeleted, unpinned, blobCleanup } =
      await prisma.$transaction(async (tx) => {
        if (coworkerId) await requireChatRoomCoworkerAccess(id, coworkerId, tx);
        else if (userId) await requireChatRoomUserMembership(id, userId, tx);

        const existing = await tx.chatRoomMessage.findFirst({
          where: { id: messageId, roomId: id },
          include: chatRoomMessageInclude,
        });
        if (!existing) {
          throw notFound("Message not found");
        }

        assertChatRoomContentMessage(existing.metadata);

        if (
          coworkerId
            ? existing.senderCoworkerId !== coworkerId
            : existing.senderUserId !== userId
        ) {
          throw forbidden("You can only delete your own messages");
        }

        if (existing.deletedAt != null) {
          // Already tombstoned — still cancel any non-terminal coworker
          // mentions so a late waitUntil cannot revive work against it.
          await tx.chatRoomMention.updateMany({
            where: {
              messageId,
              status: { in: ["pending", "sent"] },
            },
            data: {
              status: "failed",
              error: "Source message was deleted",
            },
          });
          return {
            message: existing,
            newlySoftDeleted: false,
            unpinned: null,
            blobCleanup: null,
          };
        }

        // Conditional write so concurrent DELETEs cannot both claim the
        // tombstone transition (and double-publish parent reply counts).
        const softDelete = await tx.chatRoomMessage.updateMany({
          where: {
            id: messageId,
            roomId: id,
            deletedAt: null,
          },
          data: {
            deletedAt: new Date(),
            content: "",
            // Prisma needs `DbNull` (not `null`) to write SQL NULL into a
            // nullable Json column; plain `null` is rejected at query time.
            metadata: Prisma.DbNull,
          },
        });
        const newlySoftDeleted = softDelete.count === 1;

        // Soft-delete must stop coworker dispatch: otherwise waitUntil still
        // burns credits and can post a reply under a wiped tombstone.
        await tx.chatRoomMention.updateMany({
          where: {
            messageId,
            status: { in: ["pending", "sent"] },
          },
          data: {
            status: "failed",
            error: "Source message was deleted",
          },
        });

        const updated = await tx.chatRoomMessage.findFirst({
          where: { id: messageId, roomId: id },
          include: chatRoomMessageInclude,
        });
        if (!updated) {
          throw notFound("Message not found");
        }

        const pinDelete = newlySoftDeleted
          ? await tx.chatRoomPinnedMessage.deleteMany({
              where: { roomId: id, messageId },
            })
          : { count: 0 };
        const pinnedMessageCount = newlySoftDeleted
          ? await tx.chatRoomPinnedMessage.count({ where: { roomId: id } })
          : 0;

        const unfurls = newlySoftDeleted
          ? readUnfurlsFromMetadata(asMetadataRecord(existing.metadata))
          : null;

        return {
          message: updated,
          newlySoftDeleted,
          unpinned: pinDelete.count > 0 ? { pinnedMessageCount } : null,
          blobCleanup: newlySoftDeleted
            ? {
                // File-like allowlist misses upload-allowed types (heic, m4a, webm).
                chatFileUrls: [
                  ...new Set([
                    ...extractFileLikeLinks(existing.content),
                    ...extractHttpLinks(existing.content),
                  ]),
                ],
                unfurlImageUrls: (unfurls ?? []).map((card) => card.imageUrl),
              }
            : null,
        };
      });

    if (newlySoftDeleted && blobCleanup) {
      waitUntil(
        runAsBackgroundWork(() =>
          deleteChatRoomFilesIfOwned(
            blobCleanup.chatFileUrls,
            fileOwner,
            message.roomId,
          ),
        ),
      );
      waitUntil(
        runAsBackgroundWork(() =>
          deleteChatRoomUnfurlSnapshotsIfOwned(
            blobCleanup.unfurlImageUrls,
            message.roomId,
            message.id,
          ),
        ),
      );
    }

    // Soft-deleted replies drop out of parent threadReplyCount — re-publish
    // the parent so room timeline / open-thread header stay in sync.
    // Independent of the reply delete event; publish in parallel to cut DELETE latency.
    const publishes: Array<Promise<void>> = [
      publishChatRoomMessageRealtime(message, "delete"),
    ];
    if (newlySoftDeleted && message.parentMessageId != null) {
      publishes.push(
        publishChatRoomMessageRealtimeById(message.parentMessageId, "update"),
      );
    }
    await Promise.all(publishes);

    // The body is wiped from the message row, so the copy of it that rides
    // this message's notifications goes with it. Run on a repeat delete too:
    // a wipe that failed is only reported, and deleting again is the one way
    // back. The ids come off the row, because a uuid the caller wrote in
    // capitals still matches the message and would match no notification.
    await rewriteChatNotificationPreviews({
      roomId: message.roomId,
      messageId: message.id,
    });

    if (unpinned) {
      await publishChatRoomPinnedMessageRealtime({
        action: "unpin",
        roomId: id,
        messageId,
        pinnedMessageCount: unpinned.pinnedMessageCount,
      });
    }

    return ok(
      c,
      chatRoomMessageSchema.parse(
        mapChatRoomMessage(
          await withChatRoomReplyCount(prisma, message),
          userId ?? undefined,
        ),
      ),
    );
  });
}
