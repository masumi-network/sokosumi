import { z } from "zod";
import {
  SEO_SEARCH_TYPES,
  SEO_TRAFFIC_CHANNELS,
} from "./components/seo-traffic-model";

/**
 * Tab order: the agent first, then its actions, traffic, keywords, competitors, and site health diagnostics.
 */
export const SEO_TABS = [
  "agent",
  "actions",
  "traffic",
  "keywords",
  "competitors",
  "health",
] as const;
export type SeoTab = (typeof SEO_TABS)[number];

/** Links saved before the split layout keep opening the tab that now holds their content. */
const LEGACY_SEO_TABS = new Map<string, SeoTab>([
  ["overview", "agent"],
  ["rankings", "keywords"],
  ["pages", "health"],
  // What the agent cannot do yet was a tab: it is now in the header menu.
  ["improve", "agent"],
]);

export function seoTab(value: string | null | undefined): SeoTab | null {
  if (!value) return null;
  return (SEO_TABS as readonly string[]).includes(value)
    ? (value as SeoTab)
    : (LEGACY_SEO_TABS.get(value) ?? null);
}

export const seoFilterQuerySchema = z
  .object({
    scopeId: z.uuid().optional(),
    pageId: z.uuid().optional(),
    // Web uses saved groups for multiple pages. Never drop Core explicit-page filters.
    pageIds: z.never().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    channel: z.enum(SEO_TRAFFIC_CHANNELS).optional(),
    searchType: z.enum(SEO_SEARCH_TYPES).optional(),
  })
  .refine(
    (query) => !(query.pageId && query.scopeId),
    "Choose a page or a group",
  )
  .refine(
    (query) => !query.from || !query.to || query.from <= query.to,
    "Invalid period",
  );

export const seoPageQuerySchema = seoFilterQuerySchema.safeExtend({
  auditId: z.uuid().optional(),
  // The header's Project scope. An open audit uses its ID independently of this filter.
  projectId: z.uuid().optional(),
  cursor: z.string().max(200).optional(),
  q: z.string().optional(),
  // On the audit list, opens the form for a new Audit.
  add: z.literal("1").optional(),
  // With `projectId`, opens the Project's own SEO workspace instead of its Audit list.
  view: z.enum(["project", "archived"]).optional(),
  tab: z
    .string()
    .refine((value) => seoTab(value) !== null, "Unknown tab")
    .optional(),
});

/** Invalid URL filters must not fall back to a broader page selection. */
export function readSeoPageQuery(
  input: Record<string, string | string[] | undefined>,
) {
  const parsed = seoPageQuerySchema.safeParse(input);
  if (
    !parsed.success ||
    parsed.data.tab !== "traffic" ||
    !input.trafficFrom ||
    !input.trafficTo
  )
    return parsed;
  // Match useSeoFilters when a reader refreshes a figure's Traffic link.
  return seoPageQuerySchema.safeParse({
    ...parsed.data,
    from: input.trafficFrom,
    to: input.trafficTo,
  });
}
