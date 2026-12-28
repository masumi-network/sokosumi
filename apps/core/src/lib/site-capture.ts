import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ssrfSafeFetch, ssrfSafeStreamFetch } from "@sokosumi/net";
import type { Browser, HTTPRequest, HTTPResponse, Page } from "puppeteer-core";
import sharp from "sharp";

import { getEnv } from "@/config/env";
import {
  deadlineSignal,
  Slot,
  takeHeavySlotForBrowser,
} from "@/lib/heavy-work";
import {
  BOT_CHECK_MAX_TEXT,
  botCheckInHeaders,
  findBotCheck,
} from "@/lib/site-bot-check";
import {
  classifySiteHost,
  FIRST_PARTY_CRAWL_SUBDOMAINS,
} from "@/lib/site-links";
import { sweepStaleTemp } from "@/lib/temp-space";

/** What one page looked like: its screenshot and the pictures on it. */
export interface PageCapture {
  /** The address after redirects. */
  url: string;
  title: string;
  /** JPEG of the first screen. */
  screenshot: Buffer;
  /** Large pictures on the page, biggest first. */
  images: SiteImage[];
  /** Video files the page plays, biggest on screen first. */
  videos: SiteVideo[];
  /** Where the page's header and footer lead on its own site. */
  links: SiteLink[];
  /** JPEG of the page from the top, when `fullScreens` asked for it. */
  fullPage?: Buffer;
  /** The page cut into its sections, top to bottom, when `sections` asked. */
  sections: SiteSection[];
  /** What a visitor reads on the page, when `read` asked. */
  text?: string;
  /** The page's own description of itself (its meta description), when `read` asked. */
  description?: string;
  /** Every address on the page's own site it links to, when `read` asked. */
  onSiteLinks?: string[];
}

export interface SiteLink {
  url: string;
  text: string;
  place: "header" | "footer";
}

/** What a section of a page is for, read from its markup and words. */
export type SiteSectionKind =
  | "hero"
  | "pricing"
  | "testimonials"
  | "customers"
  | "faq"
  | "product"
  | "features"
  | "cta"
  | "section";

export interface SiteSection {
  kind: SiteSectionKind;
  /** Its heading, or its first words. */
  title: string;
  /** JPEG of the section alone. */
  screenshot: Buffer;
}

export interface SiteImage {
  url: string;
  width: number;
  height: number;
  alt: string;
}

/** A video file a page plays: a product demo, a hero loop. */
export interface SiteVideo {
  url: string;
  posterUrl?: string | null;
  title?: string | null;
  alt?: string | null;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  pageUrl: string;
  contentType?: string | null;
}

export const DESKTOP = { width: 1440, height: 900 } as const;
export const MOBILE = { width: 390, height: 844 } as const;

/** A capture's viewport, and optionally a sharper or taller screenshot. */
export interface CaptureViewport {
  width: number;
  height: number;
  /** Device pixels per CSS pixel; 1 when omitted. */
  scale?: number;
  /** How many screens down the screenshot reaches; 1 when omitted. */
  screens?: number;
  /** Also keep the page from the top, this many screens at most. */
  fullScreens?: number;
  /** Also cut the page into its sections, this many at most. */
  sections?: number;
  /** Also read the page's words and every link to its own site. */
  read?: boolean;
  /**
   * Added to the browser's own user agent, so the site's owner can recognise
   * our visit and allow it. It adds a name; it never hides the browser's.
   */
  agent?: string;
  /** Told why the page gave no capture, right before it returns null. */
  onMiss?: (miss: CaptureMiss) => void;
}

/** Why a page gave no capture. Safe to log: no address and no page text. */
export interface CaptureMiss {
  reason: /** Its firewall showed a check meant to stop automated visitors. */
    | "bot_check"
    /** It answered 403 or 429, without saying which check refused us. */
    | "refused"
    | "http_error"
    | "no_response"
    | "styles_missing"
    /** It drew one flat colour. */
    | "blank"
    | "timed_out"
    | "failed";
  status?: number;
  /** The firewall that answered, when it said so. */
  by?: string;
}

/** The site turned our browser away; a person may still see the page. */
export function turnedAway(miss: CaptureMiss): boolean {
  return miss.reason === "bot_check" || miss.reason === "refused";
}

/** A page a video needed gave no picture. */
export class SiteShotUnavailable extends Error {
  constructor(readonly miss: CaptureMiss) {
    super(`The site gave no picture: ${miss.reason}`);
    this.name = "SiteShotUnavailable";
  }
}

const NAVIGATION_TIMEOUT_MS = 20_000;
const NETWORK_IDLE_TIMEOUT_MS = 8_000;
const SETTLE_MS = 1_500;
const MAX_RESOURCE_BYTES = 8_000_000;
const JPEG_QUALITY = 72;
const LAZY_IMAGE_WAIT_MS = 4_000;
/**
 * A shot whose colours spread less than this is one flat colour, a page that
 * never drew: studio.nmkr.io blank measured 0, nmkr.io and cmo.xyz 35 to 52.
 */
const MIN_PAGE_COLOUR_SPREAD = 2;

/** Whether a screenshot is one flat colour. */
export async function isBlank(image: Buffer): Promise<boolean> {
  const { channels } = await sharp(image).stats();
  return (
    Math.max(...channels.map((channel) => channel.stdev)) <
    MIN_PAGE_COLOUR_SPREAD
  );
}
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "user-agent",
] as const;

/**
 * What the browser says it takes, for the guarded fetch to repeat; never
 * cookies or credentials. An image service answers a request without `accept`
 * with an error, and the page shows an empty box where the picture belongs.
 */
