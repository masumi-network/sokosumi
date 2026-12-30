import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  sandboxCreateMock,
  recordCoreWarningMock,
  captionFontsDirMock,
  envState,
} = vi.hoisted(() => ({
  sandboxCreateMock: vi.fn(),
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

vi.mock("@/lib/ffmpeg", () => ({
  CAPTION_FONT_FAMILY: "Montserrat",
  captionFontsDir: captionFontsDirMock,
}));

import {
  CREATIVE_CSP,
  CREATIVE_MAX_HTML_LENGTH,
  CreativeRendererUnavailable,
  CreativeRenderValidationError,
  embeddedInterFontRules,
  embeddedSerifFontRule,
  loadFallbackFontRule,
  mobilePreviewPng,
  SERIF_FONT_FAMILY,
  stitchContactSheet,
  tagCreativeAssetImages,
  validateCreativeHtml,
  withCreativeRenderer,
  withoutPageMeta,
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

    it("drops the page's own charset and viewport, and nothing that acts", () => {
      expect(
        withoutPageMeta(
          '<html><head><META charset="utf-8"><meta name="viewport" content="width=400"></head><div>hi</div></html>',
        ),
      ).toBe("<html><head></head><div>hi</div></html>");
      for (const html of [
        '<meta http-equiv="refresh" content="0;url=https://evil.test">',
        '<meta charset="utf-8" http-equiv="refresh" content="0">',
        "<scr<meta charset=utf-8>ipt>alert(1)</script>",
      ]) {
        expect(() =>
          validateCreativeHtml({
            width: 400,
            height: 300,
            html: withoutPageMeta(html),
          }),
        ).toThrow(CreativeRenderValidationError);
      }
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

  describe("fallback fonts", () => {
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

    it("embeds the bundled serif for every weight from 400 to 900", async () => {
      const css = await embeddedSerifFontRule();
      expect(css).toContain(`font-family:"${SERIF_FONT_FAMILY}"`);
      expect(css).toContain("font-weight:400 900");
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
          persistent: false,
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
      const files = writeFilesMock.mock.calls[0]?.[0] as {
        path: string;
        content: string | Buffer;
      }[];
      const spec = JSON.parse(
        String(
          files.find((file) => file.path === "/tmp/render-spec.json")?.content,
        ),
      ) as { prefix: string };
      expect(spec.prefix).toContain(`content="${CREATIVE_CSP}"`);
      expect(spec.prefix).toContain('font-family:"Inter",sans-serif');
      // The script is a string the sandbox runs: it must still parse, with
      // the capture measure inside it.
      const script = String(
        files.find((file) => file.path === "/tmp/render.mjs")?.content,
      );
      expect(script).toContain("function captureViews()");
      // A capture measure that throws leaves the captures unchecked.
      expect(script).toMatch(/captureViews[\s\S]*\.catch\(\(\) => \[\]\)/);
      const scriptPath = path.join(tmpdir(), `render-${randomUUID()}.mjs`);
      await writeFile(scriptPath, script);
      const check = spawnSync(process.execPath, ["--check", scriptPath]);
      await rm(scriptPath, { force: true });
      expect(check.stderr.toString()).toBe("");
      expect(check.status).toBe(0);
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

    it("lives as long as its job plus 30s, up to the platform's 45 min", async () => {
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

      // A sync's short video with 600 s left outlives its first render.
      await withCreativeRenderer(async () => "ok", {
        jobId: "long-run",
        timeoutMs: 600_000,
      });
      expect(sandboxCreateMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ timeout: 630_000 }),
      );

      await withCreativeRenderer(async () => "ok", {
        jobId: "endless-run",
        timeoutMs: 4 * 60 * 60_000,
      });
      expect(sandboxCreateMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ timeout: 45 * 60_000 }),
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

    it("never renders in Core without a configured sandbox snapshot", async () => {
      const work = vi.fn(async () => "never");
      await expect(withCreativeRenderer(work)).rejects.toBeInstanceOf(
        CreativeRendererUnavailable,
      );
      expect(work).not.toHaveBeenCalled();
      expect(sandboxCreateMock).not.toHaveBeenCalled();
    });

    it("fails as unavailable, never rendering in Core, when Sandbox.create fails", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_broken";
      sandboxCreateMock.mockRejectedValue(new Error("sandbox unavailable"));
      const work = vi.fn(async () => "never");

      const failure = await withCreativeRenderer(work, {
        jobId: "job-down",
      }).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(CreativeRendererUnavailable);
      expect((failure as Error).cause).toEqual(
        new Error("sandbox unavailable"),
      );
      expect(work).not.toHaveBeenCalled();
      expect(recordCoreWarningMock).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "cmo_creative_renderer" }),
        expect.objectContaining({
          message: "Creative sandbox creation failed; the job waits for it",
        }),
        expect.objectContaining({ jobId: "job-down" }),
      );
    });

    it("retries a region-mismatched snapshot in its own region before giving up", async () => {
      envState.CMO_CREATIVE_RENDER_SNAPSHOT_ID = "snap_us";
      const stopMock = vi.fn().mockResolvedValue(undefined);
      sandboxCreateMock
        .mockRejectedValueOnce(
          Object.assign(new Error("mismatch"), {
            code: "snapshot_region_mismatch",
          }),
        )
        .mockResolvedValueOnce({ stop: stopMock });

      await expect(withCreativeRenderer(async () => "done")).resolves.toBe(
        "done",
      );
      expect(sandboxCreateMock).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ region: "fra1" }),
      );
      expect(sandboxCreateMock.mock.calls[1]?.[0]).not.toHaveProperty("region");
      expect(stopMock).toHaveBeenCalledTimes(1);

      sandboxCreateMock.mockRejectedValue(
        Object.assign(new Error("mismatch"), {
          code: "snapshot_region_mismatch",
        }),
      );
      await expect(
        withCreativeRenderer(async () => "never"),
      ).rejects.toBeInstanceOf(CreativeRendererUnavailable);
    });
  });
});
