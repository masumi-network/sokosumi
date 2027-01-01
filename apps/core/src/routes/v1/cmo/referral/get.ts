import { createRoute, z } from "@hono/zod-openapi";
import { getOrCreateCmoReferral } from "@/helpers/cmo-waitlist";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";

const cmoReferralSummarySchema = z
  .object({
    referralCode: z.string(),
    shareUrl: z.string().url(),
    referralsCount: z.number().int().nonnegative(),
    rewardedCount: z.number().int().nonnegative(),
  })
  .openapi("CmoReferralSummary");

const route = createRoute({
  method: "get",
  path: "/referral",
  operationId: "getCmoReferral",
  tags: ["CMO"],
  description:
    "Returns (or provisions) the signed-in user's personal CMO.XYZ share link and referral reward counts.",
  responses: {
    200: jsonSuccessResponse(cmoReferralSummarySchema, "Referral summary"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Waitlist table not found"),
    409: jsonErrorResponse("Changed by another request; try again"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const summary = await getOrCreateCmoReferral(userId);
    return ok(c, cmoReferralSummarySchema.parse(summary));
  });
}
