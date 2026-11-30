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

/**
 * The site's own logo: an <img> that names itself the logo and is served by
 * the site or names the brand (customer and badge logos are left out), else
 * the apple-touch-icon.
 */
export function findLogo(html: string, base: string): string | null {
  const siteHost = new URL(base).hostname.replace(/^www\./, "");
  const brand = siteHost.split(".")[0] ?? siteHost;
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    const src = attr(tag, "src");
    const url = src ? absolute(src, base) : null;
    if (!url) continue;
    const hint =
      `${attr(tag, "alt") ?? ""} ${attr(tag, "class") ?? ""} ${url}`.toLowerCase();
    if (!hint.includes("logo") || NOT_OUR_LOGO.test(hint)) continue;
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
  const hex = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/.exec(raw)?.[0];
  if (hex) return normalizeHex(hex);
  const rgb = /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\b/i.exec(raw);
  if (rgb) {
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

/** Remove `@media (... prefers-color-scheme: dark ...) { ... }` blocks so light sites stay light. */
function stripDarkColorSchemeMedia(css: string): string {
  const marker = /@media[^{]*prefers-color-scheme\s*:\s*dark[^{]*\{/gi;
  let result = "";
  let cursor = 0;
  for (const match of css.matchAll(marker)) {
    const start = match.index ?? 0;
    if (start < cursor) continue;
    result += css.slice(cursor, start);
    let depth = 1;
    let index = start + match[0].length;
    while (index < css.length && depth > 0) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") depth -= 1;
      index += 1;
    }
    cursor = index;
  }
  return result + css.slice(cursor);
}

/** Observed page surface/background colour from default CSS rules or theme-color. */
export function findBackgroundColor(html: string, css: string): string | null {
  const defaultCss = stripDarkColorSchemeMedia(css);
  const vars = new Map<string, string>();
  for (const match of defaultCss.matchAll(
    /(?<![\w-])(--[\w-]+)\s*:\s*([^;}{]+)/g,
  )) {
    const name = match[1]?.toLowerCase();
    const color = parseCssColorToken(match[2] ?? "");
    if (name && color && !vars.has(name)) vars.set(name, color);
  }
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
  for (const match of defaultCss.matchAll(
    /(?:^|[}\s,])(?:html|body)(?:\s*,\s*(?:html|body))*\s*\{([^}]*)\}/gi,
  )) {
    const decls = match[1] ?? "";
    const bgProp =
      /(?:^|;)\s*background-color\s*:\s*([^;]+)/i.exec(decls) ??
      /(?:^|;)\s*background\s*:\s*([^;]+)/i.exec(decls);
    const resolved = bgProp?.[1] ? resolveValue(bgProp[1]) : null;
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
  return normalizeHex(metaContent(html, "theme-color") ?? "");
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
