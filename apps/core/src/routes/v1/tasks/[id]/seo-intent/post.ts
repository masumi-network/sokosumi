import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { intentRead, intentReply } from "@/schemas/seo-intent.schema";
import { readTaskIntent } from "@/services/seo-task-intent.service";

const route = createRoute({
  method: "post",
  path: "/{id}/seo-intent/context-v1",
  tags: ["Tasks"],
  description:
    "Compare approved audit pages against public evidence, approved one-time comparisons and the README authorized for this audit. Returns report findings only.",
  request: {
    params: z.object({ id: z.string().min(1).max(128) }),
    body: {
      required: true,
      content: { "application/json": { schema: intentRead } },
    },
  },
  responses: {
    200: jsonSuccessResponse(intentReply, "Report findings"),
    400: jsonErrorResponse("Bad request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not found"),
    409: jsonErrorResponse("Conflict"),
  },
});
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    c.header("Cache-Control", "private, no-store");
    const { release, ...data } = await readTaskIntent(
      c.var.authContext,
      c.req.valid("param").id,
      c.req.valid("json"),
      c.req.header("X-SEO-Intent-Recheck") === "1",
    );
    // Opaque permission revision for a final check after the PDF is rendered.
    // Never part of the customer report, a Task comment or the published JSON.
    if (release) c.header("X-SEO-Intent-Release", release);
    return ok(c, data);
  });
}
