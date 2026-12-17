import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoGenerateCalendarEntryResponseSchema,
  cmoProjectParamsSchema,
  cmoUpdateIdParamsSchema,
} from "@/schemas/cmo.schema";
import { generateCmoCalendarEntry } from "@/services/cmo-strategy.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/calendar/{id}/generate",
  operationId: "generateCmoCalendarEntryForProject",
  tags: ["CMO"],
  description:
    "Pulls a planned calendar piece ahead of the rolling 7-day generation window and queues immediate writing, visual rendering, and scheduling for it (and any shared-video parent). With action=retryCommercial the id is a failed weekly commercial job UUID and an owner or admin can retry it.",
  request: {
    params: cmoProjectParamsSchema.extend(cmoUpdateIdParamsSchema.shape),
    query: z.object({ action: z.literal("retryCommercial").optional() }),
  },
  responses: {
    200: jsonSuccessResponse(
      cmoGenerateCalendarEntryResponseSchema,
      "Calendar piece queued for immediate generation",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Piece not found"),
    409: jsonErrorResponse("Piece already published or paused"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId, id } = c.req.valid("param");
    const result = await generateCmoCalendarEntry({
      userId,
      projectId,
      entryId: id,
      ...c.req.valid("query"),
    }).catch(rethrow);
    return ok(c, cmoGenerateCalendarEntryResponseSchema.parse(result));
  });
}
