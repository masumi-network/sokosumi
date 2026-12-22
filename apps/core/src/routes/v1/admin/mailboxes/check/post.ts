import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";
import {
  adminMailboxCheckBodySchema,
  adminMailboxCheckSchema,
} from "@/schemas/mailbox.schema";
import { planForOperator, refusalAs422, signConfirmation } from "../context";

const route = createRoute({
  method: "post",
  path: "/check",
  operationId: "checkAdminMailbox",
  tags: ["Admin"],
  description:
    "Runs every check of connecting a Resend inbox to an Organization workspace and answers what would be connected; writes nothing. A refusal is 422; `mailbox_reserved_reason_required` and `mailbox_history_reason_required` name the reason that is missing. Requires an interactive admin session that is not impersonating, read live; 404 while MAILBOX_DOMAIN is unset or the admin's email is unverified. Waits on Resend.",
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: adminMailboxCheckBodySchema } },
    },
  },
  responses: {
    200: jsonSuccessResponse(adminMailboxCheckSchema, "What to confirm"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity - invalid or refused"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const operator = requireInteractiveAdminAuthContext(c.var.authContext);
    const body = c.req.valid("json");
    const plan = await refusalAs422(() =>
      planForOperator(body, operator.userId),
    );
    return ok(
      c,
      adminMailboxCheckSchema.parse({
        ...plan,
        confirmation: signConfirmation(plan),
      }),
    );
  });
}
