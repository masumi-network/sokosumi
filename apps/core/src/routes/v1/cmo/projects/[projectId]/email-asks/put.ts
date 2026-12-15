import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { setCusoEmailAsks } from "@/services/cuso-email-asks.service";

const body = z
  .object({
    enabled: z.boolean().optional().openapi({
      description:
        "Whether Cuso also emails this member his asks that need them.",
    }),
    recoveryEmails: z.boolean().optional().openapi({
      description:
        "Whether this person gets Cuso's reminders about an unfinished hiring step, for every Cuso they hired. On by default.",
    }),
  })
  .refine(
    (choice) =>
      choice.enabled !== undefined || choice.recoveryEmails !== undefined,
    { message: "Send enabled, recoveryEmails or both" },
  )
  .openapi("CmoEmailAsks");

const saved = z
  .object({
    enabled: z.boolean(),
    recoveryEmails: z.boolean(),
  })
  .openapi("CmoEmailAsksSaved");

const route = createRoute({
  method: "put",
  path: "/projects/{projectId}/email-asks",
  operationId: "setCmoEmailAsksForProject",
  tags: ["CMO"],
  description:
    "Turns the signed-in member's asks by email from the Project's Cuso on or off, and their reminders about unfinished hiring steps. Asks: each ask that needs them (a strategy to approve, posts waiting for an OK) also comes as an email they can reply to; off by default. Reminders: Cuso emails the person who hired him when a step waits; on by default, for every Cuso they hired.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: { "application/json": { schema: body } },
    },
  },
  responses: {
    200: jsonSuccessResponse(saved, "The member's choices"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    422: jsonErrorResponse("No choice in the body"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const choice = c.req.valid("json");
    const result = await setCusoEmailAsks({ userId, projectId }, choice).catch(
      rethrow,
    );
    return ok(c, result);
  });
}
