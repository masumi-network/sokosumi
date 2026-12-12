import { ssrfSafeFetch } from "@sokosumi/net";
import {
  classifySiteHost,
  FIRST_PARTY_CRAWL_SUBDOMAINS,
  normalizeSiteHost,
  pagePriorityTier,
  SKIPPED_SITE_FILE,
  SKIPPED_SITE_SEGMENT,
} from "./site-links";

const FETCH_TIMEOUT_MS = 6_000;
const MAX_TEXT_BYTES = 2_000_000;
/** Addresses read from a site's sitemaps; the pick needs a handful. */
const MAX_SITEMAP_URLS = 2_000;
/** A sitemap index lists more sitemaps; this many of them are opened. */
export const MAX_SITEMAPS = 16;
/** The name robots.txt may address us by; rules for `*` apply too. */
const ROBOT_NAME = "sokosumibot";

async function readText(url: string): Promise<string | null> {
  try {
    const response = await ssrfSafeFetch(url, {
      headers: { "User-Agent": "SokosumiBot/1.0 (+https://sokosumi.com)" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      maxResponseBytes: MAX_TEXT_BYTES,
    });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

/** What a site's robots.txt asks of us. */
export interface SiteRobots {
  /** Whether a path may be read. */
  allows(pathname: string): boolean;
  /** The sitemaps it names. */
  sitemaps: string[];
}

/** A robots.txt path pattern as a test: `*` is any run, `$` ends the path. */
function pathRule(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+?^{}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\\?\$$/, "$");
  return new RegExp(`^${escaped}`);
}

/**
 * Reads robots.txt: the group that names us, else the one for every robot.
 * The longest matching rule decides, and an allow wins a tie, as crawlers
 * read it. A missing or empty file allows everything.
 */
export function parseRobots(text: string): SiteRobots {
  const groups = new Map<string, { allow: boolean; rule: string }[]>();
  const sitemaps: string[] = [];
  let agents: string[] = [];
  let inRules = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (field === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value.toLowerCase());
    } else if (field === "allow" || field === "disallow") {
      inRules = true;
      if (!value) continue;
      for (const agent of agents) {
        const rules = groups.get(agent) ?? [];
        rules.push({ allow: field === "allow", rule: value });
        groups.set(agent, rules);
      }
    }
  }
  const rules = (groups.get(ROBOT_NAME) ?? groups.get("*") ?? []).map(
    ({ allow, rule }) => ({ allow, length: rule.length, test: pathRule(rule) }),
  );
  return {
    sitemaps,
    allows(pathname) {
      let best: { allow: boolean; length: number } | null = null;
      for (const rule of rules) {
        if (!rule.test.test(pathname)) continue;
        if (
          !best ||
          rule.length > best.length ||
          (rule.length === best.length && rule.allow)
        )
          best = rule;
      }
      return best?.allow ?? true;
    },
  };
}

export async function readRobots(origin: string): Promise<SiteRobots> {
  return parseRobots(
    (await readText(new URL("/robots.txt", origin).href)) ?? "",
  );
}

/** The `<loc>` addresses of a sitemap or a sitemap index. */
export function sitemapLocations(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)].map(
    (match) => (match[1] as string).replace(/&amp;/g, "&"),
  );
}

const HIGH_SIGNAL_SITEMAP =
  /(?:^|[-_/])(product|products|page|pages|feature|features|solution|solutions|use-case|use-cases|case-stud|customer|customers|docs|documentation|integration|integrations|pricing|platform)(?:[-_/.]|$)/i;
const LOW_SIGNAL_SITEMAP =
  /(?:^|[-_/])(post|posts|blog|tag|tags|category|categories|author|authors|archive|news|media|image|video)(?:[-_/.]|$)/i;

function sitemapPriority(url: string): number {
  const lower = url.toLowerCase();
  if (HIGH_SIGNAL_SITEMAP.test(lower)) return 0;
  if (LOW_SIGNAL_SITEMAP.test(lower)) return 2;
  return 1;
}

