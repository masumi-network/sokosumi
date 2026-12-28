import { ssrfSafeFetch } from "@sokosumi/net";
import {
  brandColors,
  brandFonts,
  distinctColors,
  isNeutral,
  normalizeHex,
} from "@sokosumi/utils";

import { decodeEntities } from "@/lib/open-graph-html";

/** What a brand looks like, read from its website. */
export interface BrandVisual {
  /** An image that reads as the brand: the site's logo or best icon. */
  logoUrl: string | null;
  /** Brand colours, most used first; neutrals (white, black, greys) left out. */
  colors: string[];
  /** Explicit page background/surface colour observed from CSS or theme-color. */
  backgroundColor?: string | null;
  /** Font families the site uses, most used first. */
  fonts: string[];
  /** The site's own name, from og:site_name or the title. */
  siteName: string | null;
  /** Photos from the site (og:image first), for post previews. */
  images: string[];
}

const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_CSS_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8_000;
const HEADERS = {
  "User-Agent": "SokosumiBot/1.0 (+https://sokosumi.com)",
  Accept: "text/html,text/css,*/*;q=0.8",
} as const;

function absolute(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function attr(tag: string, name: string): string | null {
  const match = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag);
  return match?.[1]?.trim() || null;
}

function metaContent(html: string, key: string): string | null {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const name = attr(tag, "property") ?? attr(tag, "name");
    if (name?.toLowerCase() === key) return attr(tag, "content");
  }
  return null;
}

const NOT_OUR_LOGO =
  /badge|status|partner|customer|client|award|review|g2|capterra|trustpilot|featured|as-seen/;

const GENERIC_LOGO_WORDS =
  /\b(?:logo|icon|image|company|site|website|brand|main|header|home|homepage|our|the|official|go|to|back|start|link)\b/g;

/**
 * Whether a logo's alt text names someone else ("cardano logo" on nmkr.io): a
 * partner's or a network's logo the site serves itself. An alt that names
 * nobody, or the site's own name in either direction ("Foo" on getfoo.com),
 * stays.
 */
function namesAnotherBrand(alt: string, brand: string): boolean {
  const named = alt
    .toLowerCase()
    .replace(GENERIC_LOGO_WORDS, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
  const own = brand.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return named.length > 1 && !named.includes(own) && !own.includes(named);
}

/**
 * The site's own logo: an <img> whose alt is the brand's name, else one that
 * names itself the logo and is served by the site or names the brand (customer,
 * partner and badge logos are left out), else the apple-touch-icon.
 */
export function findLogo(html: string, base: string): string | null {
  const siteHost = new URL(base).hostname.replace(/^www\./, "");
  const brand = siteHost.split(".")[0] ?? siteHost;
  const named = [...html.matchAll(/<img\b[^>]*>/gi)].find(
    ([tag]) =>
      (attr(tag, "alt") ?? "")
        .toLowerCase()
        .replace(/\blogo\b/g, "")
        .trim() === brand.toLowerCase(),
  );
  const namedSrc = named ? attr(named[0], "src") : null;
  const namedUrl = namedSrc ? absolute(namedSrc, base) : null;
  if (namedUrl) return namedUrl;
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    const src = attr(tag, "src");
    const url = src ? absolute(src, base) : null;
    if (!url) continue;
    const hint =
      `${attr(tag, "alt") ?? ""} ${attr(tag, "class") ?? ""} ${url}`.toLowerCase();
    if (!hint.includes("logo") || NOT_OUR_LOGO.test(hint)) continue;
    if (namesAnotherBrand(attr(tag, "alt") ?? "", brand)) continue;
    const host = new URL(url).hostname;
    if (host.endsWith(siteHost) || hint.includes(brand)) return url;
  }
  const icon = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((match) => match[0])
    .find((tag) => /apple-touch-icon/i.test(attr(tag, "rel") ?? ""));
  const href = icon ? attr(icon, "href") : null;
  return href ? absolute(href, base) : null;
}

