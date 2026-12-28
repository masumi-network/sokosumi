import { err, ok, type Result } from "neverthrow";
import { z } from "zod";

import type { PaymentClientRequestOptions } from "./masumi-payment-x402.js";
import { extractNodeErrorMessage } from "./node-error.js";
import type { Client } from "./openapi/generated/payment/client/index.js";
import { getX402Payments } from "./openapi/generated/payment/index.js";

/** The fields of an outbound x402 attempt a status sync needs. */
const attemptStatusSchema = z.enum([
  "PaymentRequired",
  "Verified",
  "Settled",
  "Failed",
  "Replayed",
]);

const outboundAttemptSchema = z.object({
  id: z.string().min(1),
  createdAt: z.date(),
  status: attemptStatusSchema,
});

export type X402OutboundAttempt = z.infer<typeof outboundAttemptSchema>;

export interface X402OutboundAttemptsPageInput {
  take: number;
  /** The id of the last attempt of the previous page. */
  cursorId?: string;
  /** Only attempts in this status. */
  status?: z.infer<typeof attemptStatusSchema>;
}

/**
 * Read-only x402 attempt methods of the payment client, spread into it next
 * to `createX402PaymentMethods`.
 */
export function createX402AttemptMethods(client: () => Client) {
  return {
    /**
     * One page of this key's outbound x402 payments, newest first
     * (`GET /x402/payments?direction=OutboundPayment`). Never throws. A row
     * without a usable id, status or createdAt fails the whole page: a status
     * sync must not skip a payment it cannot read.
     */
    async listX402OutboundAttempts(
      input: X402OutboundAttemptsPageInput,
      options: PaymentClientRequestOptions = {},
    ): Promise<Result<X402OutboundAttempt[], string>> {
      try {
        const response = await getX402Payments({
          client: client(),
          query: {
            direction: "OutboundPayment",
            take: input.take,
            ...(input.cursorId !== undefined
              ? { cursorId: input.cursorId }
              : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
          },
          signal: options.signal,
        });
        if (response.error || !response.data) {
          return err(
            `x402 payments ${response.response?.status ?? "unknown"}: ${extractNodeErrorMessage(response.error)}`,
          );
        }
        const parsed = z
          .array(outboundAttemptSchema)
          .safeParse(response.data.data.PaymentAttempts);
        if (!parsed.success) {
          return err("x402 payments returned a malformed attempt");
        }
        return ok(parsed.data);
      } catch (error) {
        return err(String(error) || "Failed to list x402 payments");
      }
    },
  };
}
