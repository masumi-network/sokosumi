import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  sandboxCreateMock,
  withBrowserMock,
  recordCoreWarningMock,
  captionFontsDirMock,
  envState,
} = vi.hoisted(() => ({
  sandboxCreateMock: vi.fn(),
  withBrowserMock: vi.fn(),
  recordCoreWarningMock: vi.fn(),
  captionFontsDirMock: vi.fn(),
  envState: {
    CMO_CREATIVE_RENDER_SNAPSHOT_ID: undefined as string | undefined,
    VERCEL_SANDBOX_TOKEN: "tok-1",
    VERCEL_SANDBOX_TEAM_ID: "team-1",
    VERCEL_SANDBOX_PROJECT_ID: "proj-1",
  },
}));

vi.mock("@vercel/sandbox", () => ({
  Sandbox: {
    create: sandboxCreateMock,
  },
}));

vi.mock("@/config/env", () => ({
  getEnv: () => envState,
}));

vi.mock("@/lib/evlog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evlog")>()),
  recordCoreWarning: recordCoreWarningMock,
}));

vi.mock("@/lib/site-capture", async (importOriginal) => ({
  BrowserBusy: (await importOriginal<typeof import("@/lib/site-capture")>())
    .BrowserBusy,
  withBrowser: withBrowserMock,
}));

vi.mock("@/lib/ffmpeg", () => ({
  CAPTION_FONT_FAMILY: "Montserrat",
  captionFontsDir: captionFontsDirMock,
}));

import { tryTakeHeavySlot } from "@/lib/heavy-work";
import { BrowserBusy } from "@/lib/site-capture";
import {
  buildCreativeDocument,
  CREATIVE_CSP,
  CREATIVE_MAX_HTML_LENGTH,
  CREATIVE_PAGE_NAME_SHIM,
  CreativeRenderValidationError,
  embeddedInterFontRules,
  LATE_WORK_GRACE_MS,
  loadFallbackFontRule,
  mobilePreviewPng,
  stitchContactSheet,
  tagCreativeAssetImages,
  validateCreativeHtml,
  withCreativeRenderer,
} from "./creative-harness-renderer";

