import { createRoute, z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { waitUntil } from "@vercel/functions";
import { afterResponse } from "@/helpers/after-response";
import {
  deleteChatRoomMessageMetadataKeys,
  mergeChatRoomMessageMetadataKeys,
} from "@/helpers/chat-room-message-metadata-patch";
import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";
import {
  applyRemovedUnfurlToMetadata,
  asMetadataRecord,
  REMOVED_UNFURL_URLS_METADATA_KEY,
  readRemovedUnfurlUrlsFromMetadata,
  readUnfurlsFromMetadata,
} from "@/helpers/chat-room-message-unfurl-metadata";
import { badRequest, forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { deleteChatRoomUnfurlSnapshotsIfOwned } from "@/lib/chat-unfurl-snapshot";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  chatRoomMessageSchema,
  removeChatRoomMessageUnfurlRequestSchema,
} from "@/schemas/chat-room.schema";

import {
  chatRoomMessageInclude,
  mapChatRoomMessage,
  requireChatRoomUserWriteAccess,
  withChatRoomReplyCount,
} from "../../../../../helpers";
import { assertChatRoomContentMessage } from "../../../../../membership-status";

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
    method: "post",
    path: "/{id}/messages/{messageId}/unfurls/remove",
    description:
      "Remove one unfurl card from a room message you authored. The URL in the body stays.",
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
      body: {
        content: {
          "application/json": {
            schema: removeChatRoomMessageUnfurlRequestSchema,
          },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        chatRoomMessageSchema,
        "Room message unfurl removed",
      ),
      400: jsonErrorResponse("Invalid request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Message not found"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id, messageId } = c.req.valid("param");
    const body = c.req.valid("json");

    let shouldPublish = false;
    let removedImageUrl: string | null = null;
    const message = await prisma.$transaction(async (tx) => {
      await requireChatRoomUserWriteAccess(id, userContext.userId, tx);

      // Serialize per-card removes on the same message so two in-flight
      // clicks cannot each snapshot the old unfurls array and clobber the
      // other's removed URL (last-write-wins resurrection).
      const lockedMessages = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM ${sharedTable("chat_room_message")}
        WHERE "id" = ${messageId}::uuid AND "roomId" = ${id}::uuid
        FOR UPDATE
      `;
      if (lockedMessages.length === 0) {
        throw notFound("Message not found");
      }

      const found = await tx.chatRoomMessage.findFirst({
        where: { id: messageId, roomId: id },
        include: chatRoomMessageInclude,
      });

      if (!found) {
        throw notFound("Message not found");
      }

      assertChatRoomContentMessage(found.metadata);

      if (found.senderCoworkerId) {
        throw forbidden("Coworker messages cannot have unfurls removed");
      }

      if (found.senderUserId !== userContext.userId) {
        throw forbidden("You can only remove unfurls from your own messages");
      }

      if (found.deletedAt != null) {
        throw forbidden("Deleted messages cannot be updated");
      }

      removedImageUrl =
        readUnfurlsFromMetadata(asMetadataRecord(found.metadata))?.find(
          (card) => card.url === body.url,
        )?.imageUrl ?? null;

      const applied = applyRemovedUnfurlToMetadata(found.metadata, body.url);
      if (applied.status === "not_found") {
        throw badRequest("Unfurl not found");
      }

      const nextMessage = {
        ...found,
        metadata: applied.metadata as Prisma.JsonValue,
      };

      if (applied.status === "already_removed") {
        return nextMessage;
      }

      const remaining = readUnfurlsFromMetadata(applied.metadata);
      const removedUrls = readRemovedUnfurlUrlsFromMetadata(applied.metadata);
      if (remaining) {
        await mergeChatRoomMessageMetadataKeys({
          client: tx,
          messageId,
          patch: {
            unfurls: remaining,
            [REMOVED_UNFURL_URLS_METADATA_KEY]: removedUrls,
          },
        });
      } else {
        await mergeChatRoomMessageMetadataKeys({
          client: tx,
          messageId,
          patch: { [REMOVED_UNFURL_URLS_METADATA_KEY]: removedUrls },
        });
        await deleteChatRoomMessageMetadataKeys({
          client: tx,
          messageId,
          keys: ["unfurls"],
        });
      }

      shouldPublish = true;
      return nextMessage;
    });

    if (shouldPublish) {
      // The snapshot belongs to the removed card only (ADR 0030). Off the
      // response path, and not gated on the realtime publish succeeding.
      waitUntil(
        runAsBackgroundWork(() =>
          deleteChatRoomUnfurlSnapshotsIfOwned(
            [removedImageUrl],
            id,
            messageId,
          ),
        ),
      );
      afterResponse(() => publishChatRoomMessageRealtime(message, "unfurl"));
    }

    return ok(
      c,
      chatRoomMessageSchema.parse(
        mapChatRoomMessage(
          await withChatRoomReplyCount(prisma, message),
          userContext.userId,
        ),
      ),
    );
  });
}
