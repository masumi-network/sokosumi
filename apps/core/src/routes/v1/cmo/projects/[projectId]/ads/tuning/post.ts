import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  adDecisionSchema,
  decideCmoAdChange,
} from "@/services/cmo-ad-tuning.service";
import { adReviewsResult, errors, rethrowAds } from "../helpers";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/ads/tuning",
  operationId: "decideCmoAdChange",
  tags: ["CMO"],
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: adDecisionSchema } },
    },
  },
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
        reviews: await decideCmoAdChange(target, c.req.valid("json")).catch(
          rethrowAds,
        ),
      }),
    );
  });
}
