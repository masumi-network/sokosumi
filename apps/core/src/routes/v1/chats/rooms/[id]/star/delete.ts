import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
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
    method: "delete",
    path: "/{id}/star",
    description: "Unstar an organization chat room for the current user.",
    tags: ["Chat Rooms"],
    request: {
      params: roomParamsSchema,
    },
    responses: {
      200: jsonSuccessResponse(chatRoomSchema, "Chat room unstarred"),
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

    const room = await requireChatRoomUserAccess(
      id,
      userContext.userId,
      prisma,
    );

    await prisma.chatRoomUserMember.update({
      where: {
        roomId_userId: {
          roomId: room.id,
          userId: userContext.userId,
        },
      },
      data: { starredAt: null },
    });

    return ok(c, await roomSidebarPayload(room, userContext.userId, prisma));
  });
}
