import { z } from "zod";
import type { CmoSitePage } from "@/services/cmo-site-index";

const CMO_BRAND_RESEARCH_FOLDER = "Brand research";

/**
 * Lightweight, Prisma-free schema and path helpers shared by Pass A
 * (`cmo-story-bank.service.ts`) and Step 5/6 product-context loading
 * (`cmo-product-context.service.ts`). Kept separate so writer/review unit tests
 * can import it without pulling heavy DB/SEO/competitor service dependencies.
 */

export const CMO_STORY_BANK_USER_PAGE_PREFIX_RE = /^a\s+user'?s\s+page\s*:/i;

export function isCmoUserSitePage(page: Pick<CmoSitePage, "summary">): boolean {
  return CMO_STORY_BANK_USER_PAGE_PREFIX_RE.test(page.summary?.trim() ?? "");
}

export function normalizeCmoSitePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed =
      trimmed.startsWith("http://") || trimmed.startsWith("https://")
        ? new URL(trimmed)
        : new URL(
            trimmed.startsWith("/") ? trimmed : `/${trimmed}`,
            "https://example.invalid",
          );
    return parsed.pathname.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
}

/**
 * Pass A intentionally excludes `social-proof` so Core's rotated proof-point
 * seeds stay intact on every social-proof slot ("each proof in at most two posts").
 */
export const cmoStoryApproachSchema = z.enum([
  "educational",
  "product-led",
  "promotional",
]);
export type CmoStoryApproach = z.infer<typeof cmoStoryApproachSchema>;

/**
 * Every key is required (no `.optional()`) so OpenAI strict structured output
 * accepts the schema without rejecting missing keys in `required[]`.
 */
export const cmoStoryIdeaSchema = z.object({
  id: z.string(),
  pillar: z.string(),
  approach: cmoStoryApproachSchema,
  week1Only: z.boolean(),
  headline: z.string(),
  coreStance: z.string(),
  groundedFacts: z.array(z.string()),
  sitePaths: z.array(z.string()),
  sourceIds: z.array(z.string()),
  subAngles: z.array(z.string()),
});
export type CmoStoryIdea = z.infer<typeof cmoStoryIdeaSchema>;

export const cmoStoryBankOutputSchema = z.object({
  rejectedTrivia: z.array(z.string()),
  bigIdeas: z.array(cmoStoryIdeaSchema),
});
export type CmoStoryBankOutput = z.infer<typeof cmoStoryBankOutputSchema>;

export const persistedSlotAssignmentSchema = z.object({
  ideaId: z.string(),
  subAngleIndex: z.number().int().min(0),
});
export type PersistedSlotAssignment = z.infer<
  typeof persistedSlotAssignmentSchema
>;

export const persistedStoryBankSchema = z.object({
  version: z.number().int().default(1),
  createdAt: z.string(),
  bigIdeas: z.array(cmoStoryIdeaSchema),
  slotAssignments: z
    .record(z.string(), persistedSlotAssignmentSchema)
    .default({}),
  /** Opaque industry item IDs rejected by Pass A so downstream planning/writing never re-introduces them. */
  rejectedSourceIds: z.array(z.string()).default([]),
});
export type PersistedStoryBank = z.infer<typeof persistedStoryBankSchema>;

export function storyBankStoragePath(versionId: string): {
  relativePath: string;
  folder: string;
  filename: string;
} {
  const safeId = versionId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "v";
  const filename = `story-bank-${safeId}.json`;
  return {
    relativePath: `Strategy/${filename}`,
    folder: `${CMO_BRAND_RESEARCH_FOLDER}/Strategy`,
    filename,
  };
}
