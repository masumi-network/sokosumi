import { createRoute, z } from "@hono/zod-openapi";
import { redeemCmoVipInvite } from "@/helpers/cmo-waitlist";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";

const redeemCmoVipInviteRequestSchema = z
  .object({
    token: z.string().trim().min(4).max(120),
  })
  .openapi("RedeemCmoVipInviteRequest");

const redeemCmoVipInviteResponseSchema = z
  .object({
    redeemed: z.literal(true),
    alreadyClaimed: z.boolean(),
  })
  .openapi("RedeemCmoVipInviteResponse");

const route = createRoute({
  method: "post",
  path: "/vip-invites/redeem",
  operationId: "redeemCmoVipInvite",
  tags: ["CMO"],
  description:
    "Claims a single-use CMO.XYZ VIP skip-the-waitlist invite token for the signed-in user regardless of email or OS.",
  request: {
    body: {
      content: {
        "application/json": { schema: redeemCmoVipInviteRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      redeemCmoVipInviteResponseSchema,
      "VIP invite claimed",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Invitation not found"),
    409: jsonErrorResponse("Invitation already claimed by another account"),
    422: jsonErrorResponse("Validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { token } = c.req.valid("json");
    const result = await redeemCmoVipInvite(userId, token);
    return ok(c, redeemCmoVipInviteResponseSchema.parse(result));
  });
}
