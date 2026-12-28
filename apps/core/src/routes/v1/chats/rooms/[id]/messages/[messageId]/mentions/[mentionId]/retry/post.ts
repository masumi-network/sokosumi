import { createRoute, z } from "@hono/zod-openapi";

import { afterResponse } from "@/helpers/after-response";
import {
  chatMessageSource,
  isDirectChatUser,
} from "@/helpers/chat-message-source";
import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";
import { badRequest, conflict, forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { chatRoomMessageSchema } from "@/schemas/chat-room.schema";
import { dispatchChatRoomMention } from "@/services/chat-room-coworker-dispatch.service";
import {
  mentionTurnProvenance,
  releaseFailedTurnForRetry,
} from "@/services/chat-room-mention-state";

import {
  chatRoomMessageInclude,
  mapChatRoomMessage,
  requireChatRoomUserWriteAccess,
  withChatRoomReplyCount,
} from "../../../../../../helpers";
import { assertChatRoomContentMessage } from "../../../../../../membership-status";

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
  mentionId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "mentionId", in: "path" },
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
});

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "post",
    path: "/{id}/messages/{messageId}/mentions/{mentionId}/retry",
    description:
      "Retry a failed coworker @mention on a room message you authored. Reuses the existing mention row and dispatches again.",
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
    },
    responses: {
      200: jsonSuccessResponse(
        chatRoomMessageSchema,
        "Failed mention reset and redispatched",
      ),
      400: jsonErrorResponse("Invalid request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Mention not found"),
      409: jsonErrorResponse("Mention is not failed or its Network is stale"),
      500: jsonErrorResponse("Internal Server Error"),
      503: jsonErrorResponse("Preprod is paused or unavailable"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id, messageId, mentionId } = c.req.valid("param");

    const message = await prisma.$transaction(async (tx) => {
      await requireChatRoomUserWriteAccess(id, userContext.userId, tx);
      const existing = await tx.chatRoomMessage.findFirst({
        where: { id: messageId, roomId: id },
        select: {
          id: true,
          deletedAt: true,
          senderUserId: true,
          metadata: true,
        },
      });
      if (!existing) {
        throw notFound("Message not found");
      }
      if (existing.deletedAt != null) {
        throw badRequest("Cannot retry a mention on a deleted message");
      }

      assertChatRoomContentMessage(existing.metadata);

      if (existing.senderUserId !== userContext.userId) {
        throw forbidden("You can only retry mentions you authored");
      }

      const direct =
        isDirectChatUser(userContext) &&
        chatMessageSource(existing.metadata) === null;
      const [reset] = await tx.chatRoomMention.updateManyAndReturn({
        where: {
          id: mentionId,
          messageId,
          status: "failed",
          // A local runtime may already have run a started turn.
          runtimeStartedAt: null,
          ...(!direct
            ? {
                OR: [
                  { coworker: null },
                  { coworker: { chatRuntimeOwnerUserId: null } },
                ],
              }
            : {}),
        },
        data: {
          status: "pending",
          error: null,
          runtimeQueuedUntil: null,
          runtimeKeyId: null,
          runtimeRunnerId: null,
          runtimeLeaseExpiresAt: null,
        },
        select: { network: true, preprodGeneration: true },
      });
      if (!reset) {
        const mention = await tx.chatRoomMention.findFirst({
          where: { id: mentionId, messageId },
          select: {
            id: true,
            runtimeStartedAt: true,
            coworker: { select: { chatRuntimeOwnerUserId: true } },
          },
        });
        if (!mention) {
          throw notFound("Mention not found");
        }
        if (!direct && mention.coworker?.chatRuntimeOwnerUserId) {
          throw forbidden(
            "Only the Coworker's owner can retry it from Sokosumi chat",
          );
        }
        if (mention.runtimeStartedAt) {
          throw conflict(
            "This request may already have run on the Coworker's computer. Ask again in a new message.",
          );
        }
        throw conflict("Mention is not failed");
      }
      // A refusal rolls back the reset without releasing the previous turn.
      const provenance = await mentionTurnProvenance(reset, tx);
      await releaseFailedTurnForRetry(tx, mentionId, provenance);

      return tx.chatRoomMessage.findUniqueOrThrow({
        where: { id: messageId },
        include: chatRoomMessageInclude,
      });
    });

    // One callback, in order: the pending snapshot must go out before dispatch
    // can publish sent or completed, or the older snapshot would overwrite them.
    // Background work: its events never land on this request's event.
    afterResponse(async () => {
      await publishChatRoomMessageRealtime(message, "mention_status");
      await dispatchChatRoomMention(mentionId);
    });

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
