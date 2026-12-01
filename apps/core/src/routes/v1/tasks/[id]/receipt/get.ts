import { createRoute, z } from "@hono/zod-openapi";
import { requireTaskReadForRouteVars } from "@/helpers/access-control";
import { resolveTaskSellerReceipt } from "@/helpers/coworker-task-receipt";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { paymentScope, requestNetwork } from "@/middleware/network-scope";

const paramsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    example: "tsk_123",
  }),
});

const taskSellerReceiptSchema = z
  .object({
    blockchainIdentifier: z.string().nullable(),
    claimStatus: z.string().nullable(),
    onChainState: z.string().nullable(),
    settled: z.boolean(),
    txHash: z.string().nullable(),
    withdrawnForSeller: z.array(
      z.object({
        unit: z.string().nullable(),
        amount: z.string().nullable(),
      }),
    ),
  })
  .openapi("TaskSellerReceipt");

const route = createRoute({
  method: "get",
  path: "/{id}/receipt",
  description:
    "Prove the intended seller receipt for a Coworker Task payment. Resolves the task's payment claim through the Masumi Payment Service; settled is true only when the escrow paid the seller on-chain: onChainState Withdrawn, or DisputedWithdrawn with a seller payout. Returns 502 when the payment node fails, or when its purchase does not match a task payment that was not refunded.",
  tags: ["Tasks"],
  request: {
    params: paramsSchema,
  },
  responses: {
    200: jsonSuccessResponse(taskSellerReceiptSchema, "Task seller receipt"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden - coworker lacks the tasks capability"),
    404: jsonErrorResponse("Not Found"),
    500: jsonErrorResponse("Stored task payment cannot be read"),
    502: jsonErrorResponse("Bad Gateway - payment node failed or mismatched"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");

    const task = await requireTaskReadForRouteVars(c.var, id, prisma);

    // Split: the request's own Network; a refused scope answers its 403. A
    // Coworker that names Preprod reads it by the rule its payment was
    // admitted by: the Task's billed party has Preprod.
    const scope = networkUsesSharedSchema()
      ? undefined
      : c.var.authContext?.actor === "coworker" &&
          requestNetwork(c) === "preprod"
        ? await paymentScope(c, {
            billed: {
              userId: task.ownerId,
              organizationId: task.organizationId,
            },
            db: prisma,
          })
        : c.var.networkScope;
    const receipt = await resolveTaskSellerReceipt(id, prisma, {
      signal: c.req.raw.signal,
      ...(scope ? { scope } : {}),
    });

    return ok(c, taskSellerReceiptSchema.parse(receipt));
  });
}
