import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";

import { payloadTooLarge } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  seoTaskGoogleAnalyticsReadSchema,
  seoTaskGoogleAnalyticsReplySchema,
} from "@/schemas/seo-task-google-analytics.schema";
import { readSeoTaskGoogleAnalytics } from "@/services/seo-task-google-analytics.service";

const MAX_BODY_BYTES = 64 * 1024;

const route = createRoute({
  method: "post",
  path: "/{id}/integrations/google-analytics/reads",
  tags: ["Tasks"],
  description:
    "Run one GA4 runReport or runFunnelReport for the configured SEO worker on the audit's approved property. Core keeps the Google account and every credential. Without approved property totals, each report filters on the audit pages' paths and names no other page dimension.",
  request: {
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      required: true,
      content: {
        "application/json": { schema: seoTaskGoogleAnalyticsReadSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      seoTaskGoogleAnalyticsReplySchema,
      "Google's HTTP status with its native runReport JSON or the counted funnel steps",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse(
      "Conflict. Branch on `kind`: task_context_changed, seo_ga4_not_connected, seo_ga4_reconnect, seo_ga4_property or seo_ga4_unavailable.",
    ),
    413: jsonErrorResponse("Payload Too Large"),
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("The Task used its Google Analytics read budget"),
    502: jsonErrorResponse(
      "Bad Gateway. `kind` seo_ga4_response_too_large means Google answered with more than Core forwards.",
    ),
    503: jsonErrorResponse("Google Analytics could not be read. Retry."),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.use(
    "/:id/integrations/google-analytics/reads",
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
      await readSeoTaskGoogleAnalytics(
        c.var.authContext,
        c.req.valid("param").id,
        c.req.valid("json"),
      ),
    );
  });
}
