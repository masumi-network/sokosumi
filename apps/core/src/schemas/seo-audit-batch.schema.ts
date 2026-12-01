import { z } from "@hono/zod-openapi";
import { SEO_MAX_FOCUS_PAGES } from "@sokosumi/utils";
import { seoIdSchema } from "./seo-page.schema";

export const seoAuditBatchInputFields = {
  primaryPageIds: z
    .array(seoIdSchema)
    .min(1)
    .max(SEO_MAX_FOCUS_PAGES)
    .optional()
    .openapi({
      description: `Focus pages of a full audit, 1 to ${SEO_MAX_FOCUS_PAGES}. Each focus page gets its own full audit with the other selected pages on its host. Selected pages with no focus page on their host get one free page check. Each full audit costs at least the full-audit minimum.`,
    }),
};

/** A batch of full audits takes no input that names one site. Core checks that the selected pages hold each focus page. */
export function checkSeoAuditBatch(
  input: {
    kind: string;
    primaryPageIds?: string[];
    publicSitemapUrl?: string;
    sitemapPageHints?: string[];
  },
  ctx: z.RefinementCtx,
) {
  const focus = input.primaryPageIds;
  if (!focus) return;
  const issue = (message: string) =>
    ctx.addIssue({ code: "custom", path: ["primaryPageIds"], message });
  if (input.kind !== "audit_full")
    issue("Choose focus pages for a full audit only");
  if (new Set(focus).size !== focus.length)
    issue("Choose each focus page once");
  if (input.publicSitemapUrl || input.sitemapPageHints)
    issue("Sitemap inputs apply to an audit without focus pages");
}
