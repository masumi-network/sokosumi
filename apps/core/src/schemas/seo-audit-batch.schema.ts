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
  focusSearchConsoleProperties: z
    .array(
      z.strictObject({
        pageId: seoIdSchema,
        propertyId: z.string().trim().min(1).max(500),
      }),
    )
    .min(1)
    .max(SEO_MAX_FOCUS_PAGES)
    .optional()
    .openapi({
      description:
        "The Search Console property of a focus page's full audit. A focus page without an entry uses searchConsolePropertyId when that property covers its audit, else the one property Core can choose alone. A 409 with kind seo_gsc_property names the focusPageId that needs an entry and the searchConsolePropertyIds that cover its audit.",
    }),
};

/** A batch of full audits takes no input that names one site. Core checks that the selected pages hold each focus page. */
export function checkSeoAuditBatch(
  input: {
    kind: string;
    primaryPageIds?: string[];
    publicSitemapUrl?: string;
    sitemapPageHints?: string[];
    focusSearchConsoleProperties?: { pageId: string }[];
  },
  ctx: z.RefinementCtx,
) {
  const focus = input.primaryPageIds;
  const properties = input.focusSearchConsoleProperties?.map(
    (entry) => entry.pageId,
  );
  if (
    properties &&
    (new Set(properties).size !== properties.length ||
      !properties.every((id) => focus?.includes(id)))
  )
    ctx.addIssue({
      code: "custom",
      path: ["focusSearchConsoleProperties"],
      message: "Choose one Search Console property for each focus page",
    });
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
