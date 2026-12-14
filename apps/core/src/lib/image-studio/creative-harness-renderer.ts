import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Sandbox } from "@vercel/sandbox";
import type { Browser } from "puppeteer-core";
import sharp from "sharp";
import { getEnv } from "@/config/env";
import { recordCoreWarning } from "@/lib/evlog";
import { CAPTION_FONT_FAMILY, captionFontsDir } from "@/lib/ffmpeg";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { withBrowser } from "@/lib/site-capture";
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
const SANDBOX_INPUT_HTML_PATH = "/tmp/input.html";
const SANDBOX_SPEC_PATH = "/tmp/render-spec.json";
const SANDBOX_OUTPUT_PNG_PATH = "/tmp/output.png";

export const CREATIVE_PAGE_NAME_SHIM = "globalThis.__name = (fn) => fn";

export class CreativeRenderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreativeRenderValidationError";
  }
}

export interface CreativeRenderMetrics {
  width: number;
  height: number;
  images: number;
  missing: number;
  issues: string[];
  copy: string;
}

export interface CreativeRenderInput {
  width: number;
  height: number;
  html: string;
  assets?: Readonly<Record<string, Buffer>>;
}

export interface CreativeRenderOutput {
  png: Buffer;
  hash: string;
  metrics: CreativeRenderMetrics;
}

