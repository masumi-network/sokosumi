import type { SeoWebAnalyticsProvider } from "@/schemas/seo-connection.schema";
import type { SeoWebAnalyticsSite } from "@/schemas/seo-web-analytics.schema";
import { cloudflare } from "./cloudflare";
import { plausible } from "./plausible";
import { siteHost, type WebAnalyticsAdapter } from "./shared";
import { umami } from "./umami";
import { vercel } from "./vercel";

export { WebAnalyticsError } from "./shared";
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
