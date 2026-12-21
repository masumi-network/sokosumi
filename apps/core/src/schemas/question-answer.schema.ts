import { z } from "@hono/zod-openapi";
import { CMO_BRAND_ANSWERS } from "@sokosumi/soko-bot";

/** What a stored question's note holds. */
export const QUESTION_NOTE_MAX = 400;

/** A member's answer to a yes/no question of a Brand Brain or a strategy. */
export const questionAnswerRequestSchema = z
  .object({
    questionId: z.string().trim().min(1).max(40),
    answer: z.enum(CMO_BRAND_ANSWERS),
    note: z
      .string()
      .trim()
      .max(QUESTION_NOTE_MAX)
      .optional()
      .describe(
        "The member's own words. After a no: what is true instead. Kept with any answer, and Cuso works every one into the Brand Brain and the strategy.",
      ),
  })
  .openapi("QuestionAnswerRequest");
