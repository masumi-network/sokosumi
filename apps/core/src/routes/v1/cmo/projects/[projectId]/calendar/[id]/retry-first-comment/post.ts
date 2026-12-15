import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { requireOverview, rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoOverviewSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";
import { retryCmoFirstComment } from "@/services/social-post-publisher.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/calendar/{id}/retry-first-comment",
  operationId: "retryCmoFirstCommentForProject",
  tags: ["CMO"],
  description:
    "Retry only the saved first comment of a live CMO post after confirmed failure. Requires an owner or admin.",
  request: {
    params: cmoProjectParamsSchema.extend({ id: z.uuid() }),
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ revision: z.number().int().nonnegative() }),
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      cmoOverviewSchema,
      "Updated calendar with the delivery outcome",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    409: jsonErrorResponse(
      "The post, account or comment is no longer eligible for retry",
    ),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId, id } = c.req.valid("param");
    await retryCmoFirstComment({
      userId: auth.userId,
      projectId,
      postId: id,
      revision: c.req.valid("json").revision,
    }).catch(rethrow);
    return ok(
      c,
      await requireOverview(
        { userId: auth.userId, projectId },
        { canAdminRestart: hasAdminRole(auth.role) },
      ),
    );
  });
}
