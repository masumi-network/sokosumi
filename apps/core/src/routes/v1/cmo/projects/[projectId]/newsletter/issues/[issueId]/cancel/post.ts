import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cancelCmoNewsletterIssueRequestSchema,
  cmoNewsletterIssueParamsSchema,
  cmoNewsletterStateSchema,
} from "@/schemas/cmo-newsletter.schema";
import { cancelCmoNewsletterIssue } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/newsletter/issues/{issueId}/cancel",
  operationId: "cancelCmoNewsletterIssueForProject",
  tags: ["CMO"],
  description: "Cancel a scheduled newsletter issue and return it to draft.",
  request: {
    params: cmoNewsletterIssueParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: cancelCmoNewsletterIssueRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoNewsletterStateSchema, "Issue canceled"),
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
    const { revision } = c.req.valid("json");
    return ok(
      c,
      cmoNewsletterStateSchema.parse(
        await cancelCmoNewsletterIssue(
          { userId, projectId },
          issueId,
          revision,
        ).catch(rethrow),
      ),
    );
  });
}
