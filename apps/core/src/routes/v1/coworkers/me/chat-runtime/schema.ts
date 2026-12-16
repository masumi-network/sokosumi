import { z } from "@hono/zod-openapi";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import type { Context } from "hono";

import { forbidden } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import type { EnvVariables } from "@/lib/hono";
import { requireCoworkerAuthContext } from "@/middleware/auth";
import { requestNetwork } from "@/middleware/network-scope";
import type { ChatRuntimeKey } from "@/services/coworker-chat-runtime.service";

/**
 * The chat runtime key of the request, refused on another Network than the
 * one it was issued for (`X-Sokosumi-Network`, Mainnet without it).
 */
export function requireChatRuntimeKey(
  c: Context<EnvVariables>,
): ChatRuntimeKey {
  const auth = requireCoworkerAuthContext(c.var.authContext);
  const runtime = auth.chatRuntime;
  if (!runtime) {
    throw forbidden("The Coworker chat runtime routes need a chat runtime key");
  }
  if (requestNetwork(c) !== runtime.network) {
    throw forbidden(`This chat runtime key is for ${runtime.network}`, {
      kind: CORE_API_ERROR_KINDS.CHAT_RUNTIME_UNAVAILABLE,
    });
  }
  return {
    keyId: runtime.keyId,
    coworkerId: auth.coworkerId,
    roomId: runtime.roomId,
    network: runtime.network,
  };
}

export const runnerIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/)
  .openapi({
    description: "Identifies one running `sokosumi runtime serve` process.",
    example: "run_01J9Z8Q6W3",
  });

export const turnParamsSchema = z.object({
  mentionId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "mentionId", in: "path" },
      example: "01960001-0001-7001-8001-000000000009",
    }),
});

export const claimRequestSchema = z.object({ runnerId: runnerIdSchema });

export const turnClaimSchema = z
  .object({
    fence: z.number().int().positive().openapi({ example: 1 }),
    runnerId: runnerIdSchema,
  })
  .openapi("ChatRuntimeTurnClaim");

export const leaseSchema = z
  .object({
    leaseMs: z.number().int().positive().openapi({
      description:
        "How long the claim lives from Core's answer. The runtime renews well before it ends and stops the turn when it cannot.",
      example: 30000,
    }),
  })
  .openapi("ChatRuntimeLease");

export const claimResponseSchema = z
  .object({
    turn: z
      .object({
        mentionId: z.string().uuid(),
        fence: z.number().int().positive(),
        leaseMs: z.number().int().positive(),
      })
      .nullable()
      .openapi({ description: "The claimed turn, or null when none waits." }),
  })
  .openapi("ChatRuntimeClaim");

export const startResponseSchema = leaseSchema
  .extend({
    prompt: z.string().openapi({
      description:
        "The addressed message with its sender and bounded Channel or Thread context, as plain text.",
    }),
  })
  .openapi("ChatRuntimeStart");

/** One chat message's worth; a longer answer is cut by the runtime. */
export const MAX_RUNTIME_ANSWER_CHARS = 32_000;

export const finishRequestSchema = turnClaimSchema
  .extend({
    text: z
      .string()
      .trim()
      .min(1)
      .max(MAX_RUNTIME_ANSWER_CHARS)
      .optional()
      .openapi({
        description: "The final answer. Send exactly one of text and error.",
      }),
    error: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .openapi({ description: "Why the runtime gives up on this turn." }),
  })
  .refine((body) => (body.text === undefined) !== (body.error === undefined), {
    message: "Send exactly one of text and error",
  })
  .openapi("ChatRuntimeFinish");

export const finishResponseSchema = z
  .object({ replyId: z.string().uuid().nullable() })
  .openapi("ChatRuntimeFinished");

export const scopeResponseSchema = z
  .object({
    coworker: z.object({ id: z.string(), name: z.string() }),
    room: z.object({ id: z.string().uuid(), name: z.string() }),
    network: z.enum(["mainnet", "preprod"]),
  })
  .openapi("ChatRuntimeScope");

export const runtimeErrorResponses = {
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse(
    "Not a chat runtime key, another Network, or the Coworker can no longer answer in its Room",
  ),
  422: jsonErrorResponse("Unprocessable Entity"),
} as const;

export const turnInactiveResponse = jsonErrorResponse(
  "The claim lost its lease, the turn ended, or it already started",
);
