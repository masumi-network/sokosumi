import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { tryUseLiveLogger } from "@/lib/evlog";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireCalendar } from "@/routes/v1/cmo/helpers";
import {
  cmoCalendarQuerySchema,
  cmoCalendarSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/calendar",
  operationId: "getCmoCalendarForProject",
  tags: ["CMO"],
  description:
    "Windowed calendar, strategy, media, post revisions and production state for the Project's Cuso.",
  request: {
    params: cmoProjectParamsSchema,
    query: cmoCalendarQuerySchema,
  },
  responses: {
    200: jsonSuccessResponse(
      cmoCalendarSchema,
      "The calendar and strategy state of the Project's Cuso",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const options = c.req.valid("query");
    const calendar = await requireCalendar({ userId, projectId }, options);
    // c.json serializes here, before the first byte.
    const started = performance.now();
    const response = ok(c, calendar);
    tryUseLiveLogger()?.set({
      cmoCalendarRead: { stringifyMs: Math.round(performance.now() - started) },
    });
    return response;
  });
}
