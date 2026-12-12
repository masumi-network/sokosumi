/**
 * Pure URL, first-party subdomain, priority-tier, and HTML link extraction
 * helpers shared across the sandbox `web_fetch` tool (`local-tools.ts`), the
 * sitemap/crawler picker (`site-pages.ts`), and the fast onboarding pre-crawl
 * (`cmo-site-pages.service.ts`). Zero runtime dependencies so the sandbox
 * runner bundle stays lean.
 */

/** Multi-label public suffixes whose registrable apex has 3 labels. */
const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "ac.uk",
  "co.id",
  "co.il",
  "co.in",
  "co.jp",
  "co.kr",
  "co.nz",
  "co.th",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.cn",
  "com.co",
  "com.hk",
  "com.mx",
  "com.my",
  "com.ng",
  "com.pe",
  "com.ph",
  "com.pl",
  "com.sa",
  "com.sg",
  "com.tr",
  "com.tw",
  "com.ua",
  "com.vn",
  "edu.au",
  "gov.au",
  "gov.uk",
  "net.au",
  "net.br",
  "ne.jp",
  "or.jp",
  "org.au",
  "org.uk",
]);

/** First-party subdomains allowed during site crawling and pre-crawl. */
export const FIRST_PARTY_CRAWL_SUBDOMAINS: ReadonlySet<string> = new Set([
  "docs",
  "developers",
  "developer",
  "studio",
  "blog",
  "help",
  "support",
  "changelog",
  "academy",
  "learn",
  "resources",
]);

/** First-party subdomains surfaced in `web_fetch`'s structured `links` list. */
export const FIRST_PARTY_FETCH_SUBDOMAINS: ReadonlySet<string> = new Set([
  ...FIRST_PARTY_CRAWL_SUBDOMAINS,
  "app",
]);

/** Paths with nothing for marketing: legal, sign-in, carts, feeds, archives. */
const SKIPPED_SITE_SEGMENT =
  /^(?:.+[-_])?(?:privacy(?:-policy)?|terms(?:-of-service|-and-conditions)?|acceptable-use(?:-policy)?)$|^(tos|legal|imprint|impressum|datenschutz|agb|cookies?|cookie-policy|gdpr|dpa|disclaimer|login|log-in|signin|sign-in|signup|sign-up|register|logout|account|auth|oauth|sso|password|reset-password|forgot-password|cart|checkout|basket|wp-admin|wp-json|wp-login\.php|admin|dashboard|feed|rss|tag|tags|category|categories|author|search|cdn-cgi|page)$/i;

/** Static asset and non-HTML file extensions skipped during link/page crawling. */
const SKIPPED_SITE_FILE =
  /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|xml|json|txt|zip|tar|gz|mp4|mp3|wav|webm|mov|ics|csv|css|js|mjs|woff2?|ttf|eot|map)$/i;

/** Tier 1 (highest-signal product/pricing/API) segments. */
const TIER_1_SEGMENT =
  /^(pricing|plans|products?|services?|features?|platform|solutions?|use-cases?|how-it-works|enterprise|api|sdk)$/i;

/** Tier 2 (proof, integrations, docs, company, technical trust) segments. */
const TIER_2_SEGMENT =
  /^(customers?|clients?|case-stud(?:y|ies)|stories|showcase|integrations?|compare|vs|docs|documentation|guides?|about|about-us|team|company|security|changelog)$/i;

/** Tier 3 (editorial & educational hubs) segments. */
const TIER_3_SEGMENT = /^(blog|resources?|faq|academy|learn)$/i;

const TIER_1_SUBDOMAIN = /^(studio|developers?|api)$/i;
const TIER_2_SUBDOMAIN = /^(docs|help|support|changelog)$/i;
const TIER_3_SUBDOMAIN = /^(blog|academy|learn|resources)$/i;

/** Strips a leading `www.` and lowercases a hostname. */
export function normalizeSiteHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

/**
 * Computes the registrable apex domain (e.g. `docs.acme.io` -> `acme.io`,
 * `docs.acme.co.uk` -> `acme.co.uk`).
 */
