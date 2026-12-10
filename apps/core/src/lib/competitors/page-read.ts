import { ssrfSafeFetch } from "@sokosumi/net";

import { canonicalizeTrendHandle } from "@/clients/trend-providers/normalize";
import { socialLinks } from "@/soko-bot-runner/local-tools";

import { MIN_PAGE_CHARS, pageLines, stableLines } from "./page-diff";
import { bareHost } from "./text";

/** Says who is reading and where to complain, as a polite crawler does. */
const HEADERS = {
  "User-Agent": "CMOxyzBot/1.0 (+https://cmo.xyz; competitor page check)",
  Accept: "text/html,application/xhtml+xml",
  "Accept-Language": "en-US,en;q=0.9",
};
const TIMEOUT_MS = 15_000;
const DISCOVER_TIMEOUT_MS = 6_000;
const MAX_HTML_BYTES = 3_000_000;

export interface CompetitorPage {
  /** Where the page was read after redirects. */
  url: string;
  html: string;
  /** What both reads of it show, one statement per line. */
  lines: string[];
}

export interface CompetitorHomepageDiscovery {
  pricingUrl?: string;
  instagramHandle?: string;
  facebookHandle?: string;
  tiktokHandle?: string;
  xHandle?: string;
  linkedinHandle?: string;
  youtubeHandle?: string;
}

async function fetchHtml(
  url: string,
  timeoutMs = TIMEOUT_MS,
): Promise<{ html: string; url: string } | null> {
  let finalUrl = url;
  const response = await ssrfSafeFetch(url, {
    headers: HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
    maxResponseBytes: MAX_HTML_BYTES,
    onFinalUrl: (final) => {
      finalUrl = final;
    },
  });
  if (!response.ok) return null;
  if (!(response.headers.get("content-type") ?? "").includes("html"))
    return null;
  return { html: await response.text(), url: finalUrl };
}

/**
 * Reads a page twice and keeps what both reads show, so a banner or
 * testimonial that rotates per visit never counts as a change. Null when the
 * page does not load as HTML or shows too little text to compare (a
 * JavaScript shell, a bot block).
 */
export async function readCompetitorPage(
  url: string,
): Promise<CompetitorPage | null> {
  // One after the other: at once, a cache tends to serve the same copy twice.
  const first = await fetchHtml(url);
  const second = first ? await fetchHtml(url) : null;
  if (!first || !second) return null;
  const lines = stableLines(pageLines(first.html), pageLines(second.html));
  if (lines.join("\n").length < MIN_PAGE_CHARS) return null;
  return { url: first.url, html: first.html, lines };
}

const PRICING_PATH =
  /\/(?:pricing|prices?|plans?|preise|tarifs?|precios)(?:[/.-][\w-]*)?\/?$/i;

/** The pricing page a homepage links to, on the same site. */
export function pricingLink(html: string, pageUrl: string): string | null {
  const base = URL.parse(pageUrl);
  if (!base) return null;
  for (const [, href = ""] of html.matchAll(
    /<a\b[^>]*\bhref=["']([^"']+)["']/gi,
  )) {
    const url = URL.parse(href.replace(/&amp;/g, "&"), base);
    if (
      url &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      bareHost(url.hostname) === bareHost(base.hostname) &&
      PRICING_PATH.test(url.pathname)
    ) {
      url.search = "";
      url.hash = "";
      return url.href;
    }
  }
  return null;
}

/** The first profile a homepage links to on a network, as its handle. */
export function profileHandle(
  html: string,
  host: "instagram.com" | "facebook.com",
): string | null {
  for (const link of socialLinks(html)) {
    const url = URL.parse(link);
    if (url?.hostname !== host) continue;
    const handle = url.pathname.split("/").filter(Boolean)[0] ?? "";
    if (
      /^[a-z0-9._-]{2,80}$/i.test(handle) &&
      !RESERVED.has(handle.toLowerCase())
    )
      return handle.toLowerCase();
  }
  return null;
}

const RESERVED = new Set([
  "p",
  "reel",
  "reels",
  "explore",
  "stories",
  "tv",
  "pages",
  "groups",
  "events",
  "profile.php",
  "people",
  "watch",
  "login",
  "help",
  "policies",
  "privacy",
]);

const RESERVED_X = new Set([
  "home",
  "explore",
  "search",
  "i",
  "intent",
  "share",
  "hashtag",
  "login",
  "signup",
  "settings",
  "privacy",
  "tos",
]);

const RESERVED_TIKTOK = new Set([
  "discover",
  "explore",
  "following",
  "foryou",
  "live",
  "login",
  "music",
  "search",
  "tag",
  "upload",
]);

const RESERVED_YOUTUBE = new Set([
  "watch",
  "shorts",
  "playlist",
  "results",
  "feed",
  "gaming",
  "live",
  "embed",
  "redirect",
]);

/** Extracts the pricing page and social profiles linked from a homepage. */
export function extractCompetitorHomepageFields(
  html: string,
  pageUrl: string,
): CompetitorHomepageDiscovery {
  const discovered: CompetitorHomepageDiscovery = {};
  const pricing = pricingLink(html, pageUrl);
  if (pricing) discovered.pricingUrl = pricing;
  const instagram = profileHandle(html, "instagram.com");
  if (instagram) discovered.instagramHandle = instagram;
  const facebook = profileHandle(html, "facebook.com");
  if (facebook) discovered.facebookHandle = facebook;

  for (const link of socialLinks(html)) {
    const url = URL.parse(link);
    if (!url) continue;
    const host = url.hostname;
    const first = (url.pathname.split("/").filter(Boolean)[0] ?? "")
      .toLowerCase()
      .replace(/^@/, "");

    if (!discovered.xHandle && (host === "x.com" || host === "twitter.com")) {
      if (first && !RESERVED_X.has(first)) {
        const handle = canonicalizeTrendHandle("x", link);
        if (handle) discovered.xHandle = handle;
      }
    } else if (!discovered.tiktokHandle && host === "tiktok.com") {
      if (first && !RESERVED_TIKTOK.has(first)) {
        const handle = canonicalizeTrendHandle("tiktok", link);
        if (handle) discovered.tiktokHandle = handle;
      }
    } else if (!discovered.linkedinHandle && host === "linkedin.com") {
      if (first === "company" || first === "in") {
        const handle = canonicalizeTrendHandle("linkedin", link);
        if (handle) discovered.linkedinHandle = handle;
      }
    } else if (!discovered.youtubeHandle && host === "youtube.com") {
      if (first && !RESERVED_YOUTUBE.has(first)) {
        const handle = canonicalizeTrendHandle("youtube", link);
        if (handle) discovered.youtubeHandle = handle;
      }
    }
  }
  return discovered;
}

/**
 * Best-effort single read of a competitor homepage when a member adds it,
 * discovering its pricing page and social accounts without blocking add on
 * slow or unreachable sites.
 */
export async function discoverCompetitorFromHomepage(
  websiteUrl: string,
): Promise<CompetitorHomepageDiscovery> {
  try {
    const page = await fetchHtml(websiteUrl, DISCOVER_TIMEOUT_MS);
    if (!page) return {};
    return extractCompetitorHomepageFields(page.html, page.url);
  } catch {
    return {};
  }
}
