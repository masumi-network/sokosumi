import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { omiDateStringSchema, omiOverviewSchema } from "@/schemas/omi.schema";
import { getOmiOverview, requireOmiBetaUser } from "@/services/omi.service";

const querySchema = z.object({
  date: omiDateStringSchema.optional(),
});

const route = createRoute({
  method: "get",
  path: "/",
  tags: ["Omi"],
  description:
    "Retrieve Omi voice snippets, daily summary, available days, and stats for the authorized beta user.",
  request: {
    query: querySchema,
  },
  responses: {
    200: jsonSuccessResponse(omiOverviewSchema, "Retrieve Omi overview"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    await requireOmiBetaUser(userId);
    const { date } = c.req.valid("query");
    const overview = await getOmiOverview(userId, date);
    return ok(c, omiOverviewSchema.parse(overview));
  });
}