const NOT_A_PHOTO =
  /logo|icon|avatar|badge|sprite|pixel|tracking|placeholder|spinner|loader|\.svg(?:$|\?)|\.gif(?:$|\?)/i;

/**
 * Photos that show the business: og:image, then the page's own large images
 * (logos, icons, badges and tracking pixels left out). Best effort.
 */
export function findImages(html: string, base: string, limit = 6): string[] {
  const found: string[] = [];
  const add = (src: string | null) => {
    const url = src ? absolute(decodeEntities(src), base) : null;
    if (url && !NOT_A_PHOTO.test(url) && !found.includes(url)) found.push(url);
  };
  add(metaContent(html, "og:image") ?? metaContent(html, "twitter:image"));
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    if (found.length >= limit) break;
    const tag = match[0];
    const width = Number(attr(tag, "width") ?? "0");
    const hint = `${attr(tag, "alt") ?? ""} ${attr(tag, "class") ?? ""}`;
    if ((width > 0 && width < 200) || NOT_A_PHOTO.test(hint)) continue;
    add(attr(tag, "src") ?? attr(tag, "data-src"));
  }
  return found.slice(0, limit);
}

/**
 * The business's name, from og:site_name or the title. A title often names
 * the page too ("About Us – Tartine Bakery"); the part that matches the
 * domain wins, else the first.
 */
export function siteNameFrom(html: string, base: string): string | null {
  const ogName = metaContent(html, "og:site_name");
  if (ogName) return decodeEntities(ogName).trim() || null;
  const title = /<title[^>]*>([^<]{1,600})<\/title>/i.exec(html)?.[1];
  if (!title) return null;
  const parts = decodeEntities(title)
    .split(/\s[|·–—:-]\s/)
    .map((part) => part.trim())
    .filter(Boolean);
  const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const brand = squash(
    new URL(base).hostname.replace(/^www\./, "").split(".")[0] ?? "",
  );
  const named = brand
    ? parts.find((part) => {
        const squashed = squash(part);
        return (
          squashed.length > 0 &&
          (squashed.includes(brand) || brand.includes(squashed))
        );
      })
    : undefined;
  return named ?? parts[0] ?? null;
}

function parseCssColorToken(raw: string): string | null {
  const hex =
    /#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/.exec(
      raw,
    )?.[1];
  if (hex) {
    if (hex.length === 8) {
      const alpha = Number.parseInt(hex.slice(6, 8), 16) / 255;
      if (alpha < 0.5) return null;
      return normalizeHex(`#${hex.slice(0, 6)}`);
    }
    if (hex.length === 4) {
      const alpha = Number.parseInt(`${hex[3]}${hex[3]}`, 16) / 255;
      if (alpha < 0.5) return null;
      return normalizeHex(`#${hex.slice(0, 3)}`);
    }
    return normalizeHex(`#${hex}`);
  }
  const rgb =
    /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*([0-9.]+%?))?\s*\)/i.exec(
      raw,
    );
  if (rgb) {
    if (rgb[4]) {
      const alpha = rgb[4].endsWith("%")
        ? Number.parseFloat(rgb[4]) / 100
        : Number.parseFloat(rgb[4]);
      if (!Number.isFinite(alpha) || alpha < 0.5) return null;
    }
    const channel = (value: string) =>
      Math.max(0, Math.min(255, Number(value)))
        .toString(16)
        .padStart(2, "0");
    return `#${channel(rgb[1]!)}${channel(rgb[2]!)}${channel(rgb[3]!)}`;
  }
  if (/\bblack\b/i.test(raw)) return "#000000";
  if (/\bwhite\b/i.test(raw)) return "#ffffff";
  return null;
}

const DEFAULT_VAR_SELECTOR_RE = /^(?::root|:host|html|body)$/i;
const DEFAULT_PAGE_SELECTOR_RE = /^(?:html|body)$/i;
const ACTIVE_DARK_VAR_SELECTOR_RE =
  /^(?:\.dark|\.theme-dark|html\.dark|html\.theme-dark|body\.dark|body\.theme-dark|:root\.dark|:root\[data-theme=["']?dark["']?\]|html\[data-theme=["']?dark["']?\]|\[data-theme=["']?dark["']?\])$/i;
