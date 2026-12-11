import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoNewsletterIssueParamsSchema,
  cmoNewsletterTestSendResponseSchema,
} from "@/schemas/cmo-newsletter.schema";
import { sendCmoNewsletterTestEmail } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/newsletter/issues/{issueId}/test",
  operationId: "sendCmoNewsletterIssueTestForProject",
  tags: ["CMO"],
  description:
    "Sends a preview test email of a newsletter issue to the signed-in owner or admin's own account email using the business's verified sending domain. Blocked on test copies; does not change issue status or subscriber records.",
  request: {
    params: cmoNewsletterIssueParamsSchema,
  },
  responses: {
    200: jsonSuccessResponse(
      cmoNewsletterTestSendResponseSchema,
      "Test email sent to owner",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Issue not found"),
    409: jsonErrorResponse("Conflict"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId, issueId } = c.req.valid("param");
    return ok(
      c,
      cmoNewsletterTestSendResponseSchema.parse(
        await sendCmoNewsletterTestEmail({ userId, projectId }, issueId).catch(
          rethrow,
        ),
      ),
    );
  });
}