/**
 * The pages a site lists in its sitemaps: those robots.txt names, else
 * /sitemap.xml (falling back to /sitemap_index.xml when /sitemap.xml misses).
 * Sitemap indices prioritize product/page/feature/case-study/docs sitemaps
 * ahead of post/tag sitemaps.
 */
export async function readSitemapPages(
  origin: string,
  robots: SiteRobots,
): Promise<string[]> {
  const hasExplicitSitemaps = robots.sitemaps.length > 0;
  const fallbackIndexUrl = new URL("/sitemap_index.xml", origin).href;
  const queue = (
    hasExplicitSitemaps
      ? [...robots.sitemaps].sort(
          (a, b) => sitemapPriority(a) - sitemapPriority(b),
        )
      : [new URL("/sitemap.xml", origin).href]
  ).slice(0, MAX_SITEMAPS);
  const queued = new Set<string>(queue);
  const pages: string[] = [];
  let opened = 0;
  let triedFallbackIndex = false;
  while (queue.length > 0 && opened < MAX_SITEMAPS) {
    const nextUrl = queue.shift() as string;
    const xml = await readText(nextUrl);
    opened++;
    if (!xml) {
      if (
        !hasExplicitSitemaps &&
        !triedFallbackIndex &&
        queue.length === 0 &&
        pages.length === 0 &&
        !queued.has(fallbackIndexUrl)
      ) {
        triedFallbackIndex = true;
        queued.add(fallbackIndexUrl);
        queue.push(fallbackIndexUrl);
      }
      continue;
    }
    const locations = sitemapLocations(xml);
    if (/<sitemapindex/i.test(xml)) {
      const sorted = [...locations].sort(
        (a, b) => sitemapPriority(a) - sitemapPriority(b),
      );
      for (const location of sorted) {
        if (!queued.has(location)) {
          queued.add(location);
          queue.push(location);
        }
      }
    } else {
      pages.push(...locations);
    }
    if (pages.length >= MAX_SITEMAP_URLS) break;
  }
  return pages.slice(0, MAX_SITEMAP_URLS);
}

/** Pages a site's documentation reads at most. */
export const MAX_DOCUMENTED_PAGES = 50;
/** High-signal hubs (Tier 1 & 2: products, features, use-cases, case-studies, docs). */
const MAX_HIGH_SIGNAL_PAGES_PER_PART = 12;
/** Editorial/other hubs (Tier 3 & 4: blog, news, careers). */
const MAX_LOW_SIGNAL_PAGES_PER_PART = 4;
/** Subdomain pages kept within MAX_DOCUMENTED_PAGES so subdomains never crowd out the main site. */
const MAX_SUBDOMAIN_PAGES = 15;
/** Primary language prefixes kept when the page has no unprefixed copy. */
const KEPT_LANGUAGE_PREFIX = /^(en|de|en-[a-z]{2}|de-[a-z]{2})$/i;
/** A translated copy of the site under a language prefix: the original is read instead. */
const LANGUAGE_PREFIX =
  /^(de|fr|es|it|pt|nl|ja|zh|ko|ru|pl|sv|da|fi|nb|no|tr|ar|he|cs|hu|ro|uk|el|id|vi|th|en|en-[a-z]{2}|de-[a-z]{2}|fr-[a-z]{2}|es-[a-z]{2}|pt-[a-z]{2}|zh-[a-z]{2,4})$/i;

/** The address a page is known by: no query, no fragment, no trailing slash. */
export function pageAddress(url: URL): string {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return `${url.origin}${path}`;
}

/**
 * The pages of a site worth documenting, home first: its own addresses and
 * linked first-party subdomains (docs.*, studio.*, blog.*, etc.), each once,
 * without legal and sign-in pages, files, feeds or translated copies;
 * ordered by semantic priority tier (product/pricing/use-cases/API -> proof/
 * integrations/docs/about -> blog/resources -> other) ahead of path depth,
 * with tier-aware per-hub limits and a bounded subdomain share.
 */
