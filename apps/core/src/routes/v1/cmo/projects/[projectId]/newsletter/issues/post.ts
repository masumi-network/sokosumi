import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  cmoNewsletterStateSchema,
  createCmoNewsletterIssueRequestSchema,
} from "@/schemas/cmo-newsletter.schema";
import { createCmoNewsletterIssue } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/newsletter/issues",
  operationId: "createCmoNewsletterIssueForProject",
  tags: ["CMO"],
  description:
    "Create a draft newsletter issue from text or from a drafted newsletter calendar piece.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: createCmoNewsletterIssueRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoNewsletterStateSchema, "Issue created"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Newsletter not set up yet"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const body = c.req.valid("json");
    return ok(
      c,
      cmoNewsletterStateSchema.parse(
        await createCmoNewsletterIssue({ userId, projectId }, body).catch(
          rethrow,
        ),
      ),
    );
  });
}
