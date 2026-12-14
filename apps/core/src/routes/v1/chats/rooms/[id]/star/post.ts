import { createRoute } from "@hono/zod-openapi";

import { notFound, unprocessableEntity } from "@/helpers/error";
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
    method: "post",
    path: "/{id}/star",
    description:
      "Star an organization chat room for the current user. Cannot star a muted room.",
    tags: ["Chat Rooms"],
    request: {
      params: roomParamsSchema,
    },
    responses: {
      200: jsonSuccessResponse(chatRoomSchema, "Chat room starred"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Room not found"),
      422: jsonErrorResponse("Unprocessable Entity"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");
    const starredAt = new Date();

    const room = await requireChatRoomUserAccess(
      id,
      userContext.userId,
      prisma,
    );

    const updated = await prisma.chatRoomUserMember.updateMany({
      where: {
        roomId: room.id,
        userId: userContext.userId,
        mutedAt: null,
      },
      data: { starredAt },
    });
    if (updated.count === 0) {
      const membership = await prisma.chatRoomUserMember.findUnique({
        where: {
          roomId_userId: {
            roomId: room.id,
            userId: userContext.userId,
          },
        },
        select: { mutedAt: true },
      });
      if (membership?.mutedAt != null) {
        throw unprocessableEntity("Cannot star a muted room. Unmute it first.");
      }
      throw notFound("Room not found");
    }

    return ok(c, await roomSidebarPayload(room, userContext.userId, prisma));
  });
}