const ACTIVE_DARK_PAGE_SELECTOR_RE =
  /^(?:\.dark\s+body|\.theme-dark\s+body|html\.dark\s+body|html\.theme-dark\s+body|html\[data-theme=["']?dark["']?\]\s+body|\[data-theme=["']?dark["']?\]\s+body|body\.dark|body\.theme-dark|body\[data-theme=["']?dark["']?\]|html\.dark|html\[data-theme=["']?dark["']?\])$/i;

function rootHasDarkTheme(html: string): boolean {
  for (const match of html.matchAll(/<(?:html|body)\b[^>]*>/gi)) {
    const tag = match[0];
    const classes = (attr(tag, "class") ?? "").trim().split(/\s+/);
    if (classes.includes("dark") || classes.includes("theme-dark")) return true;
    if (/^dark$/i.test((attr(tag, "data-theme") ?? "").trim())) return true;
  }
  return false;
}

/**
 * Walks top-level CSS rules that apply to the default light/page view,
 * unwrapping `@layer`, `@supports`, and non-dark `@media` blocks while
 * ignoring `@media (... prefers-color-scheme: dark ...)` and inactive rules.
 */
function walkDefaultStyleRules(
  css: string,
  onRule: (selectors: string[], body: string) => void,
): void {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let index = 0;
  while (index < clean.length) {
    while (index < clean.length && /\s/.test(clean[index]!)) index += 1;
    if (index >= clean.length) break;
    const headerStart = index;
    while (
      index < clean.length &&
      clean[index] !== "{" &&
      clean[index] !== ";"
    ) {
      index += 1;
    }
    if (index >= clean.length) break;
    const delimiter = clean[index]!;
    const header = clean.slice(headerStart, index).trim();
    index += 1;
    if (delimiter === ";") continue;
    const bodyStart = index;
    let depth = 1;
    while (index < clean.length && depth > 0) {
      if (clean[index] === "{") depth += 1;
      else if (clean[index] === "}") depth -= 1;
      index += 1;
    }
    const body = clean.slice(bodyStart, depth === 0 ? index - 1 : index);
    if (!header) continue;
    if (header.startsWith("@")) {
      if (/^@media\b/i.test(header)) {
        if (
          /prefers-color-scheme\s*:\s*dark/i.test(header) ||
          /\bprint\b/i.test(header)
        ) {
          continue;
        }
        walkDefaultStyleRules(body, onRule);
      } else if (/^@(?:layer|supports)\b/i.test(header)) {
        walkDefaultStyleRules(body, onRule);
      }
      continue;
    }
    const selectors = header
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (selectors.length > 0) onRule(selectors, body);
  }
}

function defaultThemeColor(html: string): string | null {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const name = attr(tag, "property") ?? attr(tag, "name");
    if (name?.toLowerCase() !== "theme-color") continue;
    const media = attr(tag, "media") ?? "";
    if (/prefers-color-scheme\s*:\s*dark/i.test(media)) continue;
    const color = parseCssColorToken(attr(tag, "content") ?? "");
    if (color) return color;
  }
  return null;
}

/** Observed page surface/background colour from default CSS rules or theme-color. */
export function findBackgroundColor(html: string, css: string): string | null {
  const darkRoot = rootHasDarkTheme(html);
  const vars = new Map<string, string>();
  const pageBackgroundValues: string[] = [];
  walkDefaultStyleRules(css, (selectors, body) => {
    const matchesVarScope = selectors.some(
      (selector) =>
        DEFAULT_VAR_SELECTOR_RE.test(selector) ||
        (darkRoot && ACTIVE_DARK_VAR_SELECTOR_RE.test(selector)),
    );
    if (matchesVarScope) {
      for (const match of body.matchAll(
        /(?<![\w-])(--[\w-]+)\s*:\s*([^;}{]+)/g,
      )) {
        const name = match[1]?.toLowerCase();
        const color = parseCssColorToken(match[2] ?? "");
        if (name && color) vars.set(name, color);
      }
    }
    const matchesPageScope = selectors.some(
      (selector) =>
        DEFAULT_PAGE_SELECTOR_RE.test(selector) ||
        (darkRoot && ACTIVE_DARK_PAGE_SELECTOR_RE.test(selector)),
    );
    if (matchesPageScope) {
      for (const match of body.matchAll(
        /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/gi,
      )) {
        if (match[1]) pageBackgroundValues.push(match[1]);
      }
    }
  });
  const resolveValue = (value: string): string | null => {
    const varMatch = /var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)/i.exec(value);
    if (varMatch) {
      return (
        vars.get(varMatch[1]!.toLowerCase()) ??
        (varMatch[2] ? parseCssColorToken(varMatch[2]) : null)
      );
    }
    return parseCssColorToken(value);
  };
  for (let index = pageBackgroundValues.length - 1; index >= 0; index -= 1) {
    const resolved = resolveValue(pageBackgroundValues[index]!);
    if (resolved) return resolved;
  }
  for (const key of [
    "--background",
    "--bg",
    "--surface",
    "--page-bg",
    "--body-bg",
    "--color-background",
    "--color-surface",
  ]) {
    const value = vars.get(key);
    if (value) return value;
  }
  return defaultThemeColor(html);
}

async function fetchText(url: string, maxBytes: number): Promise<string> {
  const response = await ssrfSafeFetch(url, {
    headers: HEADERS,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    maxResponseBytes: maxBytes,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/**
 * Reads the brand's look from its homepage, or from the page entered when
 * the homepage does not load: logo, colours from its CSS (the page's own
 * styles plus up to two of its stylesheets) and theme-color, fonts and
 * photos. Best effort and SSRF-guarded; never throws.
 */
export async function readBrandVisual(
  rawUrl: string,
  {
    includeDeclaredNeutrals = false,
  }: { includeDeclaredNeutrals?: boolean } = {},
): Promise<BrandVisual> {
  const empty: BrandVisual = {
    logoUrl: null,
    colors: [],
    fonts: [],
    siteName: null,
    images: [],
  };
  let entered: URL;
  try {
    entered = new URL(
      /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`,
    );
  } catch {
    return empty;
  }
  let page = new URL("/", entered);
  let html: string;
  try {
    html = await fetchText(page.toString(), MAX_PAGE_BYTES);
  } catch {
    if (page.toString() === entered.toString()) return empty;
    page = entered;
    try {
      html = await fetchText(page.toString(), MAX_PAGE_BYTES);
    } catch {
      return empty;
    }
  }
  const inline = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((match) => match[1] ?? "")
    .join("\n");
  const styleAttrs = [...html.matchAll(/style\s*=\s*"([^"]*)"/gi)]
    .map((match) => match[1] ?? "")
    .join(";");
  const sheets = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((match) => match[0])
    .filter((tag) => /stylesheet/i.test(attr(tag, "rel") ?? ""))
    .map((tag) => absolute(attr(tag, "href") ?? "", page.toString()))
    .filter((href): href is string => href !== null)
    .slice(0, 2);
  const linked = (
    await Promise.all(
      sheets.map((href) => fetchText(href, MAX_CSS_BYTES).catch(() => "")),
    )
  ).join("\n");
  const css = `${inline}\n${styleAttrs}\n${linked}`;
  const themeColor = normalizeHex(metaContent(html, "theme-color") ?? "");
  const backgroundColor = findBackgroundColor(html, css);
  const colors = brandColors(css, 5, { includeDeclaredNeutrals });
  return {
    logoUrl: findLogo(html, page.toString()),
    colors: distinctColors([
      ...(themeColor && (includeDeclaredNeutrals || !isNeutral(themeColor))
        ? [themeColor]
        : []),
      ...colors,
    ]).slice(0, 5),
    ...(backgroundColor ? { backgroundColor } : {}),
    fonts: brandFonts(css),
    siteName: siteNameFrom(html, page.toString()),
    images: findImages(html, page.toString()),
  };
}
