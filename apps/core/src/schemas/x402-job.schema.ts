import { z } from "@hono/zod-openapi";

import { createTaskX402PaymentRequestSchema } from "@/schemas/x402-payment.schema";

/**
 * Request shape for the x402 Job hire endpoints
 * (`POST /v1/agents/{id}/x402-jobs` and `POST /v1/tasks/{id}/x402-jobs`).
 * Core fetches the resource, pays its 402, replays the call, and stores the
 * answer on a Job of type X402.
 */

/** Ceiling on the whole request body. */
export const X402_JOB_MAX_BODY_BYTES = 64 * 1024;

const { idempotencyKey, maxCredits } = createTaskX402PaymentRequestSchema.shape;

export const createX402JobRequestSchema = z.object({
  resource: z.string().url().max(2048).openapi({
    example: "https://agent.example.com/api/research",
    description:
      "The paid https resource URL. It must equal a `resource` of one of the agent's registered x402 payment sources, or, for an agent with a source for all its resources, be on the origin of the agent's discovery URL.",
  }),
  method: z.enum(["GET", "POST"]).default("POST").openapi({
    example: "POST",
    description: "The HTTP method of the paid call.",
  }),
  query: z
    .record(z.string(), z.string())
    .optional()
    .openapi({
      example: { topic: "stablecoins" },
      description: "Query parameters Core appends to the resource URL.",
    }),
  body: z
    .unknown()
    .optional()
    .openapi({
      example: { prompt: "Summarize the latest x402 spec changes" },
      description: "JSON body Core sends with a POST call. Ignored for GET.",
    }),
  idempotencyKey: idempotencyKey.openapi({
    example: "job-7f3a-attempt-1",
    description:
      "Caller-supplied key, unique per hire. Repeating a key returns the existing Job and never charges twice.",
  }),
  maxCredits: maxCredits.openapi({
    example: 2,
    description:
      "Maximum credits this hire may cost. Required for dynamically priced agents. The 402 price is compared against it before any debit.",
  }),
  name: z.string().max(200).nullish().openapi({
    example: "Market research",
    description:
      "The Job name. Without one, Core generates a name as for other Jobs.",
  }),
  projectId: z.string().uuid().nullish().openapi({
    example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    description:
      "A Project of the payer's workspace. The Job belongs to it and charges its Project credits first.",
  }),
});

export type CreateX402JobRequest = z.infer<typeof createX402JobRequestSchema>;

/**
 * The Task route names the agent in the body; its path names the Task. A Task
 * Job takes no Project, as on `POST /v1/tasks/{id}/jobs`.
 */
export const createTaskX402JobRequestSchema = createX402JobRequestSchema
  .omit({ projectId: true })
  .extend({
    agentId: z.string().min(1).openapi({
      example: "cmaeygqwa000e8i0s9s7wif8i",
      description: "The listed x402 agent to hire (GET /v1/agents?kind=x402)",
    }),
    approvalId: z.string().uuid().optional().openapi({
      example: "0198b2f4-1111-7000-8000-000000000001",
      description:
        "Optional single-use TaskSpendApproval voucher id issued after human approval.",
    }),
  });
