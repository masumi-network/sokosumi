import { createRoute } from "@hono/zod-openapi";
import { normalizeInvitationEmail } from "@/helpers/chat-room-invitation";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { vendorInviteParamsSchema } from "../../../params";

const route = createRoute({
  method: "post",
  path: "/invites/{inviteId}/decline",
  operationId: "declineVendorMemberInvite",
  description:
    "Decline a pending vendor member invitation addressed to the authenticated user's verified account email.",
  tags: ["Vendors"],
  request: { params: vendorInviteParamsSchema },
  responses: {
    204: { description: "Invitation declined" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { inviteId } = c.req.valid("param");
    const userAuth = requireUserAuthContext(c.var.authContext);

    const user = await prisma.user.findUnique({
      where: { id: userAuth.userId },
      select: { email: true, emailVerified: true },
    });
    if (!user || !user.emailVerified) {
      throw notFound("Invitation not found");
    }
    const myEmail = normalizeInvitationEmail(user.email);

    const result = await prisma.vendorMemberInvite.updateMany({
      where: {
        id: inviteId,
        email: myEmail,
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      data: { status: "DECLINED", resolvedAt: new Date() },
    });

    if (result.count === 0) {
      throw notFound("Invitation not found");
    }

    return empty(c);
  });
}
