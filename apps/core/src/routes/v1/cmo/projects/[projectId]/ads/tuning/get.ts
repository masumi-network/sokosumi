import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { cmoAdReviews } from "@/services/cmo-ad-tuning.service";
import { adReviewsResult, errors, rethrowAds } from "../helpers";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/ads/tuning",
  operationId: "listCmoAdReviews",
  tags: ["CMO"],
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(adReviewsResult, "Weekly Search reviews"),
    422: jsonErrorResponse("Unprocessable Entity"),
    ...errors,
  },
});
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const target = { userId, ...c.req.valid("param") };
    return ok(
      c,
      adReviewsResult.parse({
        reviews: await cmoAdReviews(target).catch(rethrowAds),
      }),
    );
  });
}
