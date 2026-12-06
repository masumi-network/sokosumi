import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoProjectParamsSchema,
  cmoRegenerateMediaBodySchema,
  cmoRegenerateMediaResponseSchema,
  cmoUpdateIdParamsSchema,
} from "@/schemas/cmo.schema";
import { regenerateCmoCalendarMedia } from "@/services/cmo-strategy.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/calendar/{id}/regenerate-visual",
  operationId: "regenerateCmoCalendarEntryVisualForProject",
  tags: ["CMO"],
  description:
    "Starts a fresh picture or video render for one unsent calendar piece (and any shared-video siblings), with optional owner direction. Refuses published posts, live jobs, and pieces past the remake cap.",
  request: {
    params: cmoProjectParamsSchema.extend(cmoUpdateIdParamsSchema.shape),
    body: {
      required: false,
      content: {
        "application/json": {
          schema: cmoRegenerateMediaBodySchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      cmoRegenerateMediaResponseSchema,
      "Fresh visual generation queued",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Piece not found"),
    409: jsonErrorResponse(
      "Piece already published, job running, no visual, or remake cap reached",
    ),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId, id } = c.req.valid("param");
    const contentType = c.req.header("content-type") ?? "";
    const rawBody = contentType.includes("application/json")
      ? await c.req.json().catch(() => ({}))
      : {};
    const parsedBody = cmoRegenerateMediaBodySchema.safeParse(rawBody);
    const feedback = parsedBody.success ? parsedBody.data.feedback : undefined;
    const result = await regenerateCmoCalendarMedia({
      userId,
      projectId,
      entryId: id,
      feedback,
    }).catch(rethrow);
    return ok(c, cmoRegenerateMediaResponseSchema.parse(result));
  });
}
