import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { omiSyncResultSchema } from "@/schemas/omi.schema";
import {
  requireOmiBetaUser,
  syncOmiConversations,
} from "@/services/omi.service";

const route = createRoute({
  method: "post",
  path: "/sync",
  tags: ["Omi"],
  description:
    "Pull latest conversations from the Omi Developer API, summarize new snippets, and refresh affected daily summaries.",
  responses: {
    200: jsonSuccessResponse(omiSyncResultSchema, "Sync completed"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    503: jsonErrorResponse("Omi Developer API is not configured"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    await requireOmiBetaUser(userId);
    const result = await syncOmiConversations(userId);
    return ok(c, omiSyncResultSchema.parse(result));
  });
}
