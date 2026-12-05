import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  cmoNewsletterImportResponseSchema,
  importCmoNewsletterSubscribersRequestSchema,
} from "@/schemas/cmo-newsletter.schema";
import { importCmoNewsletterSubscribers } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/newsletter/subscribers/import",
  operationId: "importCmoNewsletterSubscribersForProject",
  tags: ["CMO"],
  description:
    "Import subscribers from CSV into this CMO Project's newsletter with an explicit opt-in consent choice (ASK or CONFIRMED).",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: importCmoNewsletterSubscribersRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      cmoNewsletterImportResponseSchema,
      "Subscribers imported",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Newsletter not set up yet"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const body = c.req.valid("json");
    return ok(
      c,
      cmoNewsletterImportResponseSchema.parse(
        await importCmoNewsletterSubscribers(
          { userId, projectId },
          body,
          c.req.raw,
        ).catch(rethrow),
      ),
    );
  });
}
