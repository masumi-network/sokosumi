import { z } from "@hono/zod-openapi";
import { seoUrlSchema } from "./seo-page.schema";
import { taskWorkerContextSchema } from "./task-worker-context.schema";

const rating = z.enum(["high", "medium", "low"]);
const sentence = z
  .string()
  .min(1)
  .max(280)
  .regex(/^[^<>\p{Cc}]+$/u);
export const intentMismatch = z
  .strictObject({
    pageUrl: seoUrlSchema,
    kind: z.enum(["product", "repository", "intent", "search", "style"]),
    severity: rating,
    confidence: rating,
    expected: sentence,
    observed: sentence,
    impact: sentence,
    recommendation: sentence,
  })
  .openapi("SeoIntentMismatch");
export type IntentMismatch = z.infer<typeof intentMismatch>;
export const intentMismatches = z.array(intentMismatch).max(40);
const text = z.string().max(280);
const view = z.strictObject({
  title: text,
  h1: text,
  description: text,
  style: z
    .strictObject({
      fonts: z.array(z.string().regex(/^[A-Za-z0-9 -]{1,60}$/)).max(4),
      colors: z.array(z.string().regex(/^#[0-9a-f]{6}$/i)).max(8),
    })
    .optional(),
});
export const intentPage = z.strictObject({
  pageUrl: seoUrlSchema,
  html: view.nullable(),
  rendered: view.nullable(),
  goal: text.optional(),
  action: z.string().max(40).optional(),
  clicked: z
    .enum(["learn", "buy", "compare", "support", "download"])
    .optional(),
});
export type IntentPage = z.infer<typeof intentPage>;
export const intentRead = z.strictObject({
  expectedContext: taskWorkerContextSchema,
  pages: z.array(intentPage).min(1).max(50),
});
export const intentReply = z.strictObject({
  taskId: z.string(),
  intentMismatches,
});