export function forwardedRequestHeaders(
  asked: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    FORWARDED_REQUEST_HEADERS.flatMap((name) =>
      asked[name] ? [[name, asked[name]]] : [],
    ),
  );
}
/** Smaller pictures are icons, avatars and logos, not material. */
const MIN_IMAGE_WIDTH = 480;
const MIN_IMAGE_HEIGHT = 270;
const MAX_IMAGES = 8;
/** Narrower videos are icons and decorations, not material. */
const MIN_VIDEO_WIDTH = 120;
const MAX_PAGE_VIDEOS = 6;
/** Pages open at once in this process: more starve each other's requests. */
const MAX_OPEN_PAGES = 3;
/** Requests a page cannot render without; one that fails is tried again. */
const ESSENTIAL = new Set(["document", "stylesheet", "script", "font"]);

let openPages = 0;
const waiting: (() => void)[] = [];

async function openSlot(): Promise<() => void> {
  if (openPages >= MAX_OPEN_PAGES) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  openPages++;
  return () => {
    openPages--;
    waiting.shift()?.();
  };
}

/**
 * Chromium on this instance, one at a time. Outside a heavy step it also
 * takes the instance's heavy slot (`lib/heavy-work.ts`), so it never runs
 * beside a settlement or a video's preparation; inside one (a settlement's
 * cards, a preparation's site capture) it runs under that step's hold.
 */
const browserSlot = new Slot();

/**
 * No browser was free before the caller's signal ended its wait. Capacity,
 * not a broken page: retry later instead of going on without the source.
 */
export class BrowserBusy extends Error {
  constructor(cause: unknown) {
    super("Every browser on this instance stayed busy", { cause });
    this.name = "BrowserBusy";
  }
}

const browserBusy = (reason: unknown) => new BrowserBusy(reason);

/**
 * A browser without a network of its own: its proxy is a closed port, for
 * loopback addresses too, and WebRTC follows it. Set at launch, so it holds
 * for the browser's whole life. The headless shell of the production pack
 * reads the first WebRTC name, a full Chrome the second.
 */
const NO_NETWORK_ARGS = [
  "--proxy-server=http://127.0.0.1:9",
  "--proxy-bypass-list=<-loopback>",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
];

interface BrowserOptions {
  softwareRendering?: boolean;
  /** Pages load addresses themselves. Never for a page from a site. */
  network?: boolean;
}

async function launchBrowser(options?: BrowserOptions): Promise<Browser> {
  const env = getEnv();
  const puppeteer = await import("puppeteer-core");
  const args = [
    ...(options?.network ? [] : NO_NETWORK_ARGS),
    ...(options?.softwareRendering ? ["--disable-gpu"] : []),
  ];
  const launching = env.CHROMIUM_EXECUTABLE_PATH
    ? puppeteer.launch({
        headless: true,
        args,
        executablePath: env.CHROMIUM_EXECUTABLE_PATH,
      })
    : import("@sparticuz/chromium-min").then(async ({ default: chromium }) => {
        chromium.setGraphicsMode = false;
        await sweepStaleTemp();
        const executablePath = await chromium.executablePath(
          env.CHROMIUM_EXECUTABLE_URL,
        );
        // The downloaded pack stays beside what was unpacked from it, and
        // nothing reads it again: the temp directory needs that room.
        await rm(path.join(tmpdir(), "chromium-pack"), {
          recursive: true,
          force: true,
        }).catch(() => undefined);
        return puppeteer.launch({
          args: [...chromium.args, ...args],
          headless: true,
          executablePath,
        });
      });
  return launching.catch((error: unknown) => {
    // A start that timed out is a starved instance, not a broken caller.
    if (error instanceof Error && error.name === "TimeoutError")
      throw new BrowserBusy(error);
    throw error;
  });
}

/**
 * Runs `work` with a headless Chromium: a local Chrome when
 * `CHROMIUM_EXECUTABLE_PATH` is set, else the `@sparticuz/chromium-min` pack
 * (Vercel). One at a time per instance; the rest wait their turn. The
 * browser always closes. Without `network`, its pages get only what request
 * interception answers.
 *
 * `signal` is the caller's whole budget, wait and work together, capped by
 * the invocation's deadline (`runBefore`). Aborted before `work` starts
 * (waiting, or Chromium still starting), or by the deadline, it throws
 * `BrowserBusy`: capacity, retried later. Aborted later by the caller's own
 * budget, it rejects with that reason. Either way it rejects at once, closes
 * the browser (once it is up, if it was still starting; killed if `close`
 * hangs) and only then frees the slot: `work` may still be in non-browser
 * steps, but no second Chromium starts beside this one.
 */
export async function withBrowser<T>(
  work: (browser: Browser, signal: AbortSignal | undefined) => Promise<T>,
  options?: BrowserOptions & { signal?: AbortSignal },
): Promise<T> {
  const deadline = deadlineSignal();
  const signals = [options?.signal, deadline].filter(
    (candidate): candidate is AbortSignal => candidate !== undefined,
  );
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  // Before any await: a step's hold counts this browser from the call on.
  const leaveHeavy = await takeHeavySlotForBrowser(signal, browserBusy);
  let releaseBrowser: () => void;
  try {
    releaseBrowser = await browserSlot.take(signal, browserBusy);
  } catch (error) {
    leaveHeavy();
    throw error;
  }
  const browser = launchBrowser(options);
  let shutting: Promise<void> | undefined;
  const shut = () => {
    shutting ??= (async () => {
      const open = await browser.catch(() => undefined);
      if (open) await closeBrowser(open);
      releaseBrowser();
      leaveHeavy();
    })();
    return shutting;
  };
  let started = false;
  const run = browser.then((open) => {
    // Aborted while Chromium started: the caller already left, so its work
    // must not start after it, outside the slot it gave back.
    signal?.throwIfAborted();
    started = true;
    return work(open, signal);
  });
  if (!signal) {
    try {
      return await run;
    } finally {
      await shut();
    }
  }
  // Settled by the race below; a late rejection of either must not go unhandled.
  run.catch(() => undefined);
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      void shut();
      reject(
        !started || deadline?.aborted
          ? new BrowserBusy(signal.reason)
          : signal.reason,
      );
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => undefined);
  try {
    return await Promise.race([run, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    // An abort already started `shut`; the caller does not wait for it.
    if (!signal.aborted) await shut();
  }
}

/** How long `close()` may take before the process is killed. */
const CLOSE_GRACE_MS = 5_000;

/** Closes `browser` within `CLOSE_GRACE_MS`, else kills its process. */
async function closeBrowser(browser: Browser): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closed = await Promise.race([
    browser.close().then(
      () => true,
      () => false,
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), CLOSE_GRACE_MS);
    }),
  ]);
  clearTimeout(timer);
  if (closed) return;
  const child = browser.process();
  if (child && child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
}

