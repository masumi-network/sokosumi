import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";

export const sokoBotPendingDecisionSchema = z
  .object({
    id: z.string().uuid(),
    turnId: z.string().uuid(),
    toolName: z.string(),
    proposal: z.record(z.string(), z.unknown()),
    reason: z.string(),
    status: z.enum([
      "PENDING",
      "PROCESSING",
      "ACCEPTED",
      "REJECTED",
      "EXPIRED",
    ]),
    expiresAt: dateTimeSchema,
    resolvedAt: dateTimeSchema.nullable(),
    resultingEntityId: z.string().nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("SokoBotPendingDecision");

/** A decision waiting on the viewer, with the bot that asked (Needs you). */
export const sokoBotWaitingDecisionSchema = sokoBotPendingDecisionSchema
  .extend({
    sokoBotId: z.string().uuid(),
    /** Null until the owner names the bot. */
    sokoBotName: z.string().nullable(),
  })
  .openapi("SokoBotWaitingDecision");

export const sokoBotWaitingDecisionsSchema = z
  .object({
    decisions: z.array(sokoBotWaitingDecisionSchema),
    /** Every waiting decision, also those past the listed ones. */
    total: z.number().int().nonnegative(),
  })
  .openapi("SokoBotWaitingDecisions");
