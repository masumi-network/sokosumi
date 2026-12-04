import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  emailAutomationAnalyticsQuerySchema,
  emailAutomationAnalyticsSchema,
  emailProjectParamsSchema,
  emitEmailEventRequestSchema,
  emitEmailEventResponseSchema,
} from "@/schemas/email-automation.schema";
import { getEmailAutomationAnalytics } from "@/services/email-automations-send.service";
import { emitProjectEmailEvent } from "@/services/email-events.service";

import { emailAutomationScope } from "./context.js";

const emitEventRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/events",
    tags: ["Projects"],
    description:
      "Emit a project email event. Exits matching sequence stopConditions, triggers approved transactional templates, and enrolls active subscribers in matching active sequences.",
    request: {
      params: emailProjectParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: emitEmailEventRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        emitEmailEventResponseSchema,
        "Email event processed",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const analyticsRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/email/analytics",
    tags: ["Projects"],
    description:
      "Read transactional email and drip sequence funnel metrics (sent, delivered, opens, clicks, bounces, complaints) for a project.",
    request: {
      params: emailProjectParamsSchema,
      query: emailAutomationAnalyticsQuerySchema,
    },
    responses: {
      200: jsonSuccessResponse(
        emailAutomationAnalyticsSchema,
        "Email automation analytics",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

export function mountEmailEventAndAnalyticsRoutes(
  app: Pick<OpenAPIHonoWithAuth, "openapi">,
): void {
  app.openapi(emitEventRoute, async (c) => {
    const { id } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const result = await emitProjectEmailEvent(scope, c.req.valid("json"));
    return ok(c, emitEmailEventResponseSchema.parse(result));
  });

  app.openapi(analyticsRoute, async (c) => {
    const { id } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const result = await getEmailAutomationAnalytics(
      scope,
      c.req.valid("query"),
    );
    return ok(c, emailAutomationAnalyticsSchema.parse(result));
  });
}
