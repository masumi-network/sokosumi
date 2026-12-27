import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  spotCheckInput,
  spotCheckResult,
} from "@/schemas/cmo-spot-check.schema";
import { checkCmoEvidence } from "@/services/cmo-spot-check";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/spot-check",
  operationId: "checkCmoProjectEvidence",
  tags: ["CMO"],
  description:
    "One member-requested check of a brand claim or page intent. Results are private to the requester.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: spotCheckInput } },
    },
  },
  responses: {
    200: jsonSuccessResponse(spotCheckResult, "Private spot check"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Project unavailable"),
    409: jsonErrorResponse("Page outside this site"),
  },
});
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    c.header("Cache-Control", "private, no-store");
    return ok(
      c,
      await checkCmoEvidence({ userId, projectId }, c.req.valid("json")).catch(
        rethrow,
      ),
    );
  });
}
