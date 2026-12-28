import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoSeoSuggestionParamsSchema,
  cmoSeoSuggestionSchema,
  cmoSeoSuggestionTextRequestSchema,
} from "@/schemas/cmo-seo.schema";
import { setCmoSeoSuggestionText } from "@/services/cmo-seo-status.service";

const route = createRoute({
  method: "put",
  path: "/projects/{projectId}/seo/suggestions/{id}/text",
  operationId: "setCmoSeoSuggestionTextForProject",
  tags: ["CMO"],
  description:
    "Replaces the new text of a page change that still waits on the owner's OK with the owner's own wording.",
  request: {
    params: cmoSeoSuggestionParamsSchema,
    body: {
      content: {
        "application/json": { schema: cmoSeoSuggestionTextRequestSchema },
      },
      required: true,
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoSeoSuggestionSchema, "The suggestion"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("No such suggestion"),
    409: jsonErrorResponse("The wording changed, or the change is not open"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId, id } = c.req.valid("param");
    const { newText, seenNewText } = c.req.valid("json");
    return ok(
      c,
      await setCmoSeoSuggestionText(
        { userId, projectId },
        id,
        newText,
        seenNewText,
      ).catch(rethrow),
    );
  });
}