export function pickSitePages(
  websiteUrl: string,
  found: readonly string[],
  robots: Pick<SiteRobots, "allows"> = { allows: () => true },
  max: number = MAX_DOCUMENTED_PAGES,
): string[] {
  const site = new URL(websiteUrl);
  const home = pageAddress(new URL("/", site));
  const siteFirst = site.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  const siteLang =
    siteFirst && LANGUAGE_PREFIX.test(siteFirst) ? siteFirst : null;
  const seen = new Set<string>([home]);
  let hasUnprefixedMain = false;
  const rawCandidates: {
    address: string;
    hostKey: string;
    isSubdomain: boolean;
    segments: string[];
    langPrefix: string | null;
    tier: 1 | 2 | 3 | 4;
  }[] = [];
  for (const raw of found) {
    const url = URL.parse(raw, site);
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    const hostKind = classifySiteHost(
      url.hostname,
      site.hostname,
      FIRST_PARTY_CRAWL_SUBDOMAINS,
    );
    if (!hostKind) continue;
    const isSubdomain = hostKind === "subdomain";
    const normalizedUrl = isSubdomain
      ? new URL(url.pathname, `${url.protocol}//${url.host.toLowerCase()}`)
      : new URL(url.pathname, site.origin);
    const address = pageAddress(normalizedUrl);
    if (seen.has(address)) continue;
    seen.add(address);
    const segments = normalizedUrl.pathname.split("/").filter(Boolean);
    const first = segments[0]?.toLowerCase() ?? "";
    const isLang = LANGUAGE_PREFIX.test(first);
    const keepLang =
      isLang &&
      (siteLang ? first === siteLang : KEPT_LANGUAGE_PREFIX.test(first));
    if (
      segments.some((segment) => SKIPPED_SITE_SEGMENT.test(segment)) ||
      SKIPPED_SITE_FILE.test(address) ||
      (isLang && !keepLang) ||
      (!isSubdomain && !robots.allows(normalizedUrl.pathname))
    )
      continue;
    if (!isSubdomain && !isLang) hasUnprefixedMain = true;
    rawCandidates.push({
      address,
      hostKey: normalizeSiteHost(normalizedUrl.hostname),
      isSubdomain,
      segments,
      langPrefix: isLang ? first : null,
      tier: pagePriorityTier(normalizedUrl, isLang ? first : null),
    });
  }
  const candidates = rawCandidates.filter(({ langPrefix, isSubdomain }) => {
    if (isSubdomain || !langPrefix || langPrefix === siteLang) return true;
    return !hasUnprefixedMain;
  });
  const perPart = new Map<string, number>();
  let subdomainPicked = 0;
  const picked = [home];
  const ordered = candidates
    .map((candidate, order) => ({
      ...candidate,
      contentSegments: candidate.langPrefix
        ? candidate.segments.slice(1)
        : candidate.segments,
      order,
    }))
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        a.contentSegments.length - b.contentSegments.length ||
        a.segments.length - b.segments.length ||
        Number(a.isSubdomain) - Number(b.isSubdomain) ||
        a.order - b.order,
    );
  for (const candidate of ordered) {
    if (picked.length >= max) break;
    if (candidate.isSubdomain && subdomainPicked >= MAX_SUBDOMAIN_PAGES) {
      continue;
    }
    const part =
      candidate.contentSegments.length > 1
        ? `${candidate.hostKey}:${candidate.contentSegments[0]}`
        : candidate.isSubdomain && candidate.contentSegments.length === 1
          ? `${candidate.hostKey}:root`
          : "";
    const limit =
      candidate.tier <= 2
        ? MAX_HIGH_SIGNAL_PAGES_PER_PART
        : MAX_LOW_SIGNAL_PAGES_PER_PART;
    const count = perPart.get(part) ?? 0;
    if (part && count >= limit) continue;
    if (part) perPart.set(part, count + 1);
    if (candidate.isSubdomain) subdomainPicked += 1;
    picked.push(candidate.address);
  }
  return picked;
}