/**
 * Opens the address and waits for a quiet network as far as it comes. Not
 * Chrome's own network-idle signal: with requests intercepted it never came
 * for entry.fyi at desktop width, though every request had finished.
 */
async function loadPage(page: Page, url: string): Promise<HTTPResponse | null> {
  const response = await page
    .goto(url, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS })
    .catch(() => null);
  if (response)
    await page
      .waitForNetworkIdle({
        idleTime: 500,
        concurrency: 2,
        timeout: NETWORK_IDLE_TIMEOUT_MS,
      })
      .catch(() => undefined);
  return response;
}

/**
 * Opens a public page and captures its first screen and its large pictures.
 * Every request goes through the SSRF-safe fetch, so a page cannot reach a
 * private address. Cookie banners are declined, or hidden when there is no
 * button to decline. A page whose stylesheets did not all load is loaded
 * once more; still broken, it is left out rather than shown unstyled. Null
 * when the page does not load, or when the site shows a bot check instead of
 * the page: that is left alone and never kept as a picture of the brand.
 */
export async function capturePage(
  browser: Browser,
  url: string,
  viewport: CaptureViewport = DESKTOP,
): Promise<PageCapture | null> {
  const release = await openSlot();
  try {
    return await capture(browser, url, viewport);
  } finally {
    release();
  }
}

async function capture(
  browser: Browser,
  url: string,
  viewport: CaptureViewport,
): Promise<PageCapture | null> {
  const agent = viewport.agent
    ? `${await browser.userAgent()} ${viewport.agent}`
    : undefined;
  const target = await finalUrl(url, agent);
  const page = await browser.newPage();
  const abort = new AbortController();
  const missed = (miss: CaptureMiss) => {
    viewport.onMiss?.(miss);
    return null;
  };
  try {
    const { width, height, scale = 1, screens = 1 } = viewport;
    if (agent) await page.setUserAgent({ userAgent: agent });
    await page.setViewport({ width, height, deviceScaleFactor: scale });
    // The bundler wraps named functions in `__name(...)`, which a function
    // sent into the page would not find there.
    await page.evaluateOnNewDocument("globalThis.__name = (fn) => fn");
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      void guardRequest(request, abort.signal);
    });
    closeWindows(page);
    const load = () => loadPage(page, target);
    let response = await load();
    let away = response && (await turnedAwayBy(page, response));
    if (response && !away && (await missingStyles(page))) {
      response = await load();
      away = response && (await turnedAwayBy(page, response));
    }
    if (away) return missed(away);
    if (!response) return missed({ reason: "no_response" });
    if (response.status() >= 400)
      return missed({ reason: "http_error", status: response.status() });
    if (await missingStyles(page)) return missed({ reason: "styles_missing" });
    await declineCookies(page);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await loadLazyImages(page);
    await waitForContent(page);
    // Lazy pictures load only once they scroll into view.
    const scrollThrough = () =>
      page
        .evaluate(async () => {
          for (let screen = 1; screen <= 6; screen++) {
            window.scrollTo(0, window.innerHeight * screen);
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        })
        .catch(() => undefined);
    let clip: { x: number; y: number; width: number; height: number } | null =
      null;
    if (screens > 1) {
      await scrollThrough();
      await loadLazyImages(page);
      const pageHeight = await page.evaluate(pinHeaders);
      clip = {
        x: 0,
        y: 0,
        width,
        height: Math.max(height, Math.min(pageHeight, height * screens)),
      };
      await waitForContent(page, { areaHeight: clip.height });
    }
    const shoot = async () =>
      Buffer.from(
        await page.screenshot({
          type: "jpeg",
          quality: JPEG_QUALITY,
          ...(clip ? { clip } : {}),
        }),
      );
    let screenshot = await shoot();
    if (await isBlank(screenshot)) {
      await waitForContent(page, { areaHeight: clip?.height ?? 0 });
      screenshot = await shoot();
      // Still one flat colour, the page did not draw: a video must not show it.
      if (await isBlank(screenshot)) return missed({ reason: "blank" });
    }
    if (!clip) await scrollThrough();
    const fullPage = viewport.fullScreens
      ? await fullPageShot(page, width, height * viewport.fullScreens)
      : undefined;
    return {
      url: page.url(),
      title: (await page.title()).slice(0, 200),
      screenshot,
      images: await largeImages(page),
      videos: await page
        .evaluate(findVideos, MIN_VIDEO_WIDTH, MAX_PAGE_VIDEOS)
        .catch(() => [] as SiteVideo[]),
      links: await siteLinks(page),
      ...(fullPage ? { fullPage } : {}),
      sections: viewport.sections
        ? await pageSections(page, viewport.sections)
        : [],
      ...(viewport.read ? await pageWords(page) : {}),
    };
  } catch {
    return missed({ reason: "failed" });
  } finally {
    abort.abort();
    await page.close().catch(() => undefined);
  }
}

/**
 * The text a visitor reads on a page once it has rendered, with sign-in
 * prompts declined like cookie banners. Same request guard as a capture.
 * Null when the page does not load.
 */
