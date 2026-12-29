import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminCmoReviewFlagRequestSchema,
  adminCmoReviewFlagResponseSchema,
  adminCmoReviewPostParamsSchema,
} from "@/schemas/admin-cmo-review.schema";
import {
  flagAdminCmoReviewPost,
  resolveReviewActor,
} from "@/services/cmo-admin-review.service";

const route = createRoute({
  method: "post",
  path: "/{postId}/flag",
  operationId: "flagAdminCmoReviewPost",
  description:
    "Hand an upcoming CMO social post to a person with the decision they have to make (admin only). It shows under 'Needs a human call' on the review page until someone approves, rewrites, remakes, replaces its media or cancels it. Flagging does not hold the post: a scheduled one still goes out at its time.",
  tags: ["Admin"],
  request: {
    params: adminCmoReviewPostParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: adminCmoReviewFlagRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminCmoReviewFlagResponseSchema,
      "Post flagged for a human call",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found - social post not found"),
    409: jsonErrorResponse(
      "Conflict - post cannot be flagged or changed concurrently",
    ),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const admin = requireAdminAuthContext(c.var.authContext);
    const { postId } = c.req.valid("param");
    const { note } = c.req.valid("json");
    const data = await flagAdminCmoReviewPost(postId, {
      note,
      actor: await resolveReviewActor(admin),
    });
    return ok(c, adminCmoReviewFlagResponseSchema.parse(data));
  });
}