export function registrableApexDomain(hostname: string): string {
  const clean = normalizeSiteHost(hostname).replace(/\.+$/, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

/**
 * Classifies `candidateHost` against `siteHost`:
 * - `"same"` when both refer to the same host (ignoring `www.`)
 * - `"subdomain"` when `candidateHost` shares the same registrable apex domain
 *   and its leftmost subdomain label is in `allowedSubdomains`
 *   and immediately precedes the configured site host
 * - `null` otherwise
 */
export function classifySiteHost(
  candidateHost: string,
  siteHost: string,
  allowedSubdomains: ReadonlySet<string> = FIRST_PARTY_CRAWL_SUBDOMAINS,
): "same" | "subdomain" | null {
  const candidate = normalizeSiteHost(candidateHost);
  const site = normalizeSiteHost(siteHost);
  if (!candidate || !site) return null;
  if (candidate === site) return "same";

  // Never climb down to a bare apex if the configured site is itself a subdomain
  // on a shared hosting apex (only match explicit allowed first-party labels).
  if (!candidate.endsWith(`.${site}`)) return null;
  const prefix = candidate.slice(0, -(site.length + 1));
  return allowedSubdomains.has(prefix) ? "subdomain" : null;
}

/** Semantic priority tier (1 = highest signal, 4 = other). */
export function pagePriorityTier(url: URL): 1 | 2 | 3 | 4 {
  const host = normalizeSiteHost(url.hostname);
  const apex = registrableApexDomain(host);
  let subTier: 1 | 2 | 3 | 4 = 4;
  if (host !== apex && host.endsWith(`.${apex}`)) {
    const label = host.slice(0, -(apex.length + 1)).split(".")[0] ?? "";
    if (TIER_1_SUBDOMAIN.test(label)) subTier = 1;
    else if (TIER_2_SUBDOMAIN.test(label)) subTier = 2;
    else if (TIER_3_SUBDOMAIN.test(label)) subTier = 3;
  }

  const rawSegments = url.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());
  const segments = LANGUAGE_PREFIX.test(rawSegments[0] ?? "")
    ? rawSegments.slice(1)
    : rawSegments;

  if (subTier === 3 || segments[0] === "blog") return 3;
  let pathTier: 1 | 2 | 3 | 4 = 4;
  for (const segment of segments.slice(0, 2)) {
    if (TIER_1_SEGMENT.test(segment)) {
      pathTier = 1;
      break;
    }
    if (TIER_2_SEGMENT.test(segment) && pathTier > 2) {
      pathTier = 2;
    } else if (TIER_3_SEGMENT.test(segment) && pathTier > 3) {
      pathTier = 3;
    }
  }
  return Math.min(subTier, pathTier) as 1 | 2 | 3 | 4;
}

export type PageLinkPlacement = "nav" | "main" | "footer";

export interface ExtractedPageLink {
  url: string;
  text: string;
  placement: PageLinkPlacement;
}

const PLACEMENT_RANK: Record<PageLinkPlacement, number> = {
  nav: 0,
  main: 1,
  footer: 2,
};

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
}