export async function readPageText(
  browser: Browser,
  url: string,
): Promise<string | null> {
  const release = await openSlot();
  const abort = new AbortController();
  let page: Page | undefined;
  try {
    page = await browser.newPage();
    await page.setViewport({ ...DESKTOP, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      void guardRequest(request, abort.signal);
    });
    closeWindows(page);
    const response = await loadPage(page, await finalUrl(url));
    if (!response || response.status() >= 400) return null;
    await declineCookies(page);
    await page
      .evaluate(async () => {
        for (let screen = 1; screen <= 3; screen++) {
          window.scrollTo(0, window.innerHeight * screen);
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      })
      .catch(() => undefined);
    const text = await page.evaluate(() => document.body.innerText);
    return text.replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    return null;
  } finally {
    abort.abort();
    await page?.close().catch(() => undefined);
    release();
  }
}

/**
 * Closes every window the page opens. A full Chrome on Linux does not draw
 * the page behind one, and `page.screenshot` waits for that drawing, holding
 * the browser slot. By target, as Puppeteer's own `close` waits for that same
 * screenshot.
 */
function closeWindows(page: Page): void {
  const closeTarget = async (popup: Page) => {
    const [own, browser] = await Promise.all([
      popup.createCDPSession(),
      popup.browser().target().createCDPSession(),
    ]);
    const { targetInfo } = await own.send("Target.getTargetInfo");
    await browser.send("Target.closeTarget", { targetId: targetInfo.targetId });
    await browser.detach();
  };
  page.on("popup", (popup) => {
    if (popup) void closeTarget(popup).catch(() => undefined);
  });
}

async function guardRequest(
  request: HTTPRequest,
  signal: AbortSignal,
): Promise<void> {
  const url = request.url();
  if (url.startsWith("data:") || url.startsWith("blob:")) {
    await request.continue().catch(() => undefined);
    return;
  }
  const method = request.method().toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    await request.abort("blockedbyclient").catch(() => undefined);
    return;
  }
  try {
    const forwarded = forwardedRequestHeaders(request.headers());
    const fetchOnce = () =>
      ssrfSafeFetch(url, {
        method,
        headers: forwarded,
        maxResponseBytes: MAX_RESOURCE_BYTES,
        signal,
      });
    const response = await fetchOnce().catch((error: unknown) => {
      if (signal.aborted || !ESSENTIAL.has(request.resourceType())) throw error;
      return fetchOnce();
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      if (
        !/^(content-encoding|content-length|transfer-encoding|connection)$/i.test(
          key,
        )
      ) {
        headers[key] = value;
      }
    });
    await request.respond({
      status: response.status,
      contentType: response.headers.get("content-type") ?? undefined,
      headers,
      body: Buffer.from(await response.arrayBuffer()),
    });
  } catch {
    await request.abort("blockedbyclient").catch(() => undefined);
  }
}

/**
 * Where a page really lives after its redirects (apple.com → www.apple.com).
 * The request guard follows redirects itself, so a browser opened on the old
 * address would render the new page's HTML under the wrong origin and lose
 * its styles. Falls back to the address given.
 */
export async function finalUrl(url: string, agent?: string): Promise<string> {
  let current = url;
  try {
    for (let hop = 0; hop < 5; hop++) {
      const response = await ssrfSafeStreamFetch(current, {
        maxResponseBytes: MAX_RESOURCE_BYTES,
        ...(agent ? { headers: { "user-agent": agent } } : {}),
      });
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location)
        return current;
      current = new URL(location, current).href;
    }
  } catch {
    // Unreachable or not identity-encoded: the browser tries the address.
  }
  return current;
}

/** The bot check or refusal the site answered with, or null for its page. */
async function turnedAwayBy(
  page: Page,
  response: HTTPResponse,
): Promise<CaptureMiss | null> {
  const status = response.status();
  const by =
    botCheckInHeaders(response.headers()) ??
    (await page.evaluate(findBotCheck, BOT_CHECK_MAX_TEXT).catch(() => null));
  if (by) return { reason: "bot_check", status, by };
  return status === 403 || status === 429
    ? { reason: "refused", status }
    : null;
}

/** True when a stylesheet the page links did not load. */
async function missingStyles(page: Page): Promise<boolean> {
  return page
    .evaluate(() =>
      [
        ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
      ].some(
        (link) =>
          !link.disabled && !link.media.includes("print") && !link.sheet,
      ),
    )
    .catch(() => true);
}

/**
 * Declines a cookie banner, then hides whatever consent banner or overlay is
 * still there: one with no way to decline, one that animates out slowly, or a
 * consent platform's wall (NMKR's capture shipped with its banner, Dec 2026).
 */
async function declineCookies(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      const decline =
        /^(reject( all)?|decline( all)?|deny|only (necessary|essential)|necessary only|essential only|alle ablehnen|ablehnen|nur notwendige|refuser|tout refuser|rifiuta|rechazar)$/i;
      const buttons = [
        ...document.querySelectorAll<HTMLElement>(
          "button, a[role=button], [role=button]",
        ),
      ];
      buttons
        .find((candidate) => decline.test((candidate.textContent ?? "").trim()))
        ?.click();
    })
    .catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await page
    .evaluate(() => {
      const platform =
        /cookie|consent|gdpr|onetrust|cookiebot|usercentrics|didomi|truste|iubenda|termly|osano|klaro|qc-cmp|sp_message|cmpbox|cc-window|cky-/i;
      for (const element of document.querySelectorAll<HTMLElement>("body *")) {
        const style = getComputedStyle(element);
        if (style.position !== "fixed" && style.position !== "sticky") continue;
        const named = platform.test(`${element.id} ${element.className}`);
        const says =
          /cookie|consent|privacy|gdpr/i.test(
            element.textContent?.slice(0, 400) ?? "",
          ) &&
          element.getBoundingClientRect().height < window.innerHeight * 0.9;
        if (named || says)
          element.style.setProperty("display", "none", "important");
      }
      // A consent wall locks the page's scroll while it is open.
      for (const root of [document.documentElement, document.body]) {
        if (getComputedStyle(root).overflow === "hidden")
          root.style.setProperty("overflow", "visible", "important");
      }
    })
    .catch(() => undefined);
}

