import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";

import { payloadTooLarge } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  seoTaskWebAnalyticsReadSchema,
  seoWebAnalyticsReportSchema,
} from "@/schemas/seo-web-analytics.schema";
import { readSeoTaskWebAnalytics } from "@/services/seo-task-web-analytics.service";

const MAX_BODY_BYTES = 64 * 1024;

const route = createRoute({
  method: "post",
  path: "/{id}/integrations/web-analytics/reads",
  tags: ["Tasks"],
  description:
    "Read one approved web analytics source for named pages of this audit. Core keeps the key. The report has no site totals, and a metric the provider lacks is null.",
  request: {
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      required: true,
      content: {
        "application/json": { schema: seoTaskWebAnalyticsReadSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      seoWebAnalyticsReportSchema,
      "One source's numbers for the named pages",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse(
      "Conflict. Branch on `kind`: task_context_changed, seo_web_analytics_not_connected, seo_web_analytics_reconnect or seo_web_analytics_unavailable.",
    ),
    413: jsonErrorResponse("Payload Too Large"),
    422: jsonErrorResponse(
      "Unprocessable Entity. `kind` seo_web_analytics_refused means the provider refused the saved key.",
    ),
    429: jsonErrorResponse("The Task budget or the provider limit is used"),
    503: jsonErrorResponse("Web analytics could not be read. Retry."),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.use(
    "/:id/integrations/web-analytics/reads",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw payloadTooLarge(
          `Request body is too large. Maximum size is ${MAX_BODY_BYTES} bytes.`,
        );
      },
    }),
  );
  app.openapi(route, async (c) => {
    c.header("Cache-Control", "no-store");
    return ok(
      c,
      await readSeoTaskWebAnalytics(
        c.var.authContext,
        c.req.valid("param").id,
        c.req.valid("json"),
      ),
    );
  });
}
