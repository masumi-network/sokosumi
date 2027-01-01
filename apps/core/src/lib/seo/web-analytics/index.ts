import type { z } from "zod";

import type { SeoWebAnalyticsProvider } from "@/schemas/seo-connection.schema";
import {
  SEO_WEB_ANALYTICS_MAX_ROWS,
  type SeoWebAnalyticsSite,
  seoWebAnalyticsEventSchema,
  seoWebAnalyticsFunnelSchema,
  seoWebAnalyticsReportSchema,
} from "@/schemas/seo-web-analytics.schema";
import { cloudflare } from "./cloudflare";
import { plausible } from "./plausible";
import {
  siteHost,
  type WebAnalyticsAdapter,
  type WebAnalyticsData,
  type WebAnalyticsQuery,
} from "./shared";
import { umami } from "./umami";
import { vercel } from "./vercel";

export { funnelStaysOn, WebAnalyticsError } from "./shared";
export { umamiSecret } from "./umami";

export const WEB_ANALYTICS_ADAPTERS: Record<
  SeoWebAnalyticsProvider,
  WebAnalyticsAdapter
> = {
  plausible,
  umami,
  vercel_analytics: vercel,
  cloudflare_analytics: cloudflare,
};

/** Postgres cannot store a NUL or half a surrogate pair in JSON. */
function storable(row: unknown): boolean {
  let fits = true;
  JSON.stringify(row, (_, value: unknown) => {
    if (typeof value === "string")
      fits &&= !value.includes("\0") && value.isWellFormed();
    return value;
  });
  return fits;
}

const fitting = <T>(schema: z.ZodType<unknown>, rows: T[]): T[] =>
  rows
    .filter((row) => schema.safeParse(row).success && storable(row))
    .slice(0, SEO_WEB_ANALYTICS_MAX_ROWS);

/**
 * One report. Anyone who can load the site can send a page view or an event, so
 * a row that does not fit the report is left out and costs nothing else.
 */
export async function readWebAnalytics(
  provider: SeoWebAnalyticsProvider,
  key: string,
  query: WebAnalyticsQuery,
): Promise<WebAnalyticsData> {
  const data = await WEB_ANALYTICS_ADAPTERS[provider].read(key, query);
  const { shape } = seoWebAnalyticsReportSchema;
  const pages = fitting(shape.pages.element, data.pages);
  const sources = fitting(shape.sources.element, data.sources);
  const events =
    data.events && fitting(seoWebAnalyticsEventSchema, data.events);
  const funnels =
    data.funnels && fitting(seoWebAnalyticsFunnelSchema, data.funnels);
  return {
    ...data,
    pages,
    sources,
    events,
    funnels,
    limited:
      data.limited ||
      pages.length !== data.pages.length ||
      sources.length !== data.sources.length ||
      events?.length !== data.events?.length ||
      funnels?.length !== data.funnels?.length,
  };
}

/**
 * The pages this analytics site can count. Only Cloudflare splits its pages by
 * host. The others name a path alone, so a page on another host would get the
 * numbers of the same path on the counted one. When such a site has unknown
 * hosts, none of its pages can be matched.
 */
export function countedPages(
  provider: SeoWebAnalyticsProvider,
  site: SeoWebAnalyticsSite,
  pageUrls: readonly string[],
): URL[] {
  const pages = pageUrls.map((url) => new URL(url));
  const known = site.hosts.map(siteHost);
  if (known.length)
    return pages.filter(({ hostname }) => {
      const host = siteHost(hostname);
      return known.some(
        (name) =>
          host === name ||
          (provider === "cloudflare_analytics" && host.endsWith(`.${name}`)),
      );
    });
  return provider === "cloudflare_analytics" ? pages : [];
}
