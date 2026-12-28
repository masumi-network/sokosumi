import { readFile } from "node:fs/promises";
import path from "node:path";
import type { VideoShape } from "@sokosumi/utils";

import { emitCoreWarning } from "@/lib/evlog";
import { CAPTION_FONT_FAMILY, captionFontsDir } from "@/lib/ffmpeg";
import { BrowserBusy, withBrowser } from "@/lib/site-capture";

import { relativeLuminance } from "./palette";
import { MIN_VIDEO_TYPE_SIZE, VIDEO_LAYOUTS } from "./video-layout";

/**
 * Designed stills a video lays over its shots: a title, a numbered point, a
 * labelled line (Myth / Fact), an offer and a date. Each is drawn as HTML in
 * the brand's colour and font, screenshot by the Chromium Core already runs
 * for page captures to a transparent PNG the size of the frame, and laid
 * over the cut by ffmpeg. They carry only the words they are given: never a
 * name, link or mark of ours.
 */
export type VideoCard =
  | { kind: "title"; text: string }
  | { kind: "point"; number: number; text: string }
  | { kind: "label"; label: string; text: string }
  | { kind: "offer"; text: string; detail?: string }
  | { kind: "date"; date: string; text: string };

export interface VideoCardBrand {
  /** The brand's colours as `#RRGGBB`, its main one first. */
  colors: readonly string[];
  /** The brand's font, by family name. */
  font: string | null;
}

const HEX = /^#[0-9a-f]{6}$/i;
/** Ink on a light accent, white on a dark one. */
const INK = "#101010";
const WHITE = "#FFFFFF";
/** A brand without a colour gets a near-black card. */
const NO_ACCENT = "#101010";
/** A family name we can put in a stylesheet and a Google Fonts address. */
const FONT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ]{0,39}$/;
const MAX_TEXT = 140;
const RENDER_TIMEOUT_MS = 30_000;
/** Font files the card page may load; every other request is refused. */
const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

function escapeHtml(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character]!,
    );
}

/** The card's fill, and the ink that reads on it. */
export function cardColours(brand: VideoCardBrand): {
  fill: string;
  ink: string;
} {
  const fill = brand.colors.find((colour) => HEX.test(colour)) ?? NO_ACCENT;
  // The old threshold used Rec. 601 luma of `#RRGGBB`, 0 to 255.
  // White on bright green passed it at only 1.37:1 contrast.
  const luminance = relativeLuminance(fill) + 0.05;
  if (luminance / (relativeLuminance(INK) + 0.05) >= 4.5)
    return { fill, ink: INK };
  return { fill, ink: 1.05 / luminance >= 4.5 ? WHITE : "#000000" };
}

function cardFont(brand: VideoCardBrand): string | null {
  const font = brand.font?.trim();
  return font && FONT_NAME.test(font) ? font : null;
}

function body(card: VideoCard): string {
  const text = `<p class="text">${escapeHtml(card.text)}</p>`;
  switch (card.kind) {
    case "title":
      return text;
    case "point":
      // A number that is no finite count shows no number, never "NaN".
      return Number.isFinite(card.number)
        ? `<p class="number">${Math.min(999, Math.max(0, Math.round(card.number)))}</p>${text}`
        : text;
    case "label":
      return `<p class="label">${escapeHtml(card.label)}</p>${text}`;
    case "offer":
      return `<p class="big">${escapeHtml(card.text)}</p>${
        card.detail ? `<p class="text">${escapeHtml(card.detail)}</p>` : ""
      }`;
    case "date":
      return `<p class="big">${escapeHtml(card.date)}</p>${text}`;
  }
}

/**
 * The card as a page the size of the frame, its panel centred in the part
 * no network overlay covers. `fallbackFont` is a stylesheet rule for the
 * caption font, used when the brand's font does not load.
 */
