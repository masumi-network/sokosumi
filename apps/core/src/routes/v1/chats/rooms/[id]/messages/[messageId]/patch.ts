import { createRoute } from "@hono/zod-openapi";
import { waitUntil } from "@vercel/functions";

import {
  chatMessageSource,
  DELEGATED_USER_CHAT_SOURCE,
  isDirectChatUser,
} from "@/helpers/chat-message-source";
import { rewriteChatNotificationPreviews } from "@/helpers/chat-notification-fanout";
import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";
import { forbidden, notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  chatRoomMessageSchema,
  updateChatRoomMessageRequestSchema,
} from "@/schemas/chat-room.schema";
import { requeueEditedChatMessageSignal } from "@/services/chat-message-signals.service";
import { scheduleChatRoomMessageUnfurls } from "@/services/chat-room-message-unfurl.service";

import {
  chatRoomMessageInclude,
  mapChatRoomMessage,
  mergeChatRoomMessageMetadata,
  requireChatRoomUserWriteAccess,
  withChatRoomReplyCount,
} from "../../../helpers";
import { assertChatRoomContentMessage } from "../../../membership-status";
import { roomMessageParamsSchema } from "../../../params";

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "patch",
    path: "/{id}/messages/{messageId}",
    description: "Edit the content of a room message you authored.",
    tags: ["Chat Rooms"],
    request: {
      params: roomMessageParamsSchema,
      body: {
        content: {
          "application/json": {
            schema: updateChatRoomMessageRequestSchema,
          },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(chatRoomMessageSchema, "Room message updated"),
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

    let contentChanged = false;

    const message = await prisma.$transaction(async (tx) => {
      await requireChatRoomUserWriteAccess(id, userContext.userId, tx);

      const existing = await tx.chatRoomMessage.findFirst({
        where: {
          id: messageId,
          roomId: id,
        },
        include: chatRoomMessageInclude,
      });

      if (!existing) {
        throw notFound("Message not found");
      }

      assertChatRoomContentMessage(existing.metadata);

      if (existing.senderCoworkerId) {
        throw forbidden("Coworker messages cannot be edited");
      }

      if (existing.senderUserId !== userContext.userId) {
        throw forbidden("You can only edit your own messages");
      }

      if (existing.deletedAt != null) {
        throw forbidden("Deleted messages cannot be edited");
      }

      if (existing.content === body.content) {
        return existing;
      }

      contentChanged = true;

      return tx.chatRoomMessage.update({
        where: { id: messageId },
        data: {
          content: body.content,
          editedAt: new Date(),
          ...(!isDirectChatUser(userContext) &&
          chatMessageSource(existing.metadata) === null
            ? {
                metadata: {
                  ...mergeChatRoomMessageMetadata(existing.metadata, null),
                  source: DELEGATED_USER_CHAT_SOURCE,
                },
              }
            : {}),
        },
        include: chatRoomMessageInclude,
      });
    });

    // awaited-publish: Full-DTO events are incoming-wins on the client; a detached copy that lands after
    // awaited-publish: a later edit or delete of this message would overwrite it. Keep them in request order.
    await publishChatRoomMessageRealtime(message, "update");

    if (contentChanged) {
      // The row would otherwise keep what the message used to say. The ids
      // come off the row: a uuid the caller wrote in capitals still matches
      // the message, and would match no notification.
      await rewriteChatNotificationPreviews({
        roomId: message.roomId,
        messageId: message.id,
      });
      waitUntil(
        runAsBackgroundWork(() => scheduleChatRoomMessageUnfurls(message.id)),
      );
      waitUntil(
        runAsBackgroundWork(() => requeueEditedChatMessageSignal(message.id)),
      );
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
