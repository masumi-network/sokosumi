import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoNewsletterIssueParamsSchema,
  cmoNewsletterStateSchema,
  updateCmoNewsletterIssueRequestSchema,
} from "@/schemas/cmo-newsletter.schema";
import { updateCmoNewsletterIssue } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "patch",
  path: "/projects/{projectId}/newsletter/issues/{issueId}",
  operationId: "updateCmoNewsletterIssueForProject",
  tags: ["CMO"],
  description:
    "Edit a draft or needs-approval newsletter issue using optimistic revision concurrency.",
  request: {
    params: cmoNewsletterIssueParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: updateCmoNewsletterIssueRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoNewsletterStateSchema, "Issue updated"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Issue not found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId, issueId } = c.req.valid("param");
    const body = c.req.valid("json");
    return ok(
      c,
      cmoNewsletterStateSchema.parse(
        await updateCmoNewsletterIssue(
          { userId, projectId },
          issueId,
          body,
        ).catch(rethrow),
      ),
    );
  });
}
