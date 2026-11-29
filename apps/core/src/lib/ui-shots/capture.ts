import { isIP } from "node:net";
import { ssrfSafeFetch } from "@sokosumi/net";
import type { BrowserContext, HTTPRequest, Page } from "puppeteer-core";

import { isFirstPartyHost } from "@/config/cors-allow-origin";
import { getEnv } from "@/config/env";
import {
  declineCookies,
  finalUrl,
  guardRequest,
  loadPage,
} from "@/lib/site-capture";
import { readRobots } from "@/lib/site-pages";
import { evalWebPageHtml } from "@/services/evals/eval-web-world";
import { UiShotsError } from "./errors";
import { type StagePage, UI_SHOTS_MAX_EXTRA_PATHS } from "./presets";

/** The width a page is captured at, the kit's own default. */
export const CAPTURE_VIEWPORT = { width: 1440, height: 900 } as const;
/** How much of a long page is kept: the plane shows a few screens at most. */
const MAX_PAGE_HEIGHT = 3_000;
const MAX_STYLESHEET_BYTES = 2_000_000;
const MAX_CSS_BYTES = 4_000_000;
/** One font or picture inlined into the stage. */
const MAX_ASSET_BYTES = 3_000_000;
/** Every font and picture inlined into the stage together. */
const MAX_INLINED_BYTES = 24_000_000;
const ASSET_TIMEOUT_MS = 10_000;
const ASSET_FETCHES_AT_ONCE = 6;
const SETTLE_MS = 1_200;
const PLACEHOLDER = "ui-shot-asset:";
/** What stands in for a font or picture that was not inlined: nothing. */
const NOTHING = "data:,";

const ACCOUNT_PATH =
  /\/(log-?in|log-?out|sign-?in|sign-?up|sign-?out|auth|oauth2?|sso|account|my-account)(\/|$)/i;
const SECRET_PARAM = /token|key|secret|session|code|sig|auth|pass/i;
const PRIVATE_SUFFIX = /(^|\.)(localhost|local|internal|lan|home\.arpa)$/i;

function refused(message: string): UiShotsError {
  return new UiShotsError("refused", message);
}

function appHosts(): string[] {
  const env = getEnv();
  return [env.WEB_APP_BASE_URL, env.CMO_APP_BASE_URL].map((url) =>
    new URL(url).hostname.toLowerCase(),
  );
}

/**
 * An address UI shots may film: a public https page an anonymous visitor
 * sees. Never Sokosumi or CMO.xyz, never a sign-in or account page, never
 * an address carrying a key or a session, never a private host.
 */
export function shotUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw refused("That is not a web address.");
  }
  if (url.protocol !== "https:")
    throw refused("UI shots film https pages only.");
  if (url.username || url.password)
    throw refused("Remove the sign-in details from the address.");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    isIP(host.replace(/^\[|\]$/g, "")) !== 0 ||
    !host.includes(".") ||
    PRIVATE_SUFFIX.test(host)
  )
    throw refused("UI shots film public websites only.");
  if (isFirstPartyHost(host) || appHosts().includes(host))
    throw refused("UI shots cannot film Sokosumi or CMO.xyz pages.");
  if (ACCOUNT_PATH.test(url.pathname))
    throw refused("UI shots film public pages, not sign-in or account pages.");
  if ([...url.searchParams.keys()].some((name) => SECRET_PARAM.test(name)))
    throw refused("Remove the key or session from the address.");
  url.hash = "";
  return url;
}

/**
 * The pages a job films: the address and up to two more paths of its site.
 * In an eval lane only pages of the eval web world, which are never fetched.
 */
export function uiShotsUrls(
  url: string,
  paths: readonly string[],
  options: { evalLane: boolean },
): string[] {
  if (paths.length > UI_SHOTS_MAX_EXTRA_PATHS)
    throw refused(
      `UI shots film at most ${UI_SHOTS_MAX_EXTRA_PATHS + 1} pages.`,
    );
  const first = shotUrl(url);
  const pages = [first.href];
  for (const path of paths) {
    let next: URL;
    try {
      next = new URL(path.trim(), first);
    } catch {
      throw refused("That is not a web address.");
    }
    if (next.origin !== first.origin)
      throw refused("Extra pages must be on the same site as the first.");
    pages.push(shotUrl(next.href).href);
  }
  const unique = [...new Set(pages)];
  if (options.evalLane && unique.some((page) => !evalWebPageHtml(page)))
    throw refused("In an eval lane UI shots film eval web world pages only.");
  return unique;
}

