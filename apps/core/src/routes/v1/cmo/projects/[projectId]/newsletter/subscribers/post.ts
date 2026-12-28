import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  addCmoNewsletterSubscriberRequestSchema,
  cmoNewsletterStateSchema,
} from "@/schemas/cmo-newsletter.schema";
import { addCmoNewsletterSubscriber } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/newsletter/subscribers",
  operationId: "addCmoNewsletterSubscriberForProject",
  tags: ["CMO"],
  description:
    "Add one subscriber to this CMO Project's newsletter with an explicit opt-in consent choice (ASK sends a confirmation email; CONFIRMED marks active immediately).",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: addCmoNewsletterSubscriberRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoNewsletterStateSchema, "Subscriber added"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Newsletter not set up yet"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
    429: jsonErrorResponse("Too Many Requests"),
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
        await addCmoNewsletterSubscriber(
          { userId, projectId },
          body,
          c.req.raw,
        ).catch(rethrow),
      ),
    );
  });
}