async function makeTestPng(width: number, height: number): Promise<Buffer> {
  return await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 24, g: 48, b: 96, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

describe("creative-harness-renderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = undefined;
    // Simulate missing local font directory cleanly unless overridden.
    captionFontsDirMock.mockRejectedValue(new Error("no font in test"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("validateCreativeHtml", () => {
    it("accepts valid static HTML/SVG and registered PNG asset names", () => {
      expect(() =>
        validateCreativeHtml({
          width: 1600,
          height: 900,
          html: '<div style="width:1600px;height:900px"><img src="asset:hero_1.png"/><svg><rect width="10" height="10"/></svg></div>',
          assets: { "hero_1.png": Buffer.from([1, 2, 3]) },
        }),
      ).not.toThrow();
    });

    it("rejects non-positive, non-integer, or oversized pixel dimensions", () => {
      expect(() =>
        validateCreativeHtml({ width: 0, height: 900, html: "<div>hi</div>" }),
      ).toThrow(CreativeRenderValidationError);
      expect(() =>
        validateCreativeHtml({
          width: 100.5,
          height: 900,
          html: "<div>hi</div>",
        }),
      ).toThrow(CreativeRenderValidationError);
      expect(() =>
        validateCreativeHtml({
          width: 10_000,
          height: 4_001,
          html: "<div>hi</div>",
        }),
      ).toThrow(CreativeRenderValidationError);
    });

    it("rejects HTML exceeding 60,000 characters", () => {
      expect(() =>
        validateCreativeHtml({
          width: 100,
          height: 100,
          html: "a".repeat(CREATIVE_MAX_HTML_LENGTH + 1),
        }),
      ).toThrow(CreativeRenderValidationError);
    });

    it.each([
      "<script>alert(1)</script>",
      '<iframe src="https://evil.test"></iframe>',
      "<object data='x'></object>",
      "<embed src='x'>",
      '<base href="https://evil.test">',
      '<link rel="stylesheet" href="https://evil.test/a.css">',
      '<meta http-equiv="refresh" content="0;url=https://evil.test">',
      '<meta name="viewport" content="width=device-width">',
      "<svg><foreignObject><div>hi</div></foreignObject></svg>",
      "<frame src='x'>",
      "<portal src='x'></portal>",
      "<audio src='x'></audio>",
      "<video src='x'></video>",
      "<form action='https://evil.test'></form>",
    ])("rejects banned tag: %s", (html) => {
      expect(() =>
        validateCreativeHtml({ width: 400, height: 300, html }),
      ).toThrow(CreativeRenderValidationError);
    });

    it("names the offending forbidden tag so harness builders can fix it in one turn", () => {
      expect(() =>
        validateCreativeHtml({
          width: 400,
          height: 300,
          html: '<meta charset="utf-8"><div>hi</div>',
        }),
      ).toThrow("Forbidden tag <meta");
    });

    it.each([
      '<img src="asset:hero.png" onerror="alert(1)">',
      "<svg onload=alert(1)></svg>",
      '<div/onclick="doEvil()">hi</div>',
      '<style>@import "https://evil.test/a.css";</style>',
      "<style>@import url('local.css');</style>",
      '<style>body{background:url("https://evil.test/bg.png")}</style>',
      "<style>body{background:url(http://evil.test/bg.png)}</style>",
      "<style>body{background:url(file:///etc/passwd)}</style>",
      "<style>body{background:url(//evil.test/bg.png)}</style>",
      '<a href="https://evil.test">link</a>',
      '<svg><use href="//evil.test/sprite.svg#a"/></svg>',
      '<svg><image xlink:href="http://evil.test/a.png"/></svg>',
      '<img src="file:///etc/passwd">',
    ])(
      "rejects active handlers, CSS @import, and external URLs: %s",
      (html) => {
        expect(() =>
          validateCreativeHtml({ width: 400, height: 300, html }),
        ).toThrow(CreativeRenderValidationError);
      },
    );

    it("allows safe local SVG/asset URLs and plain-text URLs in copy", () => {
      expect(() =>
        validateCreativeHtml({
          width: 800,
          height: 600,
          html: '<style>.card{background:url("asset:hero.png")}</style><svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/></svg><p>Visit https://example.com</p>',
          assets: { "hero.png": Buffer.from([1, 2, 3]) },
        }),
      ).not.toThrow();
    });

    it("rejects unsafe registered asset keys", () => {
      expect(() =>
        validateCreativeHtml({
          width: 400,
          height: 300,
          html: "<div>ok</div>",
          assets: { "../secret.png": Buffer.from([1]) },
        }),
      ).toThrow(CreativeRenderValidationError);
      expect(() =>
        validateCreativeHtml({
          width: 400,
          height: 300,
          html: "<div>ok</div>",
          assets: { "photo.jpg": Buffer.from([1]) },
        }),
      ).toThrow(CreativeRenderValidationError);
    });
  });

  describe("buildCreativeDocument", () => {
    it("prepends strict CSP and inlines only registered asset:<safeName>.png tokens", () => {
      const pngBytes = Buffer.from("fake-png-bytes");
      const doc = buildCreativeDocument(
        '<img src="asset:photo-1.png"><img src="asset:unregistered.png">',
        { "photo-1.png": pngBytes },
        '@font-face{font-family:"Montserrat";src:url(data:font/ttf;base64,AA==)}',
      );
      expect(doc).toContain(`content="${CREATIVE_CSP}"`);
      expect(doc).toContain(
        `src="data:image/png;base64,${pngBytes.toString("base64")}"`,
      );
      expect(doc).toContain('src="asset:unregistered.png"');
      expect(doc).toContain('font-family:"Montserrat"');
    });

    it("defaults the page to Inter so no text falls back to a serif", () => {
      const doc = buildCreativeDocument("<div>Hi</div>", undefined, "");
      expect(doc).toContain(
        'html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:"Inter",sans-serif}',
      );
    });

    it("declares Montserrat for every weight from 100 to 900", async () => {
      const fontsDir = await mkdtemp(path.join(tmpdir(), "caption-fonts-"));
      await writeFile(path.join(fontsDir, "Montserrat-Black.ttf"), "font");
      captionFontsDirMock.mockResolvedValue(fontsDir);
      const css = await loadFallbackFontRule();
      const montserrat = css.slice(css.indexOf('font-family:"Montserrat"'));
      expect(montserrat).toContain("font-weight:100 900");
      expect(montserrat).not.toContain("font-weight:900;");
    });

    it("embeds bundled Inter 400 and 700 as offline data-URI font-face rules", async () => {
      const css = await embeddedInterFontRules();
      expect(css).toContain('font-family:"Inter"');
      expect(css).toContain("font-weight:400");
      expect(css).toContain("font-weight:700");
      expect(css).toContain("data:font/ttf;base64,");
    });
  });

  describe("Piece Harness helpers", () => {
    it("tags each asset image with its name and leaves other images alone", () => {
      expect(
        tagCreativeAssetImages(
          `<img src="asset:logo-dark.png"><img src='asset:site-1.png'><img src="data:image/png;base64,AAAA">`,
        ),
      ).toBe(
        `<img data-creative-asset="logo-dark.png" src="asset:logo-dark.png"><img data-creative-asset="site-1.png" src='asset:site-1.png'><img src="data:image/png;base64,AAAA">`,
      );
    });

    it("tags and quotes an unquoted asset src", () => {
      expect(
        tagCreativeAssetImages(
          "<img src=asset:logo-light.png><img src=asset:site-1.png alt=x><img src=asset:a.png.exe>",
        ),
      ).toBe(
        '<img data-creative-asset="logo-light.png" src="asset:logo-light.png"><img data-creative-asset="site-1.png" src="asset:site-1.png" alt=x><img src=asset:a.png.exe>',
      );
    });

    it("stitches slides into one labelled sheet, three to a row", async () => {
      const slide = await makeTestPng(400, 500);
      const sheet = await stitchContactSheet(
        Array.from({ length: 4 }, (_, index) => ({
          png: slide,
          label: `Slide ${index + 1}`,
        })),
      );
      const one = await sharp(
        await stitchContactSheet([{ png: slide, label: "Slide 1" }]),
      ).metadata();
      const four = await sharp(sheet).metadata();
      expect(four.format).toBe("png");
      expect(four.width).toBeGreaterThan((one.width ?? 0) * 2);
      expect(four.height).toBeGreaterThan((one.height ?? 0) * 1.5);
      await expect(stitchContactSheet([])).rejects.toThrow(
        "A contact sheet needs a slide.",
      );
    });

    it("previews a frame at the width of a phone", async () => {
      const preview = await sharp(
        await mobilePreviewPng(await makeTestPng(1080, 1350)),
      ).metadata();
      expect(preview.width).toBe(375);
      expect(preview.height).toBe(469);
    });
  });

  describe("withCreativeRenderer", () => {
    it("uses Vercel Sandbox snapshot with deny-all networking and unconditionally stops it in finally", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_creative_v1";
      const png = await makeTestPng(800, 600);
      const stopMock = vi.fn().mockResolvedValue(undefined);
      const writeFilesMock = vi.fn().mockResolvedValue(undefined);
      const runCommandMock = vi.fn().mockResolvedValue({
        exitCode: 0,
        stdout: async () =>
          JSON.stringify([
            {
              width: 800,
              height: 600,
              images: 1,
              missing: 0,
              issues: [],
              copy: "Launch day",
            },
          ]),
        stderr: async () => "",
      });
      const readFileToBufferMock = vi.fn().mockResolvedValue(png);

      sandboxCreateMock.mockResolvedValue({
        writeFiles: writeFilesMock,
        runCommand: runCommandMock,
        readFileToBuffer: readFileToBufferMock,
        stop: stopMock,
      });

      const out = await withCreativeRenderer(
        async (renderer) => {
          expect(renderer.backend).toBe("sandbox");
          return await renderer.render({
            width: 800,
            height: 600,
            html: '<div><img src="asset:hero.png"/>Launch day</div>',
            assets: { "hero.png": png },
          });
        },
        { jobId: "Job_123" },
      );

      expect(sandboxCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          token: "tok-1",
          teamId: "team-1",
          projectId: "proj-1",
          name: "cmo-creative-job123",
          source: { type: "snapshot", snapshotId: "snap_creative_v1" },
          region: "fra1",
          resources: { vcpus: 2 },
          timeout: 210_000,
          networkPolicy: "deny-all",
          env: {},
          tags: { app: "cmo-creative" },
        }),
      );
      expect(writeFilesMock).toHaveBeenCalledTimes(1);
      expect(runCommandMock).toHaveBeenCalledWith(
        expect.objectContaining({ cmd: "node", args: ["/tmp/render.mjs"] }),
      );
      expect(readFileToBufferMock).toHaveBeenCalledWith(
        { path: "/tmp/output-0.png" },
        undefined,
      );
      expect(out.png.equals(png)).toBe(true);
      expect(out.metrics.copy).toBe("Launch day");
      expect(out.metrics).toMatchObject({
        logoRects: [],
        textSizes: [],
        minMobileFontPx: null,
        visibleText: "Launch day",
      });
      expect(stopMock).toHaveBeenCalledTimes(1);
      expect(withBrowserMock).not.toHaveBeenCalled();
    });

    it("renders a batch of frames in one sandbox command and returns them in order", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_creative_v1";
      const first = await makeTestPng(400, 500);
      const second = await makeTestPng(400, 500);
      const frameMetrics = (copy: string) => ({
        width: 400,
        height: 500,
        images: 0,
        missing: 0,
        issues: [],
        copy,
        logoRects: [{ x: 10, y: 10, width: 80, height: 24 }],
        minMobileFontPx: 14,
        visibleText: copy,
      });
      const runCommandMock = vi.fn().mockResolvedValue({
        exitCode: 0,
        stdout: async () =>
          JSON.stringify([
            frameMetrics("Slide one"),
            frameMetrics("Slide two"),
          ]),
        stderr: async () => "",
      });
      const readFileToBufferMock = vi
        .fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second);
      sandboxCreateMock.mockResolvedValue({
        writeFiles: vi.fn().mockResolvedValue(undefined),
        runCommand: runCommandMock,
        readFileToBuffer: readFileToBufferMock,
        stop: vi.fn().mockResolvedValue(undefined),
      });

      const frames = await withCreativeRenderer((renderer) =>
        renderer.renderBatch([
          { width: 400, height: 500, html: "<div>Slide one</div>", assets: {} },
          { width: 400, height: 500, html: "<div>Slide two</div>", assets: {} },
        ]),
      );

      expect(runCommandMock).toHaveBeenCalledTimes(1);
      expect(
        readFileToBufferMock.mock.calls.map(([file]) => file.path),
      ).toEqual(["/tmp/output-0.png", "/tmp/output-1.png"]);
      expect(frames.map((frame) => frame.metrics.visibleText)).toEqual([
        "Slide one",
        "Slide two",
      ]);
      expect(frames[0]?.metrics.logoRects).toEqual([
        { x: 10, y: 10, width: 80, height: 24 },
      ]);
      expect(frames[1]?.metrics.minMobileFontPx).toBe(14);
    });

    it("threads timeoutMs into sandbox lifetime with 30s buffer clamped to 300s", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_creative_v1";
      const stopMock = vi.fn().mockResolvedValue(undefined);
      sandboxCreateMock.mockResolvedValue({ stop: stopMock });

      await withCreativeRenderer(async () => "ok", {
        jobId: "short-run",
        timeoutMs: 90_000,
      });
      expect(sandboxCreateMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ timeout: 120_000 }),
      );

      await withCreativeRenderer(async () => "ok", {
        jobId: "long-run",
        timeoutMs: 400_000,
      });
      expect(sandboxCreateMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ timeout: 300_000 }),
      );
    });

    it("still stops the sandbox when work throws", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_creative_v1";
      const stopMock = vi.fn().mockResolvedValue(undefined);
      sandboxCreateMock.mockResolvedValue({ stop: stopMock });

      await expect(
        withCreativeRenderer(async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");

      expect(stopMock).toHaveBeenCalledTimes(1);
    });

    it("falls back to isolated headless browser when Sandbox.create fails and blocks non-data requests", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_broken";
      sandboxCreateMock.mockRejectedValue(new Error("sandbox unavailable"));

      const png = await makeTestPng(640, 360);
      let requestHandler:
        | ((req: {
            url: () => string;
            continue: () => void;
            abort: () => void;
          }) => void)
        | undefined;
      const closeOrder: string[] = [];
      const pageCloseMock = vi.fn().mockImplementation(async () => {
        closeOrder.push("page");
      });
      const contextCloseMock = vi.fn().mockImplementation(async () => {
        closeOrder.push("context");
      });
      const setOfflineModeMock = vi.fn().mockResolvedValue(undefined);
      const setJavaScriptEnabledMock = vi.fn().mockResolvedValue(undefined);
      const setRequestInterceptionMock = vi.fn().mockResolvedValue(undefined);
      const setViewportMock = vi.fn().mockResolvedValue(undefined);
      const setContentMock = vi.fn().mockResolvedValue(undefined);
      const evaluateMock = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({
          width: 640,
          height: 360,
          images: 1,
          missing: 0,
          issues: [],
          copy: "Fallback ok",
        });
      const screenshotMock = vi.fn().mockResolvedValue(new Uint8Array(png));

      withBrowserMock.mockImplementation(
        async (fn: (browser: unknown) => Promise<unknown>) =>
          fn({
            createBrowserContext: vi.fn().mockResolvedValue({
              newPage: vi.fn().mockResolvedValue({
                setOfflineMode: setOfflineModeMock,
                setJavaScriptEnabled: setJavaScriptEnabledMock,
                setRequestInterception: setRequestInterceptionMock,
                on: vi.fn((event: string, handler: typeof requestHandler) => {
                  if (event === "request") requestHandler = handler;
                }),
                setViewport: setViewportMock,
                setContent: setContentMock,
                evaluate: evaluateMock,
                screenshot: screenshotMock,
                close: pageCloseMock,
              }),
              close: contextCloseMock,
            }),
          }),
      );

      const out = await withCreativeRenderer(
        async (renderer) => {
          expect(renderer.backend).toBe("browser");
          return await renderer.render({
            width: 640,
            height: 360,
            html: "<div>Fallback ok</div>",
          });
        },
        { jobId: "job-fb" },
      );

      expect(recordCoreWarningMock).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "cmo_creative_renderer" }),
        expect.objectContaining({
          message: expect.stringContaining("falling back to headless browser"),
        }),
        expect.any(Object),
      );
      expect(setOfflineModeMock).toHaveBeenCalledWith(true);
      expect(setJavaScriptEnabledMock).toHaveBeenCalledWith(false);
      expect(setRequestInterceptionMock).toHaveBeenCalledWith(true);
      expect(evaluateMock).toHaveBeenNthCalledWith(1, CREATIVE_PAGE_NAME_SHIM);
      expect(pageCloseMock).toHaveBeenCalledTimes(1);
      expect(contextCloseMock).toHaveBeenCalledTimes(1);
      expect(closeOrder).toEqual(["page", "context"]);
      expect(out.metrics.width).toBe(640);

      // Verify request interception allows data: and aborts network URLs.
      const allowContinue = vi.fn();
      const allowAbort = vi.fn();
      requestHandler?.({
        url: () => "data:image/png;base64,AA==",
        continue: allowContinue,
        abort: allowAbort,
      });
      expect(allowContinue).toHaveBeenCalledTimes(1);
      expect(allowAbort).not.toHaveBeenCalled();

      const blockContinue = vi.fn();
      const blockAbort = vi.fn();
      requestHandler?.({
        url: () => "https://attacker.example/leak.png",
        continue: blockContinue,
        abort: blockAbort,
      });
      expect(blockContinue).not.toHaveBeenCalled();
      expect(blockAbort).toHaveBeenCalledTimes(1);
    });

    it("rejects browser render when metrics report missing images", async () => {
      const pageCloseMock = vi.fn().mockResolvedValue(undefined);
      const contextCloseMock = vi.fn().mockResolvedValue(undefined);
      withBrowserMock.mockImplementation(
        async (fn: (browser: unknown) => Promise<unknown>) =>
          fn({
            createBrowserContext: vi.fn().mockResolvedValue({
              newPage: vi.fn().mockResolvedValue({
                setOfflineMode: vi.fn().mockResolvedValue(undefined),
                setJavaScriptEnabled: vi.fn().mockResolvedValue(undefined),
                setRequestInterception: vi.fn().mockResolvedValue(undefined),
                on: vi.fn(),
                setViewport: vi.fn().mockResolvedValue(undefined),
                setContent: vi.fn().mockResolvedValue(undefined),
                evaluate: vi
                  .fn()
                  .mockResolvedValueOnce(undefined)
                  .mockResolvedValueOnce({
                    width: 400,
                    height: 300,
                    images: 1,
                    missing: 1,
                    issues: [],
                    copy: "",
                  }),
                screenshot: vi.fn(),
                close: pageCloseMock,
              }),
              close: contextCloseMock,
            }),
          }),
      );

      await expect(
        withCreativeRenderer((renderer) =>
          renderer.render({
            width: 400,
            height: 300,
            html: '<img src="asset:missing.png">',
          }),
        ),
      ).rejects.toThrow(/Image missing/);
      expect(pageCloseMock).toHaveBeenCalledTimes(1);
      expect(contextCloseMock).toHaveBeenCalledTimes(1);
    });

    it("hands its signal to withBrowser, which bounds the wait and the session", async () => {
      withBrowserMock.mockImplementation(
        async (fn: (browser: unknown) => Promise<unknown>) => fn({}),
      );
      const controller = new AbortController();
      await withCreativeRenderer(async () => "done", {
        signal: controller.signal,
      });
      expect(withBrowserMock).toHaveBeenCalledWith(expect.any(Function), {
        signal: controller.signal,
      });
    });

    it("defers the local fallback as capacity while a settlement holds the heavy slot", async () => {
      const settlement = tryTakeHeavySlot();
      expect(settlement).not.toBeNull();
      try {
        await expect(
          withCreativeRenderer(async () => "done"),
        ).rejects.toBeInstanceOf(BrowserBusy);
        expect(withBrowserMock).not.toHaveBeenCalled();
      } finally {
        settlement?.release();
      }
    });

    it("holds the heavy slot for the whole local render, then frees it", async () => {
      let heldDuringWork: boolean | undefined;
      withBrowserMock.mockImplementation(
        async (fn: (browser: unknown) => Promise<unknown>) => fn({}),
      );
      await withCreativeRenderer(async () => {
        const other = tryTakeHeavySlot();
        heldDuringWork = other === null;
        other?.release();
        return "done";
      });
      expect(heldDuringWork).toBe(true);
      const after = tryTakeHeavySlot();
      expect(after).not.toBeNull();
      after?.release();
    });

    it("frees the heavy slot when the local render fails", async () => {
      withBrowserMock.mockRejectedValue(new Error("chromium failed"));
      await expect(withCreativeRenderer(async () => "done")).rejects.toThrow(
        "chromium failed",
      );
      const after = tryTakeHeavySlot();
      expect(after).not.toBeNull();
      after?.release();
    });

    it("keeps the heavy slot after an abort until the render's work ends", async () => {
      // withBrowser rejects at once on abort while the work (FFmpeg) runs on.
      let finishWork!: () => void;
      withBrowserMock.mockImplementation(
        async (fn: (browser: unknown) => Promise<unknown>) => {
          void fn({});
          throw new Error("aborted");
        },
      );
      await expect(
        withCreativeRenderer(
          () =>
            new Promise<void>((resolve) => {
              finishWork = resolve;
            }),
        ),
      ).rejects.toThrow("aborted");
      expect(tryTakeHeavySlot()).toBeNull();

      finishWork();
      await vi.waitFor(() => {
        const after = tryTakeHeavySlot();
        expect(after).not.toBeNull();
        after?.release();
      });
    });

    it("frees the heavy slot after the grace when aborted work never ends", async () => {
      vi.useFakeTimers();
      try {
        withBrowserMock.mockImplementation(
          async (fn: (browser: unknown) => Promise<unknown>) => {
            void fn({});
            throw new Error("aborted");
          },
        );
        await expect(
          withCreativeRenderer(() => new Promise<void>(() => undefined)),
        ).rejects.toThrow("aborted");
        vi.advanceTimersByTime(LATE_WORK_GRACE_MS - 1);
        expect(tryTakeHeavySlot()).toBeNull();
        vi.advanceTimersByTime(1);
        const after = tryTakeHeavySlot();
        expect(after).not.toBeNull();
        after?.release();
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps the sandbox path outside the heavy slot", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_creative_v1";
      sandboxCreateMock.mockResolvedValue({
        stop: vi.fn().mockResolvedValue(undefined),
      });
      const settlement = tryTakeHeavySlot();
      try {
        await expect(withCreativeRenderer(async () => "done")).resolves.toBe(
          "done",
        );
      } finally {
        settlement?.release();
      }
    });
  });
});