/** A page as the stage takes it, and the CSS it needs. */
export interface CapturedPage extends StagePage {
  html: string;
}

export interface CapturedSite {
  htmlClass: string;
  css: string;
  pages: CapturedPage[];
}

interface SerializedPage {
  html: string;
  htmlClass: string;
  base: string;
  wrapperClass: string;
  wrapperStyle: string;
  sheets: { text: string | null; href: string | null }[];
  assets: string[];
  width: number;
  height: number;
  focus: { x: number; y: number } | null;
}

/**
 * Runs in the page: its body without scripts, event handlers or embeds,
 * every picture's address swapped for a placeholder, and its stylesheets'
 * rules (or the address of a sheet the page may not read).
 */
function serializePage(input: {
  focus: string | null;
  maxHeight: number;
  placeholder: string;
}): SerializedPage {
  let focus: SerializedPage["focus"] = null;
  if (input.focus) {
    try {
      const element = document.querySelector(input.focus);
      if (element) {
        const box = element.getBoundingClientRect();
        focus = {
          x: box.left + box.width / 2 + window.scrollX,
          y: box.top + box.height / 2 + window.scrollY,
        };
      }
    } catch {
      // Not a selector: the camera keeps its default aim.
    }
  }
  const sheets: SerializedPage["sheets"] = [];
  const readSheet = (sheet: CSSStyleSheet) => {
    try {
      const rules: string[] = [];
      for (const rule of sheet.cssRules) {
        if (rule instanceof CSSImportRule && rule.styleSheet)
          readSheet(rule.styleSheet);
        else rules.push(rule.cssText);
      }
      sheets.push({ text: rules.join("\n"), href: sheet.href });
    } catch {
      sheets.push({ text: null, href: sheet.href });
    }
  };
  for (const sheet of document.styleSheets)
    if (!sheet.disabled && !sheet.media.mediaText.includes("print"))
      readSheet(sheet);

  const body = document.body;
  // A copy in an inert document: a picture given a new address there loads
  // nothing.
  const clone = document.implementation
    .createHTMLDocument("")
    .importNode(body, true);
  const assets: string[] = [];
  const swap = (element: Element, attribute: string, address: string) => {
    if (/^https?:/i.test(address)) {
      element.setAttribute(attribute, `${input.placeholder}${assets.length}`);
      assets.push(address);
    } else if (!address.startsWith("data:")) element.removeAttribute(attribute);
  };
  const liveImages = [...body.querySelectorAll("img")];
  [...clone.querySelectorAll("img")].forEach((image, index) => {
    const live = liveImages[index];
    for (const attribute of ["srcset", "sizes", "loading"])
      image.removeAttribute(attribute);
    swap(image, "src", live?.currentSrc || live?.src || "");
  });
  for (const video of clone.querySelectorAll("video")) {
    video.removeAttribute("src");
    video.removeAttribute("autoplay");
    swap(video, "poster", (video as HTMLVideoElement).poster);
  }
  for (const element of clone.querySelectorAll(
    "script, noscript, iframe, frame, object, embed, link, meta, base, source, audio",
  ))
    element.remove();
  for (const element of clone.querySelectorAll("*"))
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      if (
        name.startsWith("on") ||
        /^\s*javascript:/i.test(attribute.value) ||
        name === "srcdoc"
      )
        element.removeAttribute(attribute.name);
    }
  const style = getComputedStyle(body);
  const page = getComputedStyle(document.documentElement);
  const transparent = (colour: string) =>
    colour === "transparent" || colour === "rgba(0, 0, 0, 0)";
  const background = !transparent(style.backgroundColor)
    ? style.backgroundColor
    : !transparent(page.backgroundColor)
      ? page.backgroundColor
      : "#ffffff";
  return {
    html: clone.innerHTML,
    htmlClass: document.documentElement.className,
    base: document.baseURI,
    wrapperClass: body.className,
    wrapperStyle: [
      "position:relative",
      "overflow:hidden",
      `background-color:${background}`,
      `color:${style.color}`,
      `font-family:${style.fontFamily}`,
      `font-size:${style.fontSize}`,
      `line-height:${style.lineHeight}`,
    ].join(";"),
    sheets,
    assets,
    width: window.innerWidth,
    height: Math.min(
      Math.max(document.documentElement.scrollHeight, window.innerHeight),
      input.maxHeight,
    ),
    focus,
  };
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

