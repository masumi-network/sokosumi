import { createRoute, z } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminSokoBotMessageRequestSchema,
  adminSokoBotMessageSchema,
} from "@/schemas/admin-soko-bot-post.schema";
import { postAdminSokoBotMessage } from "@/services/soko-bot-admin-post.service";

import {
  chatRoomMessageInclude,
  mapChatRoomMessage,
  withChatRoomReplyCounts,
} from "../../../../../../chats/rooms/helpers";
import { botParams } from "../../../../helpers.js";

const paramsSchema = botParams.extend({
  roomId: z
    .string()
    .uuid()
    .openapi({ param: { name: "roomId", in: "path" } }),
});

const route = createRoute({
  method: "post",
  path: "/{sokoBotId}/chats/{roomId}/messages",
  operationId: "postAdminSokoBotChatMessage",
  description: [
    "Post a message as the Soko Bot in one of its rooms, as if the bot wrote it: realtime, unread state and notifications follow as for any bot message.",
    "`fileId` attaches the card of a file in the bot's Drive (see `/files`). One message per `operationId`; a replay returns it with `replayed: true`.",
    "Recorded as a POST_MESSAGE admin action.",
  ].join("\n"),
  tags: ["Admin"],
  request: {
    params: paramsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: adminSokoBotMessageRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(adminSokoBotMessageSchema, "Posted message"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const operator = requireAdminAuthContext(c.var.authContext);
    const { sokoBotId, roomId } = c.req.valid("param");
    const body = c.req.valid("json");
    const { messageId, replayed } = await postAdminSokoBotMessage({
      sokoBotId,
      roomId,
      operatorId: operator.userId,
      requestId: c.var.requestId,
      ...body,
    });
    const posted = await prisma.chatRoomMessage.findUniqueOrThrow({
      where: { id: messageId },
      include: chatRoomMessageInclude,
    });
    const [message = { ...posted, threadReplyCount: 0 }] =
      await withChatRoomReplyCounts(prisma, [posted]);
    return ok(
      c,
      adminSokoBotMessageSchema.parse({
        message: mapChatRoomMessage(message),
        replayed,
      }),
    );
  });
}