function cleanAnchorText(innerHtml: string): string {
  return decodeBasicEntities(
    innerHtml
      .replace(/<(svg|script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** A translated copy of the site under a language prefix: the original is read instead. */
export const LANGUAGE_PREFIX =
  /^(de|fr|es|it|pt|nl|ja|zh|ko|ru|pl|sv|da|fi|nb|no|tr|ar|he|cs|hu|ro|uk|el|id|vi|th|en|en-[a-z]{2}|de-[a-z]{2}|fr-[a-z]{2}|es-[a-z]{2}|pt-[a-z]{2}|zh-[a-z]{2,4})$/i;

/** The address a page is known by: no query, no fragment, no trailing slash. */
export function pageAddress(url: URL): string {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  return `${url.origin}${path}`;
}

export function normalizeSiteLink(
  url: URL,
  site: URL,
  allowedSubdomains: ReadonlySet<string> = FIRST_PARTY_CRAWL_SUBDOMAINS,
): { normalizedUrl: URL; isSubdomain: boolean } | null {
  if (!/^https?:$/.test(url.protocol) || url.pathname.startsWith("//"))
    return null;
  const kind = classifySiteHost(url.hostname, site.hostname, allowedSubdomains);
  if (!kind) return null;
  if (
    SKIPPED_SITE_FILE.test(pageAddress(url)) ||
    url.pathname
      .split("/")
      .some((segment) => SKIPPED_SITE_SEGMENT.test(segment))
  )
    return null;
  const isSubdomain = kind === "subdomain";
  const normalizedUrl = new URL(isSubdomain ? url.origin : site.origin);
  normalizedUrl.pathname = url.pathname;
  return { normalizedUrl, isSubdomain };
}

interface TextSpan {
  start: number;
  end: number;
}

function findTagSpans(html: string, tagPattern: RegExp): TextSpan[] {
  const spans: TextSpan[] = [];
  const stack: number[] = [];
  for (const match of html.matchAll(tagPattern)) {
    const index = match.index ?? 0;
    const isClose = match[1] === "/";
    if (!isClose) {
      stack.push(index);
    } else if (stack.length > 0) {
      const start = stack.pop() as number;
      spans.push({ start, end: index + match[0].length });
    }
  }
  return spans;
}

function inSpans(index: number, spans: readonly TextSpan[]): boolean {
  for (const span of spans) {
    if (index >= span.start && index <= span.end) return true;
  }
  return false;
}

/**
 * Extracts deduplicated internal and first-party subdomain links from raw HTML
 * before `htmlToText` strips `<a href>` tags. Skips static assets, auth/cart,
 * and legal pages, and ranks `nav` + high-signal product/pricing/docs/use-case
 * links ahead of generic footer links.
 */
export function extractPageLinks(
  html: string,
  baseUrl: string,
  options: {
    maxLinks?: number;
    allowedSubdomains?: ReadonlySet<string>;
  } = {},
): ExtractedPageLink[] {
  const base = URL.parse(baseUrl);
  if (!base || !/^https?:$/.test(base.protocol)) return [];
  const maxLinks = options.maxLinks ?? 60;
  const allowedSubdomains =
    options.allowedSubdomains ?? FIRST_PARTY_FETCH_SUBDOMAINS;

  const stripped = html.replace(
    /<(script|style|noscript|template)[\s\S]*?<\/\1>/gi,
    " ",
  );
  const navSpans = findTagSpans(stripped, /<(\/?)(?:header|nav)\b[^>]*>/gi);
  const footerSpans = findTagSpans(stripped, /<(\/?)footer\b[^>]*>/gi);
  const selfAddress = pageAddress(base);

  const byUrl = new Map<
    string,
    {
      url: string;
      text: string;
      placement: PageLinkPlacement;
      tier: 1 | 2 | 3 | 4;
      isSubdomain: boolean;
      depth: number;
      order: number;
    }
  >();

  let order = 0;
  const anchorPattern =
    /<a\b([^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of stripped.matchAll(anchorPattern)) {
    const rawHref = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (
      !rawHref ||
      rawHref.startsWith("#") ||
      /^(mailto:|tel:|javascript:|data:)/i.test(rawHref)
    ) {
      continue;
    }
    const decodedHref = rawHref.replace(/&amp;/g, "&");
    const parsed = URL.parse(decodedHref, base);
    if (!parsed) continue;

    const link = normalizeSiteLink(parsed, base, allowedSubdomains);
    if (!link) continue;
    const { normalizedUrl, isSubdomain } = link;
    const address = pageAddress(normalizedUrl);
    if (address === selfAddress) continue;

    const segments = normalizedUrl.pathname.split("/").filter(Boolean);
    if (segments.length === 1 && LANGUAGE_PREFIX.test(segments[0] ?? "")) {
      continue;
    }

    const index = match.index ?? 0;
    const placement: PageLinkPlacement = inSpans(index, footerSpans)
      ? "footer"
      : inSpans(index, navSpans)
        ? "nav"
        : "main";
    const text = cleanAnchorText(match[5] ?? "");
    const existing = byUrl.get(address);
    if (existing) {
      if (PLACEMENT_RANK[placement] < PLACEMENT_RANK[existing.placement]) {
        existing.placement = placement;
      }
      if (!existing.text && text) {
        existing.text = text;
      }
      continue;
    }

    byUrl.set(address, {
      url: address,
      text,
      placement,
      tier: pagePriorityTier(normalizedUrl),
      isSubdomain,
      depth: segments.length,
      order: order++,
    });
  }

  return [...byUrl.values()]
    .sort((a, b) => {
      // Nav links first, then high-signal main links, then remaining main/footer links.
      const aScore =
        (a.placement === "nav" ? 0 : a.placement === "main" ? 2 : 5) + a.tier;
      const bScore =
        (b.placement === "nav" ? 0 : b.placement === "main" ? 2 : 5) + b.tier;
      return (
        aScore - bScore ||
        a.tier - b.tier ||
        PLACEMENT_RANK[a.placement] - PLACEMENT_RANK[b.placement] ||
        Number(a.isSubdomain) - Number(b.isSubdomain) ||
        a.depth - b.depth ||
        a.order - b.order
      );
    })
    .slice(0, maxLinks)
    .map(({ url, text, placement }) => ({ url, text, placement }));
}
