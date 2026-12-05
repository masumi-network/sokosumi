import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoNewsletterIssueParamsSchema,
  cmoNewsletterStateSchema,
  sendCmoNewsletterIssueRequestSchema,
} from "@/schemas/cmo-newsletter.schema";
import { sendCmoNewsletterIssue } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/newsletter/issues/{issueId}/send",
  operationId: "sendCmoNewsletterIssueForProject",
  tags: ["CMO"],
  description:
    "Approve and send (or schedule) a newsletter issue directly from CMO's first-party screen without creating a Sokosumi approval Task (ADR 0077). Owner or admin only; blocked on test copies.",
  request: {
    params: cmoNewsletterIssueParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: sendCmoNewsletterIssueRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      cmoNewsletterStateSchema,
      "Issue sent or scheduled",
    ),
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
        await sendCmoNewsletterIssue(
          { userId, projectId },
          issueId,
          body,
        ).catch(rethrow),
      ),
    );
  });
}
