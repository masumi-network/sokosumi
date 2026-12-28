import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { hasAdminRole, requireUserAuthContext } from "@/middleware/auth";
import { requireOverview, rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoDraftParamsSchema,
  cmoOverviewSchema,
  cmoPostPostedSchema,
} from "@/schemas/cmo.schema";
import { setCmoPostPosted } from "@/services/cmo-posting-mode.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/drafts/{postId}/posted",
  operationId: "setCmoPostPostedForProject",
  tags: ["CMO"],
  description:
    "Owners and admins mark a post they put on its network themselves, with its link when they have it, or take the mark back. A marked post reads as published and Core never sends it. Refused for a post Cuso sent or has scheduled.",
  request: {
    params: cmoDraftParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: cmoPostPostedSchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoOverviewSchema, "Post marked"),
    400: jsonErrorResponse("The link is not on the post's network"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet, or no such post"),
    409: jsonErrorResponse("Cuso sends this post, or it changed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const { projectId, postId } = c.req.valid("param");
    const { posted, url } = c.req.valid("json");
    await setCmoPostPosted({
      userId: auth.userId,
      projectId,
      postId,
      posted,
      url,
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