export function videoCardHtml(
  card: VideoCard,
  brand: VideoCardBrand,
  shape: VideoShape,
  fallbackFont = "",
): string {
  const { frame, safe, text } = VIDEO_LAYOUTS[shape];
  const { fill, ink } = cardColours(brand);
  const font = cardFont(brand);
  const family = [font && `"${font}"`, `"${CAPTION_FONT_FAMILY}"`, "sans-serif"]
    .filter(Boolean)
    .join(", ");
  const fontLink = font
    ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(font).replace(/%20/g, "+")}:wght@600;800&display=block">`
    : "";
  // Every size is scaled by --s, which `fitCard` lowers until the card fits.
  const px = (size: number) => `calc(var(--s) * ${Math.round(size)}px)`;
  const typeSize = (size: number) =>
    `max(${MIN_VIDEO_TYPE_SIZE}px,${px(size)})`;
  return `<!doctype html><html><head><meta charset="utf-8">${fontLink}<style>
${fallbackFont}
html,body{margin:0;width:${frame.width}px;height:${frame.height}px;background:transparent;overflow:hidden}
.safe{position:absolute;left:${safe.left + EDGE}px;top:${safe.top + EDGE}px;width:${safe.right - safe.left - 2 * EDGE}px;height:${safe.bottom - safe.top - 2 * EDGE}px;display:flex;align-items:center;justify-content:center}
.card{--s:1;box-sizing:border-box;max-width:100%;padding:${px(text.card * 0.9)} ${px(text.card)};border-radius:${px(text.card * 0.5)};background:${fill};color:${ink};font-family:${family};text-align:center}
p{margin:0;overflow-wrap:anywhere;text-wrap:balance}
.text{font-size:${typeSize(text.card)};font-weight:800;line-height:1.15}
.big{font-size:${typeSize(text.card * 1.6)};font-weight:800;line-height:1.12;margin-bottom:${px(text.card * 0.3)}}
.number{font-size:${typeSize(text.number)};font-weight:800;line-height:1}
.label{display:inline-block;box-sizing:border-box;max-width:100%;font-size:${typeSize(text.label * 0.6)};font-weight:800;letter-spacing:0.08em;text-transform:uppercase;padding:0.2em 0.6em;margin-bottom:${px(text.card * 0.4)};border:0.12em solid currentColor;border-radius:0.4em}
</style></head><body><div class="safe"><div class="card">${body(card)}</div></div></body></html>`;
}

/**
 * The card keeps this far inside the safe area, so the anti-aliased edge of
 * a card as wide as the area does not reach past it.
 */
const EDGE = 2;

/** The smallest a card's words may get before it is refused instead. */
const MIN_CARD_SCALE = 0.4;

/**
 * Runs in the card's page: shrinks the card until it lies inside the safe
 * area and no line of its words is wider than the card. A line's glyphs may
 * reach a pixel or two past its line height; the card's padding holds them.
 * False when even the smallest size spills.
 */
export const CARD_PAGE_NAME_SHIM = "globalThis.__name = (fn) => fn";

export function fitCard(minScale: number, measureInsets = false): boolean {
  const safe = document.querySelector(".safe")!.getBoundingClientRect();
  const card = document.querySelector<HTMLElement>(".card")!;
  const fits = () => {
    const box = card.getBoundingClientRect();
    return (
      box.top >= safe.top &&
      box.bottom <= safe.bottom &&
      box.left >= safe.left &&
      box.right <= safe.right &&
      [...card.querySelectorAll<HTMLElement>("p")].every((line) => {
        if (line.scrollWidth > line.clientWidth + 1) return false;
        if (!measureInsets || !line.textContent) return true;
        // Grid text can fill the padding without overflowing the border box.
        const style = getComputedStyle(line);
        const inset =
          parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        const range = document.createRange();
        range.selectNodeContents(line);
        return (
          range.getBoundingClientRect().width <= line.clientWidth - inset + 1
        );
      })
    );
  };
  // In whole percent: 0.45 - 0.05 is just under 0.4 in floating point.
  for (let percent = 100; !fits(); percent -= 5) {
    if (percent - 5 < minScale * 100) return false;
    card.style.setProperty("--s", String((percent - 5) / 100));
  }
  return true;
}

/** The caption font as a stylesheet rule, so a card reads without the network. */
export async function fallbackFontRule(): Promise<string> {
  const font = await readFile(
    path.join(await captionFontsDir(), "Montserrat-Black.ttf"),
  );
  return `@font-face{font-family:"${CAPTION_FONT_FAMILY}";src:url(data:font/ttf;base64,${font.toString("base64")}) format("truetype");font-weight:100 900}`;
}

