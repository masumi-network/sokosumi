import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  type AuditCaptureView,
  type AuditDomFacts,
  auditPieceCopy,
  auditRenderedFrame,
  blockingFindings,
  bottomBandUniformShare,
  captureCutProblem,
  captureFrameBand,
  claimedNumbers,
  logoContrastRatio,
  memeCaptionOverlap,
  ungroundedNumbers,
  unmatchedTerms,
} from "./creative-mechanical-audit";

const WIDTH = 400;
const HEIGHT = 500;

/** A flat frame with rectangles painted on it. */
async function frame(
  background: string,
  rects: { x: number; y: number; w: number; h: number; fill: string }[] = [],
): Promise<Buffer> {
  const shapes = rects
    .map(
      (rect) =>
        `<rect x="${rect.x}" y="${rect.y}" width="${rect.w}" height="${rect.h}" fill="${rect.fill}"/>`,
    )
    .join("");
  return await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><rect width="100%" height="100%" fill="${background}"/>${shapes}</svg>`,
    ),
  )
    .png()
    .toBuffer();
}

const dom = (facts: Partial<AuditDomFacts> = {}): AuditDomFacts => ({
  width: WIDTH,
  missing: 0,
  issues: [],
  logoRects: [],
  textSizes: [],
  visibleText: "",
  ...facts,
});

const LOGO = { x: 40, y: 40, width: 120, height: 40 };
const logoInk = (fill: string) => [{ x: 50, y: 48, w: 100, h: 24, fill }];
const BUSY_BOTTOM = [
  { x: 0, y: 320, w: 200, h: 140, fill: "#c2410c" },
  { x: 200, y: 320, w: 200, h: 70, fill: "#1d4ed8" },
];

describe("creative mechanical audit", () => {
  it("measures a green-on-green logo as unreadable and a white one as fine", async () => {
    const weak = await frame("#0b7a3b", logoInk("#0e8a44"));
    const strong = await frame("#0b7a3b", logoInk("#ffffff"));
    expect(await logoContrastRatio(weak, LOGO)).toBeLessThan(3);
    expect(await logoContrastRatio(strong, LOGO)).toBeGreaterThan(3);
    // A logo with no ink that differs from its background is invisible.
    expect(await logoContrastRatio(await frame("#0b7a3b"), LOGO)).toBe(1);
  });

  it("flags a flat lower third and passes one that carries content", async () => {
    expect(
      await bottomBandUniformShare(await frame("#ffffff")),
    ).toBeGreaterThan(0.85);
    expect(
      await bottomBandUniformShare(await frame("#ffffff", BUSY_BOTTOM)),
    ).toBeLessThan(0.85);
  });

  it("normalizes claimed numbers and skips step numbers and years", () => {
    expect([
      ...claimedNumbers("130,000 NFTs, 130k, 42% and $9").keys(),
    ]).toEqual(["count:130000", "%:42", "$:9"]);
    expect(claimedNumbers("Step 3 of 5 in 2026").size).toBe(0);
    expect(
      ungroundedNumbers("130,000 NFTs sold", ["We sold 130k NFTs"]),
    ).toEqual([]);
    expect(ungroundedNumbers("130,000 NFTs sold", ["No code needed"])).toEqual([
      "130,000",
    ]);
  });

  it("reads no claim from a number inside a word, a time, an ordinal or a date", () => {
    for (const text of [
      "B2B teams on v2.0",
      "Support 24/7",
      "Live on March 15",
      "Our 20th release, the 20,000th order",
      "Doors open at 9:30",
      "Ends 15 Dec, 14.12.2026 or 2026-12-14",
      "March 15, 2026",
    ]) {
      expect([...claimedNumbers(text).values()], text).toEqual([]);
    }
    // The real claims beside them are still read.
    expect([
      ...claimedNumbers("B2B: 40% more by March 15,000 users, $2B").keys(),
    ]).toEqual(["%:40", "count:15000", "$:2000000000"]);
  });

  it("grounds a number only in a source of the same unit", () => {
    const sources = ["We serve 40 customers"];
    expect(ungroundedNumbers("40 customers", sources)).toEqual([]);
    expect(ungroundedNumbers("40% faster", sources)).toEqual(["40%"]);
    expect(ungroundedNumbers("From $40", sources)).toEqual(["$40"]);
    expect(ungroundedNumbers("40x the reach", sources)).toEqual(["40x"]);
    expect(ungroundedNumbers("40 percent", ["Up 40%"])).toEqual([]);
  });

  it("reads a logo on a compact pill against the pill, not the page behind it", async () => {
    // A dark logo on a white pill that sits on a dark page.
    const png = await frame("#101010", [
      { x: 36, y: 36, w: 128, h: 48, fill: "#ffffff" },
      ...logoInk("#101010"),
    ]);
    expect(await logoContrastRatio(png, LOGO)).toBeGreaterThan(3);
  });

  it("finds a product term the copy never uses in those words", () => {
    expect(
      unmatchedTerms("Powered by Google AI", ["AI Max does the work"]),
    ).toEqual(["Google AI"]);
    expect(unmatchedTerms("Meet AI Max", ["AI Max does the work"])).toEqual([]);
    expect(unmatchedTerms("Ship Faster Today", ["nothing"])).toEqual([]);
  });

  it("scores a caption that repeats the meme text at or above the gate", () => {
    expect(
      memeCaptionOverlap(
        ["When the build passes", "on a Friday"],
        "When the build passes on a Friday.",
      ),
    ).toBe(1);
    expect(
      memeCaptionOverlap(
        ["When the build passes", "on a Friday"],
        "Our release checklist exists for exactly this reason.",
      ),
    ).toBeLessThan(0.55);
  });

  it("refuses copy with an invented number, slop, an over-long caption or a repeated meme", () => {
    const codes = (
      copy: Parameters<typeof auditPieceCopy>[0]["copy"],
      mode = "still" as const,
    ) =>
      auditPieceCopy({
        mode,
        copy,
        verifiedFacts: ["We sold 130,000 NFTs"],
        captionLimit: 60,
      }).map((finding) => finding.code);
    expect(codes({ caption: "We sold 130,000 NFTs with no code." })).toEqual(
      [],
    );
    expect(codes({ caption: "We sold 250,000 NFTs." })).toEqual([
      "ungrounded_number",
    ]);
    expect(codes({ caption: "A game-changing launch — really." })).toEqual([
      "copy_slop",
      "copy_slop",
    ]);
    expect(codes({ caption: "x".repeat(61) })).toEqual(["caption_too_long"]);
    expect(
      auditPieceCopy({
        mode: "meme",
        copy: {
          caption: "When the build passes on a Friday",
          memeTopText: "When the build passes on a Friday",
        },
        verifiedFacts: [],
      }).map((finding) => finding.code),
    ).toEqual(["meme_caption_overlap"]);
  });

  it("audits a rendered frame: p0 for broken images, weak logos and ungrounded numbers, warnings for the rest", async () => {
    const png = await frame("#0b7a3b", logoInk("#0e8a44"));
    const findings = await auditRenderedFrame({
      png,
      dom: dom({
        missing: 1,
        logoRects: [LOGO],
        textSizes: [
          { text: "tiny label", px: 20 },
          {
            text: "A long body sentence that people must be able to read",
            px: 12,
          },
        ],
        visibleText: "130,000 NFTs sold with Google AI",
      }),
      copy: { caption: "AI Max needs no code." },
      verifiedFacts: [],
      slide: 3,
    });
    const bySeverity = (severity: "p0" | "warn") =>
      findings
        .filter((finding) => finding.severity === severity)
        .map((finding) => finding.code);
    expect(bySeverity("p0")).toEqual([
      "broken_image",
      "logo_contrast",
      "ungrounded_number",
    ]);
    expect(bySeverity("warn")).toEqual([
      "mobile_font",
      "dead_bottom",
      "term_mismatch",
    ]);
    expect(findings.every((finding) => finding.slide === 3)).toBe(true);
    expect(blockingFindings(findings)).toHaveLength(3);
    expect(
      findings.find((finding) => finding.code === "logo_contrast")?.message,
    ).toContain("asset:logo-light.png");
  });

  it("passes a clean frame whose number stands in the caption", async () => {
    const png = await frame("#101010", [...logoInk("#ffffff"), ...BUSY_BOTTOM]);
    expect(
      await auditRenderedFrame({
        png,
        dom: dom({
          logoRects: [LOGO],
          textSizes: [{ text: "130,000", px: 160 }],
          visibleText: "130,000 NFTs sold",
        }),
        copy: { caption: "130,000 NFTs sold, no code needed." },
        verifiedFacts: [],
      }),
    ).toEqual([]);
  });

  it("blocks frames with clipped text issues as p0 and warns when required logo is missing", async () => {
    const png = await frame("#101010", BUSY_BOTTOM);
    const findings = await auditRenderedFrame({
      png,
      dom: dom({
        issues: [
          "Outside frame: Lead...",
          "Tight frame margin: The whole book",
        ],
        logoRects: [],
        textSizes: [{ text: "Lead...", px: 120 }],
        visibleText: "Lead",
      }),
      copy: { caption: "Lead with real proof." },
      verifiedFacts: [],
      requireLogo: true,
    });
    expect(findings.filter((f) => f.code === "outside_frame")).toHaveLength(2);
    expect(
      findings
        .filter((f) => f.code === "outside_frame")
        .every((f) => f.severity === "p0"),
    ).toBe(true);
    expect(findings.find((f) => f.code === "missing_logo")?.severity).toBe(
      "warn",
    );
  });
});

describe("site capture checks", () => {
  const view = (facts: Partial<AuditCaptureView> = {}): AuditCaptureView => ({
    name: "site-1.png",
    naturalWidth: 1440,
    naturalHeight: 640,
    shownWidth: 1,
    shownHeight: 1,
    cutTop: 0,
    visible: { x: 20, y: 100, width: 360, height: 160 },
    frame: null,
    ...facts,
  });

  const audit = async (
    captured: AuditCaptureView,
    options: { png?: Buffer; lastRender?: boolean } = {},
  ) =>
    (
      await auditRenderedFrame({
        png: options.png ?? (await frame("#ffffff")),
        dom: dom({ captures: [captured] }),
        copy: null,
        verifiedFacts: [],
        ...(options.lastRender ? { lastRender: true } : {}),
      })
    )
      .filter((finding) => finding.code.startsWith("capture_"))
      .map((finding) => `${finding.code}:${finding.severity}`);

  it("flags a capture cut at the sides or the bottom", () => {
    expect(captureCutProblem(view())).toBeNull();
    expect(captureCutProblem(view({ shownWidth: 0.51 }))?.message).toContain(
      "51% of its width",
    );
    expect(captureCutProblem(view({ shownHeight: 0.6 }))?.message).toContain(
      "60% of its height",
    );
  });

  it("blocks a cut capture on renders one and two, and only warns on the last", async () => {
    const cut = view({ shownWidth: 0.51 });
    expect(await audit(cut)).toEqual(["capture_cut:p0"]);
    expect(await audit(cut, { lastRender: true })).toEqual([
      "capture_cut:warn",
    ]);
  });

  it("lets a long page show from its top, and only warns when it starts lower", async () => {
    const long = { naturalWidth: 1440, naturalHeight: 4000, shownHeight: 0.3 };
    expect(captureCutProblem(view(long))).toBeNull();
    const centred = captureCutProblem(view({ ...long, cutTop: 0.2 }));
    expect(centred?.message).toContain("object-position:top");
    expect(centred?.blocking).toBe(false);
    expect(await audit(view({ ...long, cutTop: 0.2 }))).toEqual([
      "capture_cut:warn",
    ]);
  });

  it("judges no capture it could not place or the layout marked as a close-up", () => {
    expect(
      captureCutProblem(view({ shownWidth: 0.4, exact: false })),
    ).toBeNull();
    expect(
      captureCutProblem(view({ shownWidth: 0.4, detail: true })),
    ).toBeNull();
  });

  it("warns, never blocks, on an empty band in the capture's box", async () => {
    const png = await frame("#ffffff", [
      { x: 0, y: 100, w: 400, h: 340, fill: "#151a22" },
      { x: 20, y: 100, w: 360, h: 160, fill: "#3b82f6" },
    ]);
    const boxed = view({ frame: { x: 0, y: 100, width: 400, height: 340 } });
    expect(await captureFrameBand(png, boxed)).toBe(180);
    expect(await captureFrameBand(png, view())).toBe(0);
    expect(await audit(boxed, { png })).toEqual(["capture_frame_band:warn"]);
  });

  it("fails open when a measured capture is malformed", async () => {
    const broken = {
      ...view({ frame: { x: 0, y: 0, width: 10, height: 10 } }),
      visible: undefined,
    } as unknown as AuditCaptureView;
    expect(await audit(broken)).toEqual([]);
  });
});
