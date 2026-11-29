import { createRoute } from "@hono/zod-openapi";
import { conflict } from "@/helpers/error";
import { requireMainnetMasumiPayment } from "@/helpers/mainnet-masumi-payment";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  createNetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import {
  adminTaskPaymentClaimActionResultSchema,
  adminTaskPaymentClaimIdParamSchema,
  reviewedTaskPaymentClaimActionBodySchema,
} from "@/schemas/admin-task-payment-claim.schema";
import { retryReviewedTaskPaymentClaim } from "@/services/task-payment-claim.service";

const route = createRoute({
  method: "post",
  path: "/{id}/retry",
  operationId: "retryAdminTaskPaymentClaim",
  description:
    "Move a reviewed task payment claim back to the normal retry queue (admin only).",
  tags: ["Admin"],
  request: {
    params: adminTaskPaymentClaimIdParamSchema,
    body: {
      // Without this, @hono/zod-openapi skips body validation entirely when the
      // request carries no JSON content-type — the mandatory operator `reason`
      // would go unvalidated while the handler still mutates claim state.
      required: true,
      content: {
        "application/json": {
          schema: reviewedTaskPaymentClaimActionBodySchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(
      adminTaskPaymentClaimActionResultSchema,
      "Task payment claim retry scheduled",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    409: jsonErrorResponse("Conflict - claim is not available for review"),
    422: jsonErrorResponse("Unprocessable Entity - validation failed"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const operator = requireAdminAuthContext(c.var.authContext);
    requireMainnetMasumiPayment(c.var.networkScope);
    // On the split layout the Mainnet scope below reaches Mainnet's own claims:
    // a request naming a Network the middleware refused gets its refusal first.
    if (!networkUsesSharedSchema()) void c.var.networkScope.network;
    if (
      !(await retryReviewedTaskPaymentClaim(
        // shortcut: operator tools act on Mainnet's claims; 29-4 gives them the request's Network.
        createNetworkScope("mainnet"),
        {
          claimId: id,
          operatorId: operator.userId,
          reason,
        },
      ))
    ) {
      throw conflict("Task payment claim is not available for review");
    }
    return ok(
      c,
      adminTaskPaymentClaimActionResultSchema.parse({
        status: "retry_scheduled",
        reason,
      }),
    );
  });
}
