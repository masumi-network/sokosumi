import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { SOKO_BOT_UNCERTAIN_ACTION_OUTCOMES } from "@/services/soko-bot-uncertain-action.service";

export const sokoBotUncertainActionSchema = z
  .object({
    id: z.string().uuid(),
    turnId: z.string().uuid(),
    server: z.string(),
    tool: z.string(),
    createdAt: dateTimeSchema,
  })
  .openapi("SokoBotUncertainAction");

const outcomeSchema = z
  .enum(SOKO_BOT_UNCERTAIN_ACTION_OUTCOMES)
  .openapi("SokoBotUncertainActionOutcome");

export const resolveSokoBotUncertainActionRequestSchema = z
  .object({ outcome: outcomeSchema })
  .strict()
  .openapi("ResolveSokoBotUncertainActionRequest");

export const resolvedSokoBotUncertainActionSchema = sokoBotUncertainActionSchema
  .extend({ outcome: outcomeSchema })
  .openapi("ResolvedSokoBotUncertainAction");

export const actionIdParams = z.object({
  actionId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "actionId", in: "path" },
      example: "01960001-0001-7001-8001-0000000000a1",
    }),
});

export const uncertainActionsQuery = z.object({
  turnId: z
    .string()
    .uuid()
    .optional()
    .openapi({
      param: { name: "turnId", in: "query" },
      description:
        "Only this turn's open writes, however old the turn is. Without it, the last two weeks.",
    }),
});
