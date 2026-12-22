import { existsSync } from "node:fs";
import { type Browser, launch } from "puppeteer-core";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CAPTURE_VIEWS_FN,
  type CreativeCaptureView,
} from "./creative-harness-renderer";
import { auditRenderedFrame } from "./creative-mechanical-audit";
import { buildSiteCaptureBeatHtml } from "./short-video-harness-renderer";

/** A Chrome on this machine: GitHub's Ubuntu runners have one. */
const CHROME = [
  process.env.CHROMIUM_EXECUTABLE_PATH,
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((candidate) => candidate && existsSync(candidate));

/** A wide desktop section, the shape of Odrivyn's "How Odrivyn works" capture. */
const CAPTURE = { width: 1440, height: 640 };

let browser: Browser | undefined;
let captureUri = "";
let phoneUri = "";

async function pngUri(width: number, height: number): Promise<string> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#ffffff"/><rect x="${width * 0.1}" y="${height * 0.3}" width="${width * 0.36}" height="${height * 0.09}" fill="#111827"/><rect x="${width * 0.6}" y="${height * 0.12}" width="${width * 0.26}" height="${height * 0.75}" fill="#c9c4bc"/></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

async function draw(
  html: string,
  width: number,
  height: number,
): Promise<{ views: CreativeCaptureView[]; findings: string[] }> {
  const page = await browser!.newPage();
  try {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.setContent(
      `<!DOCTYPE html><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden}</style>${html
        .replaceAll(
          'src="asset:site-1.png"',
          `data-creative-asset="site-1.png" src="${captureUri}"`,
        )
        .replaceAll(
          'src="asset:mobile-site-1.png"',
          `data-creative-asset="mobile-site-1.png" src="${phoneUri}"`,
        )}`,
      { waitUntil: "load" },
    );
    const views = (await page.evaluate(
      `(${CAPTURE_VIEWS_FN})()`,
    )) as CreativeCaptureView[];
    const png = (await page.screenshot({ type: "png" })) as Uint8Array;
    const findings = await auditRenderedFrame({
      png,
      dom: {
        width,
        missing: 0,
        issues: [],
        logoRects: [],
        textSizes: [],
        visibleText: "",
        captures: views,
      },
      copy: null,
      verifiedFacts: [],
    });
    return {
      views,
      findings: findings
        .filter((finding) => finding.code.startsWith("capture_"))
        .map((finding) => `${finding.code}:${finding.severity}`),
    };
  } finally {
    await page.close();
  }
}

describe.runIf(Boolean(CHROME))("site captures drawn by Chromium", () => {
  beforeAll(async () => {
    browser = await launch({
      executablePath: CHROME,
      headless: true,
      timeout: 60_000,
    });
    captureUri = await pngUri(CAPTURE.width, CAPTURE.height);
    phoneUri = await pngUri(390, 1600);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  it("shows a wide capture whole on a reel's site capture card", async () => {
    const { views, findings } = await draw(
      buildSiteCaptureBeatHtml({
        siteAsset: "site-1.png",
        capture: CAPTURE,
        kicker: "How it works",
        headline: "Answers from your own files, live",
        subline: "Only you can see the window.",
        accent: "#F97316",
        logoAsset: null,
      }),
      1080,
      1920,
    );
    expect(views).toHaveLength(1);
    expect(views[0]!.shownWidth).toBeCloseTo(1, 2);
    expect(views[0]!.shownHeight).toBeCloseTo(1, 2);
    expect(findings).toEqual([]);
  });

  // Odrivyn's still, Dec 2026: the capture zoomed in a short window, cut on
  // the left, above an empty dark band in a box sized for a taller picture.
  it("blocks a zoomed capture cut on the left", async () => {
    const { findings } = await draw(
      `<div style="width:1080px;height:1350px;background:#fff;padding-top:477px">
        <div style="height:673px;background:#151A22;position:relative">
          <div style="height:383px;overflow:hidden"><img src="asset:site-1.png" style="display:block;width:2100px;margin-left:-370px" alt=""></div>
          <div style="position:absolute;left:70px;bottom:56px;color:#fff;font-size:38px">Product demo</div>
        </div>
      </div>`,
      1080,
      1350,
    );
    expect(findings).toEqual(["capture_cut:p0"]);
  });

  // The reel card before this fix: object-fit cover in a 780x740 box.
  it("blocks object-fit cover in a box of another shape", async () => {
    const { findings } = await draw(
      `<div style="padding:200px 120px"><img src="asset:site-1.png" style="display:block;width:780px;height:740px;object-fit:cover;object-position:top center" alt=""></div>`,
      1080,
      1920,
    );
    expect(findings).toEqual(["capture_cut:p0"]);
  });

  it("warns on an edged bezel sized for a taller picture", async () => {
    const { findings } = await draw(
      `<div style="padding:200px 120px"><div style="height:900px;background:#141822;border:2px solid #3a3f4b"><img src="asset:site-1.png" style="display:block;width:100%;height:auto" alt=""></div></div>`,
      1080,
      1920,
    );
    expect(findings).toEqual(["capture_frame_band:warn"]);
  });

  it("passes a whole capture in a bezel that hugs it", async () => {
    const { findings } = await draw(
      `<div style="padding:400px 40px"><div style="padding:16px;background:#f3f4f6;border-radius:24px"><img src="asset:site-1.png" style="display:block;width:100%;height:auto" alt=""></div></div>`,
      1080,
      1350,
    );
    expect(findings).toEqual([]);
  });

  it("passes a tinted split panel and a coloured section with a distant footer", async () => {
    const split = await draw(
      `<div style="display:flex;height:1350px"><div style="width:540px;padding:80px 50px;background:#1e1b4b;color:#fff;font-size:60px">Check the source before you reply</div><div style="width:540px;background:#fde68a;padding:420px 30px 0"><img src="asset:site-1.png" style="display:block;width:100%;height:auto" alt=""></div></div>`,
      1080,
      1350,
    );
    const section = await draw(
      `<div style="height:1350px;padding-top:200px"><div style="height:1100px;background:#eef2ff;padding:40px"><img src="asset:site-1.png" style="display:block;width:100%;height:auto" alt=""></div></div>`,
      1080,
      1350,
    );
    expect(split.findings).toEqual([]);
    expect(section.findings).toEqual([]);
  });

  it("passes a phone page anchored at the top of a phone screen, and only warns when centred", async () => {
    const screen = (position: string) =>
      `<div style="padding:200px 340px"><div style="width:400px;height:820px;border-radius:48px;overflow:hidden;border:10px solid #111"><img src="asset:mobile-site-1.png" style="display:block;width:100%;height:100%;object-fit:cover;object-position:${position}" alt=""></div></div>`;
    expect((await draw(screen("top"), 1080, 1350)).findings).toEqual([]);
    expect((await draw(screen("center"), 1080, 1350)).findings).toEqual([
      "capture_cut:warn",
    ]);
  });

  it("does not judge a calc() position or a marked close-up", async () => {
    const calc = await draw(
      `<img src="asset:site-1.png" style="display:block;width:780px;height:740px;object-fit:cover;object-position:calc(50% + 20px) 0%" alt="">`,
      1080,
      1350,
    );
    const detail = await draw(
      `<div style="width:600px;height:400px;overflow:hidden"><img src="asset:site-1.png" data-crop="detail" style="display:block;width:2000px" alt=""></div>`,
      1080,
      1350,
    );
    expect(calc.findings).toEqual([]);
    expect(detail.findings).toEqual([]);
  });
});
