import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { metaPreviewSchema } from "@/lib/ads/meta-ads";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { previewCmoMetaAd } from "@/services/cmo-ads.service";
import { errors, rethrowAds } from "../helpers";

const result = z
  .object({
    preview: metaPreviewSchema,
    campaign: z
      .object({
        accountId: z.string(),
        campaignId: z.string(),
        pageId: z.string(),
        dailyBudget: z.number(),
        status: z.string(),
      })
      .nullable(),
  })
  .openapi("CmoMetaPreview");
const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/ads/meta",
  operationId: "previewCmoMetaAd",
  tags: ["CMO"],
  request: {
    params: cmoProjectParamsSchema,
    query: z.object({ entryId: z.string().min(1) }),
  },
  responses: {
    200: jsonSuccessResponse(result, "Meta ad preview"),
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
      result.parse(
        await previewCmoMetaAd(target, c.req.valid("query").entryId).catch(
          rethrowAds,
        ),
      ),
    );
  });
}