export interface CreativeRenderer {
  readonly backend: "sandbox" | "browser";
  render(input: CreativeRenderInput): Promise<CreativeRenderOutput>;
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

async function loadFallbackFontRule(): Promise<string> {
  const interRule = await embeddedInterFontRules();
  cachedFallbackFontRule ??= (async () => {
    const font = await readFile(
      path.join(await captionFontsDir(), "Montserrat-Black.ttf"),
    );
    return `@font-face{font-family:"${CAPTION_FONT_FAMILY}";src:url(data:font/ttf;base64,${font.toString("base64")}) format("truetype");font-weight:900;font-style:normal}`;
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
  if (BANNED_HTML_TAGS.test(html)) {
    throw new CreativeRenderValidationError(
      "Use only static HTML, inline style, and inline SVG without scripts, frames, links, meta, foreignObject, or forms.",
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

/**
 * Prepends strict CSP, deterministic reset CSS, and fallback embedded font,
 * and inlines ONLY registered `asset:<safeName>.png` tokens as PNG data URIs.
 */
export function buildCreativeDocument(
  html: string,
  assets: Readonly<Record<string, Buffer>> | undefined,
  fallbackFontRule: string,
): string {
  let rendered = html;
  if (assets) {
    for (const [key, data] of Object.entries(assets)) {
      if (!CREATIVE_SAFE_ASSET_NAME.test(key)) continue;
      rendered = rendered.replaceAll(
        `asset:${key}`,
        () => `data:image/png;base64,${data.toString("base64")}`,
      );
    }
  }
  const prefix = `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CREATIVE_CSP}"><style>${fallbackFontRule}*{box-sizing:border-box;animation:none!important;transition:none!important}html,body{margin:0;width:100%;height:100%;overflow:hidden}</style>`;
  return prefix + rendered;
}

/** Evaluates DOM readiness, image decoding, and text-frame overflow inside the page. */
async function collectDomMetrics(): Promise<CreativeRenderMetrics> {
  await document.fonts.ready;
  await Promise.all(
    [...document.images].map((image) => image.decode().catch(() => undefined)),
  );
  const issues: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.textContent ?? "";
    if (
      !text.trim() ||
      node.parentElement?.closest("style,script,title,desc")
    ) {
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (
      rect.width > 0 &&
      (rect.left < 0 ||
        rect.right > window.innerWidth + 1 ||
        rect.top < 0 ||
        rect.bottom > window.innerHeight + 1)
    ) {
      issues.push(`Outside frame: ${text.trim().slice(0, 70)}`);
    }
  }
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    images: document.images.length,
    missing: [...document.images].filter((image) => !image.naturalWidth).length,
    issues: issues.slice(0, 6),
    copy: (document.body.innerText ?? "").slice(0, 900),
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
    const metrics = await page.evaluate(collectDomMetrics);
    if (metrics.missing > 0) {
      throw new Error(
        `Image missing (${metrics.missing} broken <img>). Use a registered asset:filename.png.`,
      );
    }
    const rawPng = await page.screenshot({
      type: "png",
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
let html = readFileSync(spec.htmlPath, "utf8");
for (const asset of spec.assets) {
  const data = readFileSync(asset.path);
  html = html.replaceAll("asset:" + asset.name, () => "data:image/png;base64," + data.toString("base64"));
}
const documentHtml = spec.prefix + html;

async function collectMetrics(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((im) => im.decode().catch(() => {})));
    const issues = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const el = walker.currentNode;
      const txt = el.textContent || "";
      if (!txt.trim() || el.parentElement?.closest("style,script,title,desc")) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && (r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1)) {
        issues.push("Outside frame: " + txt.trim().slice(0, 70));
      }
    }
    return {
      width: innerWidth,
      height: innerHeight,
      images: document.images.length,
      missing: [...document.images].filter((i) => !i.naturalWidth).length,
      issues: issues.slice(0, 6),
      copy: (document.body.innerText || "").slice(0, 900),
    };
  });
}

let mode = "playwright";
let mod;
try {
  mod = await import("playwright-core");
} catch {
  mode = "puppeteer";
  mod = await import("puppeteer-core");
}

if (mode === "playwright") {
  const browser = await mod.chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-background-networking", "--disable-extensions", "--disable-sync"],
  });
  try {
    const context = await browser.newContext({
      viewport: { width: spec.width, height: spec.height },
      deviceScaleFactor: 1,
      javaScriptEnabled: false,
      offline: true,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    await context.route("**/*", (route) => {
      if (route.request().url().startsWith("data:")) return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(${PAGE_LOAD_TIMEOUT_MS});
    await page.setContent(documentHtml, { waitUntil: "load" });
    const metrics = await collectMetrics(page);
    if (metrics.missing > 0) {
      throw new Error("Image missing (" + metrics.missing + " broken <img>). Use a registered asset:filename.png.");
    }
    await page.screenshot({ path: spec.outputPath, type: "png", animations: "disabled" });
    process.stdout.write(JSON.stringify(metrics) + "\\n");
  } finally {
    await browser.close();
  }
} else {
  const browser = await mod.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-background-networking", "--disable-extensions", "--disable-sync"],
  });
  try {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setOfflineMode(true);
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      if (req.url().startsWith("data:")) void req.continue();
      else void req.abort();
    });
    await page.setViewport({ width: spec.width, height: spec.height, deviceScaleFactor: 1 });
    await page.setContent(documentHtml, { waitUntil: "load", timeout: ${PAGE_LOAD_TIMEOUT_MS} });
    const metrics = await collectMetrics(page);
    if (metrics.missing > 0) {
      throw new Error("Image missing (" + metrics.missing + " broken <img>). Use a registered asset:filename.png.");
    }
    const png = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: spec.width, height: spec.height } });
    writeFileSync(spec.outputPath, Buffer.from(png));
    process.stdout.write(JSON.stringify(metrics) + "\\n");
  } finally {
    await browser.close();
  }
}
`;

async function renderInSandbox(
  sandbox: Sandbox,
  input: CreativeRenderInput,
  fallbackFontRule: string,
  signal?: AbortSignal,
): Promise<CreativeRenderOutput> {
  validateCreativeHtml(input);
  const assetEntries = Object.entries(input.assets ?? {}).filter(([name]) =>
    CREATIVE_SAFE_ASSET_NAME.test(name),
  );
  const prefix = `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CREATIVE_CSP}"><style>${fallbackFontRule}*{box-sizing:border-box;animation:none!important;transition:none!important}html,body{margin:0;width:100%;height:100%;overflow:hidden}</style>`;
  const spec = {
    width: input.width,
    height: input.height,
    htmlPath: SANDBOX_INPUT_HTML_PATH,
    outputPath: SANDBOX_OUTPUT_PNG_PATH,
    prefix,
    assets: assetEntries.map(([name]) => ({
      name,
      path: `/tmp/asset-${name}`,
    })),
  };

  await sandbox.writeFiles(
    [
      { path: SANDBOX_RENDER_SCRIPT_PATH, content: SANDBOX_RENDER_SCRIPT },
      { path: SANDBOX_INPUT_HTML_PATH, content: input.html },
      { path: SANDBOX_SPEC_PATH, content: JSON.stringify(spec) },
      ...assetEntries.map(([name, content]) => ({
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
  const metrics = JSON.parse(lastLine) as CreativeRenderMetrics;
  if (metrics.missing > 0) {
    throw new Error(
      `Image missing (${metrics.missing} broken <img>). Use a registered asset:filename.png.`,
    );
  }
  const png = await sandbox.readFileToBuffer(
    { path: SANDBOX_OUTPUT_PNG_PATH },
    signal ? { signal } : undefined,
  );
  if (!png) {
    throw new Error("Sandbox render produced no PNG output file.");
  }
  await verifyPngDimensions(png, input.width, input.height);
  return { png, hash: sha256(png), metrics };
}

interface LocalBrowserWaiter {
  resolve: () => void;
  reject: (reason: unknown) => void;
  cleanup: () => void;
}

let localBrowserBusy = false;
const localBrowserQueue: LocalBrowserWaiter[] = [];

/**
 * Serializes in-process headless Chromium fallback sessions to at most 1 at a
 * time per runtime instance so concurrent Creative Sandbox Harness jobs cannot
 * OOM a serverless Lambda. Remote Vercel Sandboxes bypass this lock cleanly.
 */
async function withLocalBrowserSlot<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted) {
    throw signal.reason ?? new Error("Creative render aborted.");
  }
  if (localBrowserBusy) {
    await new Promise<void>((resolve, reject) => {
      const waiter: LocalBrowserWaiter = {
        resolve: () => {
          waiter.cleanup();
          resolve();
        },
        reject: (reason) => {
          waiter.cleanup();
          reject(reason);
        },
        cleanup: () => {
          signal?.removeEventListener("abort", onAbort);
        },
      };
      const onAbort = () => {
        const index = localBrowserQueue.indexOf(waiter);
        if (index !== -1) localBrowserQueue.splice(index, 1);
        waiter.reject(signal?.reason ?? new Error("Creative render aborted."));
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      localBrowserQueue.push(waiter);
    });
  } else {
    localBrowserBusy = true;
  }

  try {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Creative render aborted.");
    }
    return await work();
  } finally {
    const next = localBrowserQueue.shift();
    if (next) {
      next.resolve();
    } else {
      localBrowserBusy = false;
    }
  }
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
    try {
      sandbox = await Sandbox.create({
        ...sandboxCredentials(),
        name: `cmo-creative-${sanitizeSandboxJobId(options.jobId)}`,
        source: { type: "snapshot", snapshotId },
        region: SANDBOX_REGION,
        resources: { vcpus: SANDBOX_VCPUS },
        timeout: sandboxTimeoutMs,
        networkPolicy: "deny-all",
        env: {},
        tags: { app: "cmo-creative" },
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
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
          failure: messageSafeErrorFields(error),
        },
      );
    }

    if (sandbox) {
      const activeSandbox = sandbox;
      try {
        const renderer: CreativeRenderer = {
          backend: "sandbox",
          render: (input) =>
            renderInSandbox(
              activeSandbox,
              input,
              fallbackFontRule,
              options.signal,
            ),
        };
        return await work(renderer);
      } finally {
        await activeSandbox.stop().catch(() => undefined);
      }
    }
  }

  return await withLocalBrowserSlot(options.signal, () =>
    withBrowser(async (browser) => {
      const renderer: CreativeRenderer = {
        backend: "browser",
        render: (input) => renderInBrowser(browser, input, fallbackFontRule),
      };
      return await work(renderer);
    }),
  );
}
