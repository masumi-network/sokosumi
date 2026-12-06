import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  cmoNewsletterStateSchema,
  putCmoNewsletterRequestSchema,
} from "@/schemas/cmo-newsletter.schema";
import { saveCmoNewsletterSettings } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "put",
  path: "/projects/{projectId}/newsletter",
  operationId: "putCmoNewsletterForProject",
  tags: ["CMO"],
  description:
    "Create or update this CMO Project's newsletter settings (name, sender name, reply-to, and optional welcome email). Owner or admin only; blocked on test copies.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: putCmoNewsletterRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoNewsletterStateSchema, "Newsletter saved"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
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
        await saveCmoNewsletterSettings({ userId, projectId }, body).catch(
          rethrow,
        ),
      ),
    );
  });
}