async function largeImages(page: Page): Promise<SiteImage[]> {
  const found = await page
    .evaluate(
      (minWidth: number, minHeight: number) =>
        [...document.images]
          .filter(
            (image) =>
              image.naturalWidth >= minWidth &&
              image.naturalHeight >= minHeight &&
              /^https?:/.test(image.currentSrc || image.src) &&
              !/\.svg(\?|$)/i.test(image.currentSrc || image.src),
          )
          .map((image) => ({
            url: image.currentSrc || image.src,
            width: image.naturalWidth,
            height: image.naturalHeight,
            alt: (image.alt ?? "").slice(0, 200),
          })),
      MIN_IMAGE_WIDTH,
      MIN_IMAGE_HEIGHT,
    )
    .catch(() => [] as SiteImage[]);
  const seen = new Set<string>();
  return found
    .filter((image) => {
      const key = image.url.split("?")[0] ?? image.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.width * b.height - a.width * a.height)
    .slice(0, MAX_IMAGES);
}

/**
 * Runs in the page. The video files it plays: each `<video>` by the file it
 * loaded, its `<source>` children or its lazy attributes, then the page's
 * `og:video`. Streams (HLS, DASH), `blob:` and `data:` addresses and embedded
 * players are left out: only a file can be saved.
 */
export function findVideos(minWidth: number, limit: number): SiteVideo[] {
  const pageUrl = location.href;
  const types: Record<string, string> = {
    mp4: "video/mp4",
    m4v: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
  };
  const resolve = (raw: string | null | undefined): URL | null => {
    const value = (raw ?? "").trim();
    if (!value || /^(blob|data):/i.test(value)) return null;
    try {
      const url = new URL(value, pageUrl);
      return /^https?:$/.test(url.protocol) &&
        !/\.(m3u8|mpd)$/i.test(url.pathname)
        ? url
        : null;
    } catch {
      return null;
    }
  };
  const typeOf = (url: URL, declared?: string | null): string | null => {
    const type = (declared ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (Object.values(types).includes(type)) return type;
    const extension = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
    return (extension && types[extension]) || null;
  };
  const words = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null;
  const nearestHeading = (video: Element): string | null => {
    let parent = video.parentElement;
    for (let depth = 0; parent && depth < 5; depth++) {
      const heading = words(parent.querySelector("h1, h2, h3")?.textContent);
      if (heading) return heading;
      parent = parent.parentElement;
    }
    return null;
  };

  const found: (SiteVideo & { area: number })[] = [];
  for (const video of document.querySelectorAll<HTMLVideoElement>("video")) {
    const rect = video.getBoundingClientRect();
    if (
      (rect.width > 0 && rect.width < minWidth) ||
      (video.videoWidth > 0 && video.videoWidth < minWidth)
    )
      continue;
    const loaded = resolve(video.currentSrc || video.src);
    const candidates = [
      ...(loaded ? [{ url: loaded, type: typeOf(loaded) }] : []),
      ...[...video.querySelectorAll<HTMLSourceElement>("source")].flatMap(
        (source) => {
          const url = resolve(
            source.getAttribute("src") ?? source.getAttribute("data-src"),
          );
          const type = url ? typeOf(url, source.getAttribute("type")) : null;
          // A source of another kind (a stream manifest) is not a file.
          return url && type ? [{ url, type }] : [];
        },
      ),
      ...["data-src", "data-video-src"].flatMap((name) => {
        const url = resolve(video.getAttribute(name));
        return url ? [{ url, type: typeOf(url) }] : [];
      }),
    ];
    // MP4 plays everywhere; a WebM beside it is the same clip.
    const file =
      candidates.find((candidate) => candidate.type === "video/mp4") ??
      candidates[0];
    if (!file) continue;
    const caption = words(
      video.closest("figure")?.querySelector("figcaption")?.textContent,
    );
    const label = words(video.getAttribute("aria-label"));
    found.push({
      url: file.url.href,
      posterUrl: resolve(video.getAttribute("poster"))?.href ?? null,
      title:
        words(video.getAttribute("title")) ??
        nearestHeading(video) ??
        caption ??
        label,
      alt: label ?? caption,
      width: video.videoWidth || null,
      height: video.videoHeight || null,
      durationSec:
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.round(video.duration * 10) / 10
          : null,
      pageUrl,
      contentType: file.type,
      area: rect.width * rect.height,
    });
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[property="og:video"], meta[property="og:video:secure_url"], meta[property="og:video:url"]',
  )) {
    const url = resolve(meta.getAttribute("content"));
    const type = url ? typeOf(url) : null;
    // og:video often names an embedded player: only a file is kept.
    if (!url || (type !== "video/mp4" && type !== "video/webm")) continue;
    found.push({
      url: url.href,
      posterUrl: null,
      title: words(document.title),
      alt: null,
      width: null,
      height: null,
      durationSec: null,
      pageUrl,
      contentType: type,
      area: 0,
    });
  }
  const seen = new Set<string>();
  return found
    .sort((a, b) => b.area - a.area)
    .filter((video) => {
      const key = video.url.split(/[?#]/)[0] ?? video.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map(({ area: _area, ...video }) => video);
}

/**
 * Loads the pictures a page holds back for its own lazy loader (`data-src`,
 * `loading="lazy"`) and waits for them, up to `LAZY_IMAGE_WAIT_MS`. Scrolling
 * past such a picture does not always start it: a shot taken then shows an
 * empty box where the picture belongs.
 */
async function loadLazyImages(page: Page): Promise<void> {
  await page
    .evaluate(async (waitMs: number) => {
      for (const image of document.images) {
        const src =
          image.dataset.src ?? image.dataset.lazySrc ?? image.dataset.original;
        const srcset = image.dataset.srcset ?? image.dataset.lazySrcset;
        if (!image.getAttribute("src") && src) image.src = src;
        if (!image.getAttribute("srcset") && srcset) image.srcset = srcset;
        image.loading = "eager";
      }
      const pending = [...document.images].filter(
        (image) => image.getAttribute("src") && !image.complete,
      );
      await Promise.race([
        Promise.all(
          pending.map(
            (image) =>
              new Promise((resolve) => {
                image.addEventListener("load", resolve, { once: true });
                image.addEventListener("error", resolve, { once: true });
              }),
          ),
        ),
        new Promise((resolve) => setTimeout(resolve, waitMs)),
      ]);
    }, LAZY_IMAGE_WAIT_MS)
    .catch(() => undefined);
}

/**
 * The longest a page gets to finish drawing before a screenshot is taken
 * anyway; a capture with 20 s to load and 8 s for its network still fits
 * the 40 s `talking-video-brand` gives a whole capture.
 */
const CONTENT_WAIT_MS = 8_000;
/** How long the page must stop changing to count as drawn. */
const QUIET_MS = 700;

/**
 * Runs in the page: resolves once its fonts are in, the pictures on screen
 * have loaded, no loading placeholder (skeleton, shimmer, spinner,
 * `aria-busy`) is visible, and nothing in it has changed for `quietMs`, or
 * at `maxMs` regardless. A quiet network is not enough: apps fetch their
 * data after it and show grey placeholder bars until then, and a video
 * reviewer failed a short video for a shot of them (NMKR, 2026-12-19).
 */
export async function settleInPage(
  maxMs: number,
  quietMs: number,
  areaHeight: number,
): Promise<void> {
  const deadline = performance.now() + maxMs;
  const pause = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  await Promise.race([document.fonts.ready, pause(maxMs)]);
  let lastChange = performance.now();
  const observer = new MutationObserver(() => {
    lastChange = performance.now();
  });
  // New content, not animation: a carousel restyles itself forever.
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["src", "srcset"],
  });
  const placeholder =
    /(^|[\s_-])(skeleton|shimmer|spinner|loader|loading|placeholder|pulse)([\s_-]|$)/i;
  const onScreen = (element: Element) => {
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return false;
    if (box.bottom < 0 || box.top > Math.max(window.innerHeight, areaHeight))
      return false;
    const style = getComputedStyle(element);
    return (
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      Number(style.opacity) > 0.05
    );
  };
  const stillLoading = () => {
    for (const element of document.querySelectorAll("body *")) {
      const name = `${typeof element.className === "string" ? element.className : ""} ${element.id}`;
      if (
        (placeholder.test(name) ||
          element.getAttribute("aria-busy") === "true") &&
        onScreen(element)
      )
        return true;
    }
    for (const image of document.images)
      if (image.getAttribute("src") && !image.complete && onScreen(image))
        return true;
    return false;
  };
  try {
    while (performance.now() < deadline) {
      if (!stillLoading() && performance.now() - lastChange >= quietMs) return;
      await pause(150);
    }
  } finally {
    observer.disconnect();
  }
}

/** Waits for the page to finish drawing what is on screen; see `settleInPage`. */
async function waitForContent(
  page: Page,
  { maxMs = CONTENT_WAIT_MS, areaHeight = 0 } = {},
): Promise<void> {
  const deadline = Date.now() + maxMs;
  // A page that sends itself on (studio.nmkr.io to its sign-in) ends the
  // wait with it: the new page is waited for and settled instead, since a
  // shot taken between the two is blank.
  for (let attempt = 0; attempt < 3; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) return;
    const navigated = await page
      .evaluate(settleInPage, left, QUIET_MS, areaHeight)
      .then(
        () => false,
        (error: unknown) =>
          error instanceof Error &&
          /context was destroyed|navigat/i.test(error.message),
      );
    if (!navigated) return;
    await page
      .waitForFunction('document.readyState === "complete"', {
        timeout: Math.max(1, deadline - Date.now()),
      })
      .catch(() => undefined);
  }
}

/** The page from the top down to `maxHeight`, lazy content already loaded. */
async function fullPageShot(
  page: Page,
  width: number,
  maxHeight: number,
): Promise<Buffer | undefined> {
  try {
    await loadLazyImages(page);
    const pageHeight = await page.evaluate(pinHeaders);
    const shotHeight = Math.min(pageHeight, maxHeight);
    await waitForContent(page, { areaHeight: shotHeight });
    return Buffer.from(
      await page.screenshot({
        type: "jpeg",
        quality: JPEG_QUALITY,
        clip: { x: 0, y: 0, width, height: shotHeight },
      }),
    );
  } catch {
    return undefined;
  }
}

/**
 * Runs in the page before a shot taller than the screen; returns the page's
 * height. Scrolls to the top at once, since a smooth scroll still under way
 * draws the fixed elements further down. A header that follows the scroll is
 * pinned where it sits at the top, so it shows once and not over a section
 * further down; one that covers a heading even there (Odrivyn's offer page,
 * Dec 2026), and every other small fixed element (a cookie bar, a chat
 * bubble), is hidden. A sticky element keeps its place in the page's flow.
 */
export function pinHeaders(): number {
  const root = document.documentElement;
  root.style.setProperty("scroll-behavior", "auto", "important");
  window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  const headings = [...document.querySelectorAll("h1, h2, h3")];
  const covers = (element: Element) => {
    const box = element.getBoundingClientRect();
    return headings.some((heading) => {
      if (element.contains(heading)) return false;
      const words = heading.getBoundingClientRect();
      return (
        words.width > 0 &&
        words.top < box.bottom &&
        words.bottom > box.top &&
        words.left < box.right &&
        words.right > box.left
      );
    });
  };
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    const { position, visibility } = getComputedStyle(element);
    if (visibility === "hidden") continue;
    if (position !== "fixed" && position !== "sticky") continue;
    const before = element.getBoundingClientRect();
    const header =
      before.top < window.innerHeight * 0.2 &&
      before.height < window.innerHeight * 0.3;
    // A fixed app shell or hero is the page itself: hiding it blanks the shot.
    if (
      !header &&
      (before.height >= window.innerHeight * 0.4 ||
        headings.some((heading) => element.contains(heading)))
    )
      continue;
    const sticky = position === "sticky";
    if (sticky) {
      // Not static: children positioned against the element would move. A
      // sticky element always isolates its children's z-index; relative must
      // be told to.
      element.style.setProperty("position", "relative", "important");
      element.style.setProperty("inset", "auto", "important");
      element.style.setProperty("isolation", "isolate", "important");
      if (!header) continue;
    }
    if (header) {
      if (!sticky)
        element.style.setProperty("position", "absolute", "important");
      // A sticky picture near the top is part of its section, not a header.
      const navigation = "header, nav, [role=banner], [role=navigation]";
      if (
        !sticky ||
        element.matches(navigation) ||
        element.querySelector(navigation)
      )
        element.setAttribute("data-capture-pinned", "");
      const after = element.getBoundingClientRect();
      // A fixed header placed against an ancestor other than the page moves
      // or changes size.
      const changed =
        !sticky &&
        (["top", "left", "width", "height"] as const).some(
          (side) => Math.abs(after[side] - before[side]) > 2,
        );
      if (!changed && !covers(element)) continue;
    }
    element.style.setProperty("visibility", "hidden", "important");
    // A descendant can set itself visible again, but not opaque.
    element.style.setProperty("opacity", "0", "important");
  }
  return root.scrollHeight;
}

const MAX_LINKS = 80;

/** Links in the page's header and footer that stay on its site. */
async function siteLinks(page: Page): Promise<SiteLink[]> {
  const found = await page
    .evaluate(() => {
      const host = (name: string) => name.replace(/^www\./, "");
      return [...document.querySelectorAll<HTMLAnchorElement>("a[href]")]
        .map((anchor) => {
          const place = anchor.closest("footer, [role=contentinfo]")
            ? ("footer" as const)
            : anchor.closest("header, nav, [role=banner], [role=navigation]")
              ? ("header" as const)
              : null;
          return { anchor, place };
        })
        .filter(
          (
            link,
          ): link is {
            anchor: HTMLAnchorElement;
            place: "header" | "footer";
          } =>
            link.place !== null &&
            /^https?:$/.test(link.anchor.protocol) &&
            host(link.anchor.hostname) === host(location.hostname),
        )
        .map(({ anchor, place }) => ({
          url: `${anchor.origin}${anchor.pathname}`,
          text: (anchor.textContent ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 80),
          place,
        }));
    })
    .catch(() => [] as SiteLink[]);
  const seen = new Set<string>();
  return found
    .filter((link) => (seen.has(link.url) ? false : (seen.add(link.url), true)))
    .slice(0, MAX_LINKS);
}

const MAX_PAGE_TEXT = 20_000;
const MAX_ON_SITE_LINKS = 300;

/** The page's words and the addresses on its own site (or first-party subdomains) it links to. */
async function pageWords(
  page: Page,
): Promise<{ text: string; description: string; onSiteLinks: string[] }> {
  const read = await page
    .evaluate(() => ({
      originHost: location.hostname,
      text: document.body.innerText,
      description:
        document
          .querySelector<HTMLMetaElement>(
            'meta[name="description"], meta[property="og:description"]',
          )
          ?.content.trim() ?? "",
      links: [...document.querySelectorAll<HTMLAnchorElement>("a[href]")]
        .filter((anchor) => /^https?:$/.test(anchor.protocol))
        .map((anchor) => `${anchor.origin}${anchor.pathname}`),
    }))
    .catch(() => ({
      originHost: "",
      text: "",
      description: "",
      links: [] as string[],
    }));
  const onSiteLinks = [
    ...new Set(
      read.links.filter((raw) => {
        const parsed = URL.parse(raw);
        return (
          parsed !== null &&
          classifySiteHost(
            parsed.hostname,
            read.originHost,
            FIRST_PARTY_CRAWL_SUBDOMAINS,
          ) !== null
        );
      }),
    ),
  ].slice(0, MAX_ON_SITE_LINKS);
  return {
    text: read.text
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, MAX_PAGE_TEXT),
    description: read.description.slice(0, 300),
    onSiteLinks,
  };
}

