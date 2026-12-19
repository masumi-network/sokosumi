import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Sandbox } from "@vercel/sandbox";
import type { Browser } from "puppeteer-core";
import sharp from "sharp";
import { getEnv } from "@/config/env";
import { recordCoreWarning } from "@/lib/evlog";
import { CAPTION_FONT_FAMILY, captionFontsDir } from "@/lib/ffmpeg";
import { ensureBundledFontconfig } from "@/lib/fontconfig";
import { tryTakeHeavySlot } from "@/lib/heavy-work";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { BrowserBusy, withBrowser } from "@/lib/site-capture";
import { sandboxCredentials } from "@/lib/vercel-sandbox-credentials";
import { interFont } from "@/services/cmo-feed-canvas";

export const CREATIVE_SAFE_ASSET_NAME = /^[a-zA-Z0-9_-]{1,45}\.png$/;
export const CREATIVE_MAX_HTML_LENGTH = 60_000;
export const CREATIVE_MAX_PIXELS = 40_000_000;
export const CREATIVE_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";

const BANNED_HTML_TAGS =
  /<\s*(script|iframe|object|embed|base|link|meta|foreignobject|frame|portal|audio|video|form)\b/i;
const INLINE_EVENT_HANDLER = /<[a-z][^>]*[\s/]+on[a-z]+\s*=/i;
const BANNED_CSS_IMPORT = /@import\b/i;
const BANNED_EXTERNAL_CSS_URL = /url\s*\(\s*['"]?\s*(?:https?:|file:|\/\/)/i;
const BANNED_EXTERNAL_ATTR_URL =
  /<[a-z][^>]*[\s/]+(?:(?:xlink:)?href|src)\s*=\s*['"]?\s*(?:https?:|file:|\/\/)/i;

const PAGE_LOAD_TIMEOUT_MS = 16_000;
const DEFAULT_HARNESS_TIMEOUT_MS = 180_000;
const SANDBOX_TIMEOUT_BUFFER_MS = 30_000;
const MAX_SANDBOX_TIMEOUT_MS = 300_000;
const SANDBOX_REGION = "fra1";
const SANDBOX_VCPUS = 2;
const SANDBOX_RENDER_SCRIPT_PATH = "/tmp/render.mjs";
const SANDBOX_SPEC_PATH = "/tmp/render-spec.json";
const VISIBLE_TEXT_MAX_CHARS = 4_000;
const TEXT_SIZE_SAMPLES = 12;
const CONTACT_SHEET_COLUMNS = 3;
const CONTACT_SHEET_CELL_WIDTH = 540;
const CONTACT_SHEET_LABEL_HEIGHT = 44;
const CONTACT_SHEET_GAP = 16;

export const CREATIVE_PAGE_NAME_SHIM = "globalThis.__name = (fn) => fn";

export class CreativeRenderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreativeRenderValidationError";
  }
}

export interface CreativeRenderRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CreativeRenderMetrics {
  width: number;
  height: number;
  images: number;
  missing: number;
  issues: string[];
  copy: string;
  /** Where each `asset:logo*.png` image sits, in artboard pixels. */
  logoRects: CreativeRenderRect[];
  /** The smallest text blocks with their computed font size in artboard pixels. */
  textSizes: Array<{ text: string; px: number }>;
  /** The smallest text as it reads on a 375px wide phone, or null without text. */
  minMobileFontPx: number | null;
  /** The page's visible text, capped, for fact and term grounding. */
  visibleText: string;
}

export interface CreativeRenderInput {
  width: number;
  height: number;
  html: string;
  assets?: Readonly<Record<string, Buffer>>;
  /** Omit Chromium's default white canvas so CSS transparency is preserved in the PNG. */
  transparent?: boolean;
}

export interface CreativeRenderOutput {
  png: Buffer;
  hash: string;
  metrics: CreativeRenderMetrics;
}

export interface CreativeRenderer {
  readonly backend: "sandbox" | "browser";
  render(input: CreativeRenderInput): Promise<CreativeRenderOutput>;
  /** Renders every frame in one Chromium launch, in order (a carousel's slides). */
  renderBatch(
    inputs: readonly CreativeRenderInput[],
  ): Promise<CreativeRenderOutput[]>;
}

export interface WithCreativeRendererOptions {
  jobId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

let cachedInterFontRule: Promise<string> | null = null;
let cachedFallbackFontRule: Promise<string> | null = null;

/** Embeds bundled Inter Regular (400) and Bold (700) as offline data-URI font-face rules. */
export async function embeddedInterFontRules(): Promise<string> {
  cachedInterFontRule ??= (async () => {
    const [regular, bold] = await Promise.all([
      readFile(interFont(true)),
      readFile(interFont(false)),
    ]);
    return [
      `@font-face{font-family:"Inter";src:url(data:font/ttf;base64,${regular.toString("base64")}) format("truetype");font-weight:400;font-style:normal}`,
      `@font-face{font-family:"Inter";src:url(data:font/ttf;base64,${bold.toString("base64")}) format("truetype");font-weight:700;font-style:normal}`,
    ].join("");
  })().catch((error: unknown) => {
    cachedInterFontRule = null;
    recordCoreWarning(
      { operation: "cmo_creative_renderer" },
      {
        message: "Could not load bundled Inter fonts for creative renderer",
        why: "Reading Inter-Regular.ttf or Inter-Bold.ttf from assets/fonts failed",
        fix: "Rendering continues with installed system fonts.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return "";
  });
  return cachedInterFontRule;
}

/** Inter 400/700 and Montserrat, which answers every weight asked of it. */
export async function loadFallbackFontRule(): Promise<string> {
  const interRule = await embeddedInterFontRules();
  cachedFallbackFontRule ??= (async () => {
    const font = await readFile(
      path.join(await captionFontsDir(), "Montserrat-Black.ttf"),
    );
    const dataUri = `data:font/ttf;base64,${font.toString("base64")}`;
    // Register both "Montserrat" (what HTML authors write) and CAPTION_FONT_FAMILY
    // ("Montserrat Black" in production) across all weights so Chromium never drops to serif.
    const families = [...new Set(["Montserrat", CAPTION_FONT_FAMILY])];
    return families
      .map(
        (family) =>
          `@font-face{font-family:"${family}";src:url(${dataUri}) format("truetype");font-weight:100 900;font-style:normal}`,
      )
      .join("");
  })().catch((error: unknown) => {
    cachedFallbackFontRule = null;
    recordCoreWarning(
      { operation: "cmo_creative_renderer" },
      {
        message: "Could not load fallback font for creative harness renderer",
        why: "Reading Montserrat-Black.ttf from captionFontsDir failed",
        fix: "Rendering continues with bundled Inter and installed system fonts.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return "";
  });
  const montserratRule = await cachedFallbackFontRule;
  return `${interRule}${montserratRule}`;
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function sanitizeSandboxJobId(jobId: string | undefined): string {
  const cleaned = (jobId ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 48);
  return cleaned || randomUUID().slice(0, 12);
}

/**
 * Hard gate before touching any browser or sandbox VM: bounds artboard pixels,
 * HTML size, banned active/network tags, and registered asset names.
 */
export function validateCreativeHtml(
  input: Pick<CreativeRenderInput, "width" | "height" | "html" | "assets">,
): void {
  const { width, height, html, assets } = input;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width * height > CREATIVE_MAX_PIXELS
  ) {
    throw new CreativeRenderValidationError(
      `Invalid artboard dimensions: ${width}x${height} must be positive integers with at most ${CREATIVE_MAX_PIXELS} pixels.`,
    );
  }
  if (html.length > CREATIVE_MAX_HTML_LENGTH) {
    throw new CreativeRenderValidationError(
      `HTML exceeds ${CREATIVE_MAX_HTML_LENGTH} character limit.`,
    );
  }
  const bannedMatch = html.match(BANNED_HTML_TAGS);
  if (bannedMatch) {
    throw new CreativeRenderValidationError(
      `Forbidden tag ${bannedMatch[0]} is not allowed. Use only static HTML, inline style, and inline SVG without scripts, frames, links, meta, foreignObject, or forms.`,
    );
  }
  if (INLINE_EVENT_HANDLER.test(html)) {
    throw new CreativeRenderValidationError(
      "Inline HTML/SVG event handlers (on*=) are not allowed.",
    );
  }
  if (BANNED_CSS_IMPORT.test(html)) {
    throw new CreativeRenderValidationError(
      "CSS @import rules are not allowed in creative HTML.",
    );
  }
  if (
    BANNED_EXTERNAL_CSS_URL.test(html) ||
    BANNED_EXTERNAL_ATTR_URL.test(html)
  ) {
    throw new CreativeRenderValidationError(
      "External URLs (http:, https:, file:, //) are not allowed in url(), href, or src. Use asset:filename.png or inline SVG.",
    );
  }
  if (assets) {
    for (const key of Object.keys(assets)) {
      if (!CREATIVE_SAFE_ASSET_NAME.test(key)) {
        throw new CreativeRenderValidationError(
          `Invalid registered asset name: ${key}`,
        );
      }
    }
  }
}

const ASSET_IMAGE_SRC =
  /\bsrc\s*=\s*(["']?)asset:([a-zA-Z0-9_-]{1,45}\.png)\1(?![a-zA-Z0-9_.-])/g;

/**
 * Marks each `<img src="asset:name.png">` with its asset name, so the page
 * can report where the logo sits once the token is a data URI. An unquoted
 * `src=asset:name.png` is quoted, since its data URI holds `=`.
 */
export function tagCreativeAssetImages(html: string): string {
  return html.replace(
    ASSET_IMAGE_SRC,
    (_match, quote: string, name: string) =>
      `data-creative-asset="${name}" src=${quote || '"'}asset:${name}${quote || '"'}`,
  );
}

function creativeDocumentPrefix(fallbackFontRule: string): string {
  return `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CREATIVE_CSP}"><style>${fallbackFontRule}*{box-sizing:border-box;animation:none!important;transition:none!important}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:"Inter",sans-serif}</style>`;
}

/**
 * Prepends strict CSP, deterministic reset CSS, and fallback embedded font,
 * and inlines ONLY registered `asset:<safeName>.png` tokens as PNG data URIs.
 */
export function buildCreativeDocument(
  html: string,
  assets: Readonly<Record<string, Buffer>> | undefined,
  fallbackFontRule: string,
): string {
  let rendered = tagCreativeAssetImages(html);
  if (assets) {
    for (const [key, data] of Object.entries(assets)) {
      if (!CREATIVE_SAFE_ASSET_NAME.test(key)) continue;
      rendered = rendered.replaceAll(
        `asset:${key}`,
        () => `data:image/png;base64,${data.toString("base64")}`,
      );
    }
  }
  return creativeDocumentPrefix(fallbackFontRule) + rendered;
}

/** Evaluates DOM readiness, image decoding, and text-frame overflow inside the page. */
async function collectDomMetrics(): Promise<CreativeRenderMetrics> {
  await document.fonts.ready;
  await Promise.all(
    [...document.images].map((image) => image.decode().catch(() => undefined)),
  );
  const issues: string[] = [];
  const textSizes: Array<{ text: string; px: number }> = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.textContent ?? "";
    if (
      !text.trim() ||
      !node.parentElement ||
      node.parentElement.closest("style,script,title,desc")
    ) {
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    const px = Number.parseFloat(getComputedStyle(node.parentElement).fontSize);
    if (rect.width > 0 && Number.isFinite(px)) {
      textSizes.push({ text: text.trim().slice(0, 80), px });
    }
    const clippedByAncestor = (el: HTMLElement | null, r: DOMRect) => {
      for (
        let cur = el;
        cur && cur !== document.body && cur !== document.documentElement;
        cur = cur.parentElement
      ) {
        const style = getComputedStyle(cur);
        const clippedX =
          style.overflowX === "hidden" || style.overflowX === "clip";
        const clippedY =
          style.overflowY === "hidden" || style.overflowY === "clip";
        if (!clippedX && !clippedY) continue;
        const box = cur.getBoundingClientRect();
        if (clippedX && (r.left < box.left - 1 || r.right > box.right + 1)) {
          return true;
        }
        if (clippedY && (r.top < box.top - 1 || r.bottom > box.bottom + 1)) {
          return true;
        }
      }
      return false;
    };
    if (
      rect.width > 0 &&
      (rect.left < 0 ||
        rect.right > window.innerWidth + 1 ||
        rect.top < 0 ||
        rect.bottom > window.innerHeight + 1 ||
        clippedByAncestor(node.parentElement, rect))
    ) {
      issues.push(`Outside frame: ${text.trim().slice(0, 70)}`);
    } else if (
      rect.width > 0 &&
      Number.isFinite(px) &&
      px >= 28 &&
      (rect.top < 12 ||
        rect.left < 12 ||
        rect.right > window.innerWidth - 12 ||
        rect.bottom > window.innerHeight - 12)
    ) {
      issues.push(`Tight frame margin: ${text.trim().slice(0, 70)}`);
    }
  }
  textSizes.sort((a, b) => a.px - b.px);
  const visibleText = document.body.innerText ?? "";
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    images: document.images.length,
    missing: [...document.images].filter((image) => !image.naturalWidth).length,
    issues: issues.slice(0, 6),
    copy: visibleText.slice(0, 900),
    logoRects: [
      ...document.querySelectorAll('img[data-creative-asset^="logo"]'),
    ].map((image) => {
      const box = image.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }),
    textSizes: textSizes.slice(0, 12),
    minMobileFontPx: textSizes[0]
      ? (textSizes[0].px * 375) / window.innerWidth
      : null,
    visibleText: visibleText.slice(0, 4000),
  };
}

/** Fills what a page's report left out, and bounds what it sent. */
function normalizeMetrics(
  raw: Partial<CreativeRenderMetrics>,
): CreativeRenderMetrics {
  const textSizes = (raw.textSizes ?? []).slice(0, TEXT_SIZE_SAMPLES);
  return {
    width: raw.width ?? 0,
    height: raw.height ?? 0,
    images: raw.images ?? 0,
    missing: raw.missing ?? 0,
    issues: raw.issues ?? [],
    copy: raw.copy ?? "",
    logoRects: raw.logoRects ?? [],
    textSizes,
    minMobileFontPx: raw.minMobileFontPx ?? null,
    visibleText: (raw.visibleText ?? raw.copy ?? "").slice(
      0,
      VISIBLE_TEXT_MAX_CHARS,
    ),
  };
}

async function verifyPngDimensions(
  png: Buffer,
  width: number,
  height: number,
): Promise<void> {
  const metadata = await sharp(png).metadata();
  if (metadata.width !== width || metadata.height !== height) {
    throw new Error(
      `Rendered PNG dimensions ${metadata.width ?? 0}x${metadata.height ?? 0} did not match requested ${width}x${height}.`,
    );
  }
}

async function renderInBrowser(
  browser: Browser,
  input: CreativeRenderInput,
  fallbackFontRule: string,
): Promise<CreativeRenderOutput> {
  validateCreativeHtml(input);
  const documentHtml = buildCreativeDocument(
    input.html,
    input.assets,
    fallbackFontRule,
  );
  const context = await browser.createBrowserContext();
  let page: Awaited<ReturnType<typeof context.newPage>> | null = null;
  try {
    page = await context.newPage();
    await page.setOfflineMode(true);
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      if (request.url().startsWith("data:")) void request.continue();
      else void request.abort();
    });
    await page.setViewport({
      width: input.width,
      height: input.height,
      deviceScaleFactor: 1,
    });
    await page.setContent(documentHtml, {
      waitUntil: "load",
      timeout: PAGE_LOAD_TIMEOUT_MS,
    });
    await page.evaluate(CREATIVE_PAGE_NAME_SHIM);
    const metrics = normalizeMetrics(await page.evaluate(collectDomMetrics));
    if (metrics.missing > 0) {
      throw new Error(
        `Image missing (${metrics.missing} broken <img>). Use a registered asset:filename.png.`,
      );
    }
    const rawPng = await page.screenshot({
      type: "png",
      omitBackground: Boolean(input.transparent),
      clip: { x: 0, y: 0, width: input.width, height: input.height },
    });
    const png = Buffer.from(rawPng);
    await verifyPngDimensions(png, input.width, input.height);
    return { png, hash: sha256(png), metrics };
  } finally {
    await page?.close().catch(() => undefined);
    await context.close().catch(() => undefined);
  }
}

/**
 * Self-contained ESM script written to `/tmp/render.mjs` inside the isolated
 * `deny-all` Vercel Sandbox snapshot. Supports either `playwright-core` or
 * `puppeteer-core` pre-installed in the snapshot.
 */
const SANDBOX_RENDER_SCRIPT = `
import { readFileSync, writeFileSync } from "node:fs";

const spec = JSON.parse(readFileSync("${SANDBOX_SPEC_PATH}", "utf8"));
const assets = spec.assets.map((asset) => [
  asset.name,
  "data:image/png;base64," + readFileSync(asset.path).toString("base64"),
]);

function documentFor(frame) {
  let html = readFileSync(frame.htmlPath, "utf8");
  for (const [name, uri] of assets) html = html.replaceAll("asset:" + name, () => uri);
  return spec.prefix + html;
}

async function collectMetrics(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((im) => im.decode().catch(() => {})));
    const issues = [];
    const textSizes = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const clippedByAncestor = (el, r) => {
      for (let cur = el; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
        const s = getComputedStyle(cur);
        const cx = s.overflowX === "hidden" || s.overflowX === "clip";
        const cy = s.overflowY === "hidden" || s.overflowY === "clip";
        if (!cx && !cy) continue;
        const box = cur.getBoundingClientRect();
        if (cx && (r.left < box.left - 1 || r.right > box.right + 1)) return true;
        if (cy && (r.top < box.top - 1 || r.bottom > box.bottom + 1)) return true;
      }
      return false;
    };
    while (walker.nextNode()) {
      const el = walker.currentNode;
      const txt = el.textContent || "";
      if (!txt.trim() || !el.parentElement || el.parentElement.closest("style,script,title,desc")) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      const px = Number.parseFloat(getComputedStyle(el.parentElement).fontSize);
      if (r.width > 0 && Number.isFinite(px)) textSizes.push({ text: txt.trim().slice(0, 80), px });
      if (r.width > 0 && (r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1 || clippedByAncestor(el.parentElement, r))) {
        issues.push("Outside frame: " + txt.trim().slice(0, 70));
      } else if (r.width > 0 && Number.isFinite(px) && px >= 28 && (r.top < 12 || r.left < 12 || r.right > innerWidth - 12 || r.bottom > innerHeight - 12)) {
        issues.push("Tight frame margin: " + txt.trim().slice(0, 70));
      }
    }
    textSizes.sort((a, b) => a.px - b.px);
    const visibleText = document.body.innerText || "";
    return {
      width: innerWidth,
      height: innerHeight,
      images: document.images.length,
      missing: [...document.images].filter((i) => !i.naturalWidth).length,
      issues: issues.slice(0, 6),
      copy: visibleText.slice(0, 900),
      logoRects: [...document.querySelectorAll('img[data-creative-asset^="logo"]')].map((im) => {
        const b = im.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      }),
      textSizes: textSizes.slice(0, ${TEXT_SIZE_SAMPLES}),
      minMobileFontPx: textSizes[0] ? (textSizes[0].px * 375) / innerWidth : null,
      visibleText: visibleText.slice(0, ${VISIBLE_TEXT_MAX_CHARS}),
    };
  });
}

function missingError(frame, metrics) {
  return new Error(frame.label + "Image missing (" + metrics.missing + " broken <img>). Use a registered asset:filename.png.");
}

let mode = "playwright";
let mod;
try {
  mod = await import("playwright-core");
} catch {
  mode = "puppeteer";
  mod = await import("puppeteer-core");
}

const args = ["--no-sandbox", "--disable-background-networking", "--disable-extensions", "--disable-sync"];
const results = [];

if (mode === "playwright") {
  const browser = await mod.chromium.launch({ headless: true, args });
  try {
    for (const frame of spec.frames) {
      const context = await browser.newContext({
        viewport: { width: frame.width, height: frame.height },
        deviceScaleFactor: 1,
        javaScriptEnabled: false,
        offline: true,
        serviceWorkers: "block",
        acceptDownloads: false,
      });
      try {
        await context.route("**/*", (route) => {
          if (route.request().url().startsWith("data:")) return route.continue();
          return route.abort();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(${PAGE_LOAD_TIMEOUT_MS});
        await page.setContent(documentFor(frame), { waitUntil: "load" });
        const metrics = await collectMetrics(page);
        if (metrics.missing > 0) throw missingError(frame, metrics);
        await page.screenshot({ path: frame.outputPath, type: "png", omitBackground: Boolean(frame.transparent), animations: "disabled" });
        results.push(metrics);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
} else {
  const browser = await mod.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args,
  });
  try {
    for (const frame of spec.frames) {
      const context = await browser.createBrowserContext();
      try {
        const page = await context.newPage();
        await page.setOfflineMode(true);
        await page.setJavaScriptEnabled(false);
        await page.setRequestInterception(true);
        page.on("request", (req) => {
          if (req.url().startsWith("data:")) void req.continue();
          else void req.abort();
        });
        await page.setViewport({ width: frame.width, height: frame.height, deviceScaleFactor: 1 });
        await page.setContent(documentFor(frame), { waitUntil: "load", timeout: ${PAGE_LOAD_TIMEOUT_MS} });
        const metrics = await collectMetrics(page);
        if (metrics.missing > 0) throw missingError(frame, metrics);
        const png = await page.screenshot({ type: "png", omitBackground: Boolean(frame.transparent), clip: { x: 0, y: 0, width: frame.width, height: frame.height } });
        writeFileSync(frame.outputPath, Buffer.from(png));
        results.push(metrics);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
process.stdout.write(JSON.stringify(results) + "\\n");
`;

async function renderInSandbox(
  sandbox: Sandbox,
  inputs: readonly CreativeRenderInput[],
  fallbackFontRule: string,
  signal?: AbortSignal,
): Promise<CreativeRenderOutput[]> {
  for (const input of inputs) validateCreativeHtml(input);
  const assetEntries = new Map<string, Buffer>();
  for (const input of inputs) {
    for (const [name, data] of Object.entries(input.assets ?? {})) {
      if (CREATIVE_SAFE_ASSET_NAME.test(name)) assetEntries.set(name, data);
    }
  }
  const frames = inputs.map((input, index) => ({
    width: input.width,
    height: input.height,
    htmlPath: `/tmp/input-${index}.html`,
    outputPath: `/tmp/output-${index}.png`,
    label: inputs.length > 1 ? `Slide ${index + 1}: ` : "",
    transparent: Boolean(input.transparent),
  }));
  const spec = {
    prefix: creativeDocumentPrefix(fallbackFontRule),
    frames,
    assets: [...assetEntries.keys()].map((name) => ({
      name,
      path: `/tmp/asset-${name}`,
    })),
  };

  await sandbox.writeFiles(
    [
      { path: SANDBOX_RENDER_SCRIPT_PATH, content: SANDBOX_RENDER_SCRIPT },
      { path: SANDBOX_SPEC_PATH, content: JSON.stringify(spec) },
      ...frames.map((frame, index) => ({
        path: frame.htmlPath,
        content: tagCreativeAssetImages(inputs[index]!.html),
      })),
      ...[...assetEntries].map(([name, content]) => ({
        path: `/tmp/asset-${name}`,
        content,
      })),
    ],
    signal ? { signal } : undefined,
  );

  const command = await sandbox.runCommand({
    cmd: "node",
    args: [SANDBOX_RENDER_SCRIPT_PATH],
    ...(signal ? { signal } : {}),
  });
  if (command.exitCode !== 0) {
    const stderr = await command.stderr().catch(() => "");
    throw new Error(
      `Sandbox render failed (exit ${command.exitCode}): ${stderr.trim().slice(0, 300)}`,
    );
  }
  const stdout = (await command.stdout()).trim();
  const lastLine = stdout.split("\n").filter(Boolean).at(-1);
  if (!lastLine) {
    throw new Error("Sandbox render produced no metrics output.");
  }
  const reported = JSON.parse(lastLine) as Partial<CreativeRenderMetrics>[];
  const outputs: CreativeRenderOutput[] = [];
  for (const [index, frame] of frames.entries()) {
    const metrics = normalizeMetrics(reported[index] ?? {});
    const png = await sandbox.readFileToBuffer(
      { path: frame.outputPath },
      signal ? { signal } : undefined,
    );
    if (!png) {
      throw new Error("Sandbox render produced no PNG output file.");
    }
    await verifyPngDimensions(png, frame.width, frame.height);
    outputs.push({ png, hash: sha256(png), metrics });
  }
  return outputs;
}

/**
 * One labelled sheet of a carousel's slides, so a single vision read sees the
 * deck's rhythm and every slide's words.
 */
export async function stitchContactSheet(
  slides: readonly { png: Uint8Array; label: string }[],
): Promise<Buffer> {
  if (slides.length === 0) throw new Error("A contact sheet needs a slide.");
  ensureBundledFontconfig();
  const cells = await Promise.all(
    slides.map(async (slide) => {
      const { data, info } = await sharp(slide.png)
        .resize({ width: CONTACT_SHEET_CELL_WIDTH })
        .png()
        .toBuffer({ resolveWithObject: true });
      return { data, height: info.height, label: slide.label };
    }),
  );
  const columns = Math.min(CONTACT_SHEET_COLUMNS, cells.length);
  const rows = Math.ceil(cells.length / columns);
  const cellHeight =
    Math.max(...cells.map((cell) => cell.height)) + CONTACT_SHEET_LABEL_HEIGHT;
  const width =
    columns * CONTACT_SHEET_CELL_WIDTH + (columns + 1) * CONTACT_SHEET_GAP;
  const height = rows * cellHeight + (rows + 1) * CONTACT_SHEET_GAP;
  const labels = cells
    .map((cell, index) => {
      const x =
        CONTACT_SHEET_GAP +
        (index % columns) * (CONTACT_SHEET_CELL_WIDTH + CONTACT_SHEET_GAP);
      const y =
        CONTACT_SHEET_GAP +
        Math.floor(index / columns) * (cellHeight + CONTACT_SHEET_GAP);
      const text = cell.label.replace(/[<>&]/g, "");
      return `<text x="${x}" y="${y + 30}" font-family="Inter, Arial, sans-serif" font-size="26" font-weight="700" fill="#111111">${text}</text>`;
    })
    .join("");
  return await sharp({
    create: { width, height, channels: 3, background: "#e9e9e9" },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${labels}</svg>`,
        ),
        left: 0,
        top: 0,
      },
      ...cells.map((cell, index) => ({
        input: cell.data,
        left:
          CONTACT_SHEET_GAP +
          (index % columns) * (CONTACT_SHEET_CELL_WIDTH + CONTACT_SHEET_GAP),
        top:
          CONTACT_SHEET_GAP +
          Math.floor(index / columns) * (cellHeight + CONTACT_SHEET_GAP) +
          CONTACT_SHEET_LABEL_HEIGHT,
      })),
    ])
    .png()
    .toBuffer();
}

/** The frame as a 375px wide phone shows it in a feed. */
export async function mobilePreviewPng(png: Uint8Array): Promise<Buffer> {
  return await sharp(png).resize({ width: 375 }).png().toBuffer();
}

/**
 * Opens ONE credential-free renderer session per harness job and unconditionally
 * closes/stops it in `finally`.
 *
 * Uses a `deny-all` Vercel Sandbox snapshot when `CMO_CREATIVE_RENDER_SNAPSHOT_ID`
 * is configured, falling back to Core's local/serverless headless Chromium when
 * unset or when sandbox creation fails.
 */
export async function withCreativeRenderer<T>(
  work: (renderer: CreativeRenderer) => Promise<T>,
  options: WithCreativeRendererOptions = {},
): Promise<T> {
  const snapshotId = getEnv().CMO_CREATIVE_RENDER_SNAPSHOT_ID;
  const fallbackFontRule = await loadFallbackFontRule();

  if (snapshotId) {
    const sandboxTimeoutMs = Math.min(
      MAX_SANDBOX_TIMEOUT_MS,
      Math.max(
        PAGE_LOAD_TIMEOUT_MS,
        (options.timeoutMs ?? DEFAULT_HARNESS_TIMEOUT_MS) +
          SANDBOX_TIMEOUT_BUFFER_MS,
      ),
    );
    let sandbox: Sandbox | null = null;
    const createSandbox = (region?: string) =>
      Sandbox.create({
        ...sandboxCredentials(),
        name: `cmo-creative-${sanitizeSandboxJobId(options.jobId)}`,
        source: { type: "snapshot", snapshotId },
        ...(region ? { region } : {}),
        resources: { vcpus: SANDBOX_VCPUS },
        timeout: sandboxTimeoutMs,
        networkPolicy: "deny-all",
        env: {},
        tags: { app: "cmo-creative" },
        ...(options.signal ? { signal: options.signal } : {}),
      });
    try {
      sandbox = await createSandbox(SANDBOX_REGION);
    } catch (error) {
      const fields = messageSafeErrorFields(error);
      if (fields.code === "snapshot_region_mismatch") {
        recordCoreWarning(
          { operation: "cmo_creative_renderer" },
          {
            message:
              "Creative sandbox snapshot region mismatch; retrying in snapshot's native region",
            why: "CMO_CREATIVE_RENDER_SNAPSHOT_ID was created outside fra1",
            fix: "Recreate CMO_CREATIVE_RENDER_SNAPSHOT_ID in fra1 to remove cross-region latency.",
          },
          {
            jobId: options.jobId ?? null,
            failure: fields,
          },
        );
        try {
          sandbox = await createSandbox(undefined);
        } catch (retryError) {
          recordCoreWarning(
            { operation: "cmo_creative_renderer" },
            {
              message:
                "Creative sandbox creation failed; falling back to headless browser",
              why: "Sandbox.create threw even after retrying without region override",
              fix: "Recreate CMO_CREATIVE_RENDER_SNAPSHOT_ID in fra1 and check Vercel Sandbox quota.",
            },
            {
              jobId: options.jobId ?? null,
              failure: messageSafeErrorFields(retryError),
            },
          );
        }
      } else {
        recordCoreWarning(
          { operation: "cmo_creative_renderer" },
          {
            message:
              "Creative sandbox creation failed; falling back to headless browser",
            why: "Sandbox.create threw when starting the creative render snapshot",
            fix: "Check CMO_CREATIVE_RENDER_SNAPSHOT_ID and Vercel Sandbox quota if this repeats.",
          },
          {
            jobId: options.jobId ?? null,
            failure: fields,
          },
        );
      }
    }

    if (sandbox) {
      const activeSandbox = sandbox;
      try {
        const renderBatch = (inputs: readonly CreativeRenderInput[]) =>
          renderInSandbox(
            activeSandbox,
            inputs,
            fallbackFontRule,
            options.signal,
          );
        const renderer: CreativeRenderer = {
          backend: "sandbox",
          render: async (input) => (await renderBatch([input]))[0]!,
          renderBatch,
        };
        return await work(renderer);
      } finally {
        await activeSandbox.stop().catch(() => undefined);
      }
    }
  }

  // Core's own Chromium, with the harness's FFmpeg renders and decodes beside
  // it, is a heavy step (`lib/heavy-work.ts`): it takes the instance's slot or
  // defers as capacity, never joins or waits behind a settlement. Sandbox
  // outages ran these beside settlements on Dec 16, 2026 and killed Core.
  const heavy = tryTakeHeavySlot();
  if (!heavy)
    throw new BrowserBusy(new Error("The instance's heavy slot is busy"));
  let working: Promise<void> | undefined;
  let running = false;
  try {
    return await heavy.run(() =>
      renderLocally(
        (renderer) => {
          running = true;
          const run = work(renderer);
          const ended = () => {
            running = false;
          };
          working = run.then(ended, ended);
          return run;
        },
        fallbackFontRule,
        options,
      ),
    );
  } finally {
    if (!running || !working) heavy.release();
    else {
      // An abort returns at once, but the work's FFmpeg can still run: the
      // slot stays held until it ends, at most LATE_WORK_GRACE_MS, so a
      // wedged step cannot keep settlements out for good.
      const grace = setTimeout(heavy.release, LATE_WORK_GRACE_MS);
      void working.then(() => {
        clearTimeout(grace);
        heavy.release();
      });
    }
  }
}

/** The longest single FFmpeg step in a harness render (75 s), plus margin. */
export const LATE_WORK_GRACE_MS = 90_000;

async function renderLocally<T>(
  work: (renderer: CreativeRenderer) => Promise<T>,
  fallbackFontRule: string,
  options: WithCreativeRendererOptions,
): Promise<T> {
  // withBrowser runs one Chromium per instance and closes it when aborted.
  return await withBrowser(
    async (browser) => {
      const render = (input: CreativeRenderInput) =>
        renderInBrowser(browser, input, fallbackFontRule);
      const renderer: CreativeRenderer = {
        backend: "browser",
        render,
        renderBatch: async (inputs) => {
          const outputs: CreativeRenderOutput[] = [];
          for (const [index, input] of inputs.entries()) {
            try {
              outputs.push(await render(input));
            } catch (error) {
              if (inputs.length === 1) throw error;
              throw new Error(
                `Slide ${index + 1}: ${error instanceof Error ? error.message : "render failed"}`,
                { cause: error },
              );
            }
          }
          return outputs;
        },
      };
      return await work(renderer);
    },
    { signal: options.signal },
  );
}
