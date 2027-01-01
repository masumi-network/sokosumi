import { createRoute, z } from "@hono/zod-openapi";
import { claimCmoReferral } from "@/helpers/cmo-waitlist";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";

const claimCmoReferralRequestSchema = z
  .object({
    code: z.string().trim().min(3).max(80),
  })
  .openapi("ClaimCmoReferralRequest");

const claimCmoReferralResponseSchema = z
  .object({
    claimed: z.literal(true),
    alreadyClaimed: z.boolean(),
  })
  .openapi("ClaimCmoReferralResponse");

const route = createRoute({
  method: "post",
  path: "/referral/claim",
  operationId: "claimCmoReferral",
  tags: ["CMO"],
  description:
    "Claims an in-app CMO.XYZ referral code for the signed-in recipient, unlocking their first month free and crediting the referrer when they subscribe.",
  request: {
    body: {
      content: {
        "application/json": { schema: claimCmoReferralRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      claimCmoReferralResponseSchema,
      "Referral claimed",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Referral link not found"),
    409: jsonErrorResponse(
      "Cannot use own referral link, or changed by another request",
    ),
    422: jsonErrorResponse("Validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { code } = c.req.valid("json");
    const result = await claimCmoReferral(userId, code);
    return ok(c, claimCmoReferralResponseSchema.parse(result));
  });
}