const CSS_URL = /url\(\s*(['"]?)([^'")]*)\1\s*\)/g;

/** Every `url()` in CSS made absolute against the sheet it came from. */
function absoluteCss(text: string, base: string): string {
  return text.replace(CSS_URL, (whole, _quote: string, reference: string) => {
    if (reference.startsWith("data:")) return whole;
    try {
      return `url("${new URL(reference, base).href}")`;
    } catch {
      return `url("${NOTHING}")`;
    }
  });
}

async function fetchBytes(
  address: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  try {
    const response = await ssrfSafeFetch(address, {
      maxResponseBytes: maxBytes,
      signal: AbortSignal.any([signal, AbortSignal.timeout(ASSET_TIMEOUT_MS)]),
    });
    if (!response.ok) return null;
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      contentType: (response.headers.get("content-type") ?? "")
        .split(";")[0]!
        .trim()
        .toLowerCase(),
    };
  } catch {
    return null;
  }
}

const FONT_FILE = /\.(woff2?|ttf|otf|eot)(\?|#|$)/i;

/** A data URI for a font or picture; null for anything else. */
function dataUri(
  address: string,
  fetched: { bytes: Buffer; contentType: string },
): string | null {
  const { contentType } = fetched;
  const font =
    contentType.startsWith("font/") ||
    /^application\/(x-)?font/.test(contentType) ||
    contentType === "application/vnd.ms-fontobject" ||
    (FONT_FILE.test(address) &&
      (contentType === "application/octet-stream" || contentType === ""));
  if (!font && !contentType.startsWith("image/")) return null;
  const type =
    font && !contentType.startsWith("font/") ? "font/woff2" : contentType;
  return `data:${type};base64,${fetched.bytes.toString("base64")}`;
}

/**
 * Fonts and pictures as data URIs, through the same SSRF guard as the page,
 * one at a time per slot, until the stage's byte budget is spent. In an
 * eval lane nothing is fetched and nothing is inlined.
 */
async function inlineAssets(
  addresses: readonly string[],
  options: { fetch: boolean; signal: AbortSignal },
): Promise<Map<string, string>> {
  const inlined = new Map<string, string>();
  if (!options.fetch) return inlined;
  const queue = [...new Set(addresses)];
  let spent = 0;
  const worker = async () => {
    for (let address = queue.shift(); address; address = queue.shift()) {
      if (spent >= MAX_INLINED_BYTES) return;
      const fetched = await fetchBytes(
        address,
        MAX_ASSET_BYTES,
        options.signal,
      );
      if (!fetched || spent + fetched.bytes.byteLength > MAX_INLINED_BYTES)
        continue;
      const uri = dataUri(address, fetched);
      if (!uri) continue;
      spent += fetched.bytes.byteLength;
      inlined.set(address, uri);
    }
  };
  await Promise.all(Array.from({ length: ASSET_FETCHES_AT_ONCE }, worker));
  return inlined;
}

async function abortUnlessData(request: HTTPRequest): Promise<void> {
  if (request.url().startsWith("data:"))
    await request.continue().catch(() => undefined);
  else await request.abort("blockedbyclient").catch(() => undefined);
}

/** Opens a live page through the request guard, as an anonymous visitor. */
async function openLivePage(
  page: Page,
  address: string,
  signal: AbortSignal,
): Promise<void> {
  const url = new URL(address);
  if (!(await readRobots(url.origin)).allows(url.pathname))
    throw refused("This site's robots.txt asks not to be captured.");
  const target = shotUrl(await finalUrl(address)).href;
  page.on("request", (request) => {
    void guardRequest(request, signal);
  });
  const response = await loadPage(page, target);
  if (!response || response.status() >= 400)
    throw new UiShotsError("failed", "The page did not load.");
  // A script can move the page after it loads; it must still be filmable.
  shotUrl(page.url());
  await declineCookies(page);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  // Lazy pictures load only once they scroll into view.
  await page
    .evaluate(async () => {
      for (let screen = 1; screen <= 3; screen++) {
        window.scrollTo(0, window.innerHeight * screen);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      window.scrollTo(0, 0);
    })
    .catch(() => undefined);
}

/**
 * Captures each page in a fresh browser context: no cookies, no storage,
 * no credentials, only what an anonymous visitor sees. Live pages load
 * through the SSRF guard after robots.txt allows them; in an eval lane the
 * page comes from the eval web world by `setContent` and nothing else
 * loads. Scripts are stripped, CSS and fonts inlined within size caps.
 */
export async function captureSite(
  context: BrowserContext,
  urls: readonly string[],
  focus: string | undefined,
  options: { evalLane: boolean; checkTime: () => void },
): Promise<CapturedSite> {
  const abort = new AbortController();
  const serialized: SerializedPage[] = [];
  try {
    for (const address of urls) {
      options.checkTime();
      const page = await context.newPage();
      try {
        await page.setViewport({ ...CAPTURE_VIEWPORT, deviceScaleFactor: 1 });
        await page.setRequestInterception(true);
        if (options.evalLane) {
          const html = evalWebPageHtml(address);
          if (!html) throw refused("This page is not in the eval web world.");
          page.on("request", (request) => {
            void abortUnlessData(request);
          });
          await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
        } else {
          await openLivePage(page, address, abort.signal);
        }
        // The bundler wraps named functions in `__name(...)`.
        await page.evaluate("globalThis.__name = (fn) => fn");
        serialized.push(
          await page.evaluate(serializePage, {
            focus: focus ?? null,
            maxHeight: MAX_PAGE_HEIGHT,
            placeholder: PLACEHOLDER,
          }),
        );
      } finally {
        await page.close().catch(() => undefined);
      }
    }
    options.checkTime();
    return await assemble(serialized, {
      fetch: !options.evalLane,
      signal: abort.signal,
    });
  } finally {
    abort.abort();
  }
}

async function assemble(
  serialized: readonly SerializedPage[],
  options: { fetch: boolean; signal: AbortSignal },
): Promise<CapturedSite> {
  const sheets = new Set<string>();
  for (const page of serialized) {
    for (const sheet of page.sheets) {
      let text = sheet.text;
      if (text === null && sheet.href && options.fetch) {
        const fetched = await fetchBytes(
          sheet.href,
          MAX_STYLESHEET_BYTES,
          options.signal,
        );
        text =
          fetched?.contentType === "text/css"
            ? fetched.bytes.toString("utf8")
            : null;
      }
      if (text) sheets.add(absoluteCss(text, sheet.href ?? page.base));
    }
  }
  let css = [...sheets].join("\n");
  if (Buffer.byteLength(css) > MAX_CSS_BYTES)
    throw new UiShotsError(
      "failed",
      "This page's styles are too large to film.",
    );
  const cssAddresses = [...css.matchAll(CSS_URL)]
    .map((match) => match[2]!)
    .filter((address) => /^https?:/i.test(address));
  // Fonts first: a page in the wrong typeface reads as broken.
  const ordered = [
    ...cssAddresses.filter((address) => FONT_FILE.test(address)),
    ...serialized.flatMap((page) => page.assets),
    ...cssAddresses.filter((address) => !FONT_FILE.test(address)),
  ];
  const inlined = await inlineAssets(ordered, options);
  css = css.replace(CSS_URL, (whole, _quote: string, address: string) =>
    address.startsWith("data:")
      ? whole
      : `url("${inlined.get(address) ?? NOTHING}")`,
  );
  const placeholders = new RegExp(`${PLACEHOLDER}(\\d+)`, "g");
  return {
    htmlClass: serialized[0]?.htmlClass ?? "",
    css,
    pages: serialized.map((page, index) => ({
      name: `p${index}`,
      width: page.width,
      height: page.height,
      focus: page.focus,
      html: `<div class="${escapeAttribute(page.wrapperClass)}" style="${escapeAttribute(page.wrapperStyle)}">${page.html.replace(
        placeholders,
        (_, number: string) =>
          inlined.get(page.assets[Number(number)]!) ?? NOTHING,
      )}</div>`,
    })),
  };
}
