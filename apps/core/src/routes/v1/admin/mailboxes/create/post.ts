import { createRoute } from "@hono/zod-openapi";

import { getEnv } from "@/config/env";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";
import {
  adminMailboxCreateBodySchema,
  adminMailboxCreatedSchema,
} from "@/schemas/mailbox.schema";
import { createMailbox } from "@/services/mailbox-create.service";
import {
  organizationWorkspaceId,
  recheckOperator,
  refusalAs422,
} from "../context";

const route = createRoute({
  method: "post",
  path: "/create",
  operationId: "createAdminMailbox",
  tags: ["Admin"],
  description:
    "Creates a Resend inbox on MAILBOX_DOMAIN and a Mailbox for it in an Organization workspace, with its first member. Refuses with 422 an address that a Mailbox or Resend already has, and never takes over an existing inbox; `mailbox_reserved_reason_required` asks for a reason to use a reserved address. When Resend does not confirm the inbox, the Mailbox stays unreadable until an operator releases it. Requires an interactive admin session that is not impersonating, read live; 404 while MAILBOX_DOMAIN is unset or the admin's email is unverified. Waits on Resend.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: adminMailboxCreateBodySchema },
      },
    },
  },
  responses: {
    201: jsonSuccessResponse(adminMailboxCreatedSchema, "The new Mailbox"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity - invalid or refused"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const operator = requireInteractiveAdminAuthContext(c.var.authContext);
    const { organizationId, allowReserved, ...body } = c.req.valid("json");
    const mailbox = await refusalAs422(async () =>
      createMailbox(
        {
          ...body,
          workspaceId: await organizationWorkspaceId(organizationId),
          allowReserved: allowReserved ?? null,
          operatorUserId: operator.userId,
        },
        getEnv(),
        recheckOperator(operator),
      ),
    );
    return created(c, adminMailboxCreatedSchema.parse(mailbox));
  });
}
