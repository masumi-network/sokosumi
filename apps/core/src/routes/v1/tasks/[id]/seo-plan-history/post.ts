import { createRoute, z } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireCoworkerAuthContext } from "@/middleware/auth";
import { seoTaskCorrectionsRequestSchema } from "@/schemas/seo-task-corrections.schema";
import { seoTaskPlanHistorySchema } from "@/schemas/seo-task-plan-history.schema";
import { readSeoTaskPlanHistory } from "@/services/seo-task-plan-history.service";

const route = createRoute({
  method: "post",
  path: "/{id}/seo-plan-history/context-v1",
  tags: ["Tasks"],
  description:
    "Read same-site plan history and impact verdicts for the running full-audit Task. Only the configured SEO worker can read this context.",
  request: {
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      required: true,
      content: {
        "application/json": { schema: seoTaskCorrectionsRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      seoTaskPlanHistorySchema,
      "Prior plan and impact verdicts for the strategy plan",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireCoworkerAuthContext(c.var.authContext);
    c.header("Cache-Control", "no-store");
    return ok(
      c,
      await readSeoTaskPlanHistory(
        auth,
        c.req.valid("param").id,
        c.req.valid("json").expectedContext,
      ),
    );
  });
}
