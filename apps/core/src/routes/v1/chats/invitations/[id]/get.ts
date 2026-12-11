import { createRoute, z } from "@hono/zod-openapi";

import {
  mapChatRoomInvitationFromRecord,
  normalizeInvitationEmail,
} from "@/helpers/chat-room-invitation";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  CHAT_ROOM_INVITATION_STATUS,
  chatRoomInvitationSchema,
} from "@/schemas/chat-room-invitation.schema";

const paramsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({
      param: { name: "id", in: "path" },
      example: "550e8400-e29b-41d4-a716-446655440010",
    }),
});

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "get",
    path: "/{id}",
    description:
      "Get a room invitation by id for the signed-in invitee. Requires auth; the invitation email must match the caller (normalized). Pending invites past expiry are marked expired.",
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
    },
    responses: {
      200: jsonSuccessResponse(chatRoomInvitationSchema, "Room invitation"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Invitation not found"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireUserAuthContext(c.var.authContext);
    const { id } = c.req.valid("param");
    const now = new Date();

    // No interactive transaction: access + display read do not need a shared
    // snapshot; expire mark is a single best-effort write (docs/agents/core-data-access.md#interactive-transactions-avoid-on-read-only-gets).
    const user = await prisma.user.findUnique({
      where: { id: userContext.userId },
      select: { email: true },
    });
    if (!user) {
      throw notFound("User not found");
    }
    const email = normalizeInvitationEmail(user.email);

    const row = await prisma.chatRoomGuestInvitation.findUnique({
      where: { id },
      include: {
        inviter: { select: { id: true, name: true } },
        room: {
          select: {
            id: true,
            name: true,
            organizationId: true,
            organization: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!row || normalizeInvitationEmail(row.email) !== email) {
      throw notFound("Invitation not found");
    }
    if (!row.room.organizationId) {
      throw notFound("Invitation not found");
    }

    let status = row.status;
    if (
      status === CHAT_ROOM_INVITATION_STATUS.PENDING &&
      row.expiresAt <= now
    ) {
      // Conditional so concurrent revoke/decline is not overwritten with expired.
      await prisma.chatRoomGuestInvitation.updateMany({
        where: {
          id: row.id,
          status: CHAT_ROOM_INVITATION_STATUS.PENDING,
        },
        data: { status: CHAT_ROOM_INVITATION_STATUS.EXPIRED },
      });
      status = CHAT_ROOM_INVITATION_STATUS.EXPIRED;
    }

    return ok(
      c,
      mapChatRoomInvitationFromRecord(
        row,
        {
          id: row.room.id,
          name: row.room.name,
          organizationId: row.room.organizationId,
          organizationName: row.room.organization?.name,
        },
        { status },
      ),
    );
  });
}