/**
 * Each card as a transparent PNG the size of the shape's frame, in order,
 * its words whole inside the safe area. Null when a card's words do not fit
 * even at `MIN_CARD_SCALE`, or Chromium cannot draw them all in time: the
 * video is then made without its cards, as it is without a site it cannot
 * load. At the deadline the browser is closed, so no card is drawn after.
 * Throws `BrowserBusy` when the browser stopped for capacity instead.
 */
export async function renderVideoCards(
  cards: readonly VideoCard[],
  brand: VideoCardBrand,
  shape: VideoShape,
  timeoutMs = RENDER_TIMEOUT_MS,
): Promise<Uint8Array[] | null> {
  if (cards.length === 0) return [];
  if (
    cards.some((card) =>
      Object.values(card).some(
        (value) => typeof value === "string" && value.length > MAX_TEXT,
      ),
    )
  )
    return null;
  const { frame } = VIDEO_LAYOUTS[shape];
  let timedOut = false;
  // Aborted at the deadline: a queued render never launches, a running one closes.
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async (): Promise<Uint8Array[] | "too_long" | null> => {
    const fallback = await fallbackFontRule();
    return await withBrowser(
      async (browser) => {
        const pngs: Uint8Array[] = [];
        // A page per card: a second setContent on one intercepted page hung.
        for (const card of cards) {
          if (timedOut) return null;
          const page = await browser.newPage();
          try {
            await page.setViewport({ ...frame, deviceScaleFactor: 1 });
            await page.setRequestInterception(true);
            page.on("request", (request) => {
              if (cardMayLoad(request.url())) void request.continue();
              else void request.abort();
            });
            await page.setContent(videoCardHtml(card, brand, shape, fallback), {
              // The font stylesheet loads by "load"; fonts.ready waits for its files.
              waitUntil: "load",
              timeout: timeoutMs,
            });
            await page.evaluate(() =>
              document.fonts.ready.then(() => undefined),
            );
            // The bundler wraps `fitCard`'s inner functions in `__name(...)`,
            // which the page would not find (as in `site-capture`).
            await page.evaluate(CARD_PAGE_NAME_SHIM);
            if (!(await page.evaluate(fitCard, MIN_CARD_SCALE)))
              return "too_long";
            pngs.push(
              await page.screenshot({
                type: "png",
                omitBackground: true,
                clip: { x: 0, y: 0, ...frame },
              }),
            );
          } finally {
            await page.close().catch(() => undefined);
          }
        }
        return pngs;
      },
      // The brand's font comes from Google Fonts.
      { signal: deadline.signal, network: true },
    );
  };
  const failed = (message: string, why: string, cause?: unknown) => {
    emitCoreWarning(
      { operation: "video_cards", videoCards: { shape, count: cards.length } },
      {
        message,
        why,
        fix: "The video is made without its cards.",
        ...(cause ? { cause } : {}),
      },
    );
    return null;
  };
  try {
    const result = await Promise.race([
      work().catch((error: unknown) => {
        if (timedOut) return null;
        // Capacity (the run's deadline, a starved start): the caller retries
        // the video later rather than making it without its cards.
        if (error instanceof BrowserBusy) throw error;
        return failed(
          "Could not draw a video's cards",
          "Chromium failed while drawing a card",
          error,
        );
      }),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          deadline.abort();
          resolve("timeout");
        }, timeoutMs);
      }),
    ]);
    if (result === "timeout")
      return failed(
        "Could not draw a video's cards in time",
        `Drawing the cards took longer than ${timeoutMs} ms`,
      );
    if (result === "too_long")
      return failed(
        "A video card's words do not fit",
        "Even at the smallest size a card's words spill out of the safe area",
      );
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/** Only fonts over HTTPS from Google Fonts, and the card's own data. */
export function cardMayLoad(address: string): boolean {
  try {
    const url = new URL(address);
    return (
      url.protocol === "data:" ||
      (url.protocol === "https:" && FONT_HOSTS.has(url.hostname))
    );
  } catch {
    return false;
  }
}