interface SectionBox {
  kind: SiteSectionKind;
  title: string;
  y: number;
  height: number;
}

/** A section shorter than this is a divider or a strip, not material. */
const MIN_SECTION_HEIGHT = 220;
/** How long a section gets to finish fading in before its screenshot. */
const SECTION_SETTLE_MS = 600;
/** The longest a section waits for its content, on top of the page's own wait. */
const SECTION_CONTENT_WAIT_MS = 3_000;
/** A JPEG this small for its size is an empty block. */
const MIN_BYTES_PER_PIXEL = 0.012;

/**
 * The page's sections, each as its own screenshot with what it is for: the
 * hero, pricing cards, testimonials, a wall of customer logos, a product
 * shot, a feature grid, questions, the closing call to action.
 */
async function pageSections(page: Page, limit: number): Promise<SiteSection[]> {
  const viewport = page.viewport();
  if (!viewport) return [];
  const boxes = await page
    .evaluate(findSections, MIN_SECTION_HEIGHT, limit)
    .catch(() => [] as SectionBox[]);
  // A header that follows the scroll would sit on top of every section, and
  // one `pinHeaders` pinned to the page's top would sit on the first. Sticky
  // content belongs to its section and goes back to its place in it.
  await page.evaluate(pinHeaders).catch(() => undefined);
  await page
    .evaluate(() => {
      for (const element of document.querySelectorAll<HTMLElement>("body *")) {
        const { position } = getComputedStyle(element);
        if (
          position === "fixed" ||
          element.hasAttribute("data-capture-pinned")
        ) {
          element.style.setProperty("visibility", "hidden", "important");
          element.style.setProperty("opacity", "0", "important");
        } else if (position === "sticky") {
          element.style.setProperty("position", "relative", "important");
          element.style.setProperty("inset", "auto", "important");
          element.style.setProperty("isolation", "isolate", "important");
        }
      }
    })
    .catch(() => undefined);
  const sections: SiteSection[] = [];
  for (const box of boxes) {
    try {
      // Blocks fade in once they are on screen, and some fade out again at
      // its top edge, so the section is brought to the middle.
      await page.evaluate(
        (y: number, height: number) =>
          window.scrollTo(
            0,
            y - Math.max(0, (window.innerHeight - height) / 2),
          ),
        box.y,
        box.height,
      );
      await new Promise((resolve) => setTimeout(resolve, SECTION_SETTLE_MS));
      await waitForContent(page, { maxMs: SECTION_CONTENT_WAIT_MS });
      const screenshot = Buffer.from(
        await page.screenshot({
          type: "jpeg",
          quality: JPEG_QUALITY,
          clip: { x: 0, y: box.y, width: viewport.width, height: box.height },
        }),
      );
      if (
        screenshot.byteLength <
        viewport.width * box.height * MIN_BYTES_PER_PIXEL
      )
        continue;
      sections.push({ kind: box.kind, title: box.title, screenshot });
    } catch {
      // One section that cannot be drawn does not lose the rest.
    }
  }
  return sections;
}

