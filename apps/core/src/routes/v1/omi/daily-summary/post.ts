import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  nullableOmiDailySummarySchema,
  omiDailySummaryRequestSchema,
} from "@/schemas/omi.schema";
import {
  generateOmiDailySummary,
  requireOmiBetaUser,
} from "@/services/omi.service";

const route = createRoute({
  method: "post",
  path: "/daily-summary",
  tags: ["Omi"],
  description:
    "Regenerate the 'Summary of the day' across all Omi snippets recorded on the requested local date.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: omiDailySummaryRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      nullableOmiDailySummarySchema,
      "Daily summary regenerated",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    await requireOmiBetaUser(userId);
    const { date } = c.req.valid("json");
    const summary = await generateOmiDailySummary(userId, date);
    return ok(c, nullableOmiDailySummarySchema.parse(summary));
  });
}