/**
 * Runs in the page. Walks down from the body: a wide block of about a
 * screen is a section, a taller one is opened for the sections inside it.
 */
export function findSections(minHeight: number, limit: number): SectionBox[] {
  const screen = window.innerHeight;
  const maxHeight = screen * 1.6;
  const pageWidth = document.documentElement.clientWidth;
  const found: { element: Element; y: number; height: number }[] = [];
  const visit = (element: Element, depth: number) => {
    for (const child of element.children) {
      if (
        /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEADER|NAV|FOOTER|ASIDE)$/.test(
          child.tagName,
        )
      )
        continue;
      const style = getComputedStyle(child);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.position === "fixed" ||
        style.position === "sticky" ||
        child.closest("[role=banner], [role=contentinfo], [role=dialog]") ||
        /footer|cookie|consent/i.test(`${child.id} ${child.className}`)
      )
        continue;
      const rect = child.getBoundingClientRect();
      // A screen-high wrapper (`h-full`) whose content runs past it holds
      // the whole page: its scroll height says so, its box does not.
      const tall = Math.max(rect.height, child.scrollHeight);
      if (rect.width < pageWidth * 0.6 || tall < minHeight) continue;
      const before = found.length;
      if (tall > maxHeight && depth < 6) visit(child, depth + 1);
      if (found.length > before) continue;
      found.push({
        element: child,
        y: Math.max(0, Math.round(rect.top + window.scrollY)),
        height: Math.round(Math.min(rect.height, maxHeight)),
      });
    }
  };
  visit(document.body, 0);

  const words = (element: Element) =>
    ((element as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim();
  const last = found.length - 1;
  return found
    .sort((a, b) => a.y - b.y)
    .map(({ element, y, height }, index) => {
      const text = words(element);
      const lower = text.toLowerCase();
      const names = `${element.id} ${element.className}`.toLowerCase();
      const heading = element.querySelector("h1, h2, h3");
      const pictures = [
        ...element.querySelectorAll("img, svg, video, canvas, picture"),
      ].map((picture) => picture.getBoundingClientRect());
      const smallPictures = pictures.filter(
        (rect) => rect.height > 12 && rect.height <= 90 && rect.width <= 260,
      ).length;
      const biggest = Math.max(
        0,
        ...pictures.map((rect) => rect.width * rect.height),
      );
      const prices = lower.match(
        /[$€£]\s?\d|\d\s?(€|usd|eur|chf)\b|\/\s?(mo|month|monat|year|jahr)\b|per (month|seat|user)/g,
      );
      let kind: SectionBox["kind"] = "section";
      if (index === 0 && element.querySelector("h1")) kind = "hero";
      else if ((prices?.length ?? 0) >= 3 || /pricing|preise/.test(names))
        kind = "pricing";
      else if (
        element.querySelector("blockquote") ||
        /testimonial|review|quote/.test(names) ||
        /what (our )?(customers|clients|users|people) (say|think)|loved by|kundenstimmen/.test(
          lower,
        )
      )
        kind = "testimonials";
      else if (
        (smallPictures >= 5 && text.length < 240) ||
        /trusted by|used by|backed by|as seen (in|on)|our (customers|clients|partners)|logos?\b/.test(
          `${lower.slice(0, 160)} ${names}`,
        )
      )
        kind = "customers";
      else if (
        element.querySelectorAll("details").length >= 3 ||
        /\bfaq\b|frequently asked|häufige fragen/.test(
          `${lower.slice(0, 200)} ${names}`,
        )
      )
        kind = "faq";
      else if (biggest >= rect(element).width * height * 0.3) kind = "product";
      else if (element.querySelectorAll("h3, h4").length >= 3)
        kind = "features";
      else if (
        index >= last - 1 &&
        text.length < 320 &&
        element.querySelector("a[href], button")
      )
        kind = "cta";
      return {
        kind,
        title: (heading ? words(heading) : text).slice(0, 90),
        y,
        height,
      };
    })
    .slice(0, limit);

  function rect(element: Element): DOMRect {
    return element.getBoundingClientRect();
  }
}
