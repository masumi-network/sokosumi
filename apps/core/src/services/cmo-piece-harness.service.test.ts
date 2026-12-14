import { createHash } from "node:crypto";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CreativeRenderer,
  CreativeRenderOutput,
} from "@/lib/image-studio/creative-harness-renderer";

const {
  doGenerateMock,
  generateImageMock,
  aiGatewayImageMock,
  sokoBotModelRequestMock,
  envState,
} = vi.hoisted(() => ({
  doGenerateMock: vi.fn(),
  generateImageMock: vi.fn(),
  aiGatewayImageMock: vi.fn(),
  sokoBotModelRequestMock: vi.fn(),
  envState: {
    CMO_CREATIVE_HARNESS_MAX_USD: 0.25,
    CMO_CREATIVE_HARNESS_ENABLED: false,
    CMO_PIECE_HARNESS_MODE: undefined as string | undefined,
  },
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, generateImage: generateImageMock };
});

vi.mock("@/config/env", () => ({ getEnv: () => envState }));

vi.mock("@/lib/ai-gateway-purpose", () => ({
  aiGateway: () => ({ image: aiGatewayImageMock }),
}));

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: sokoBotModelRequestMock,
}));

import { CREATIVE_HARNESS_MODEL_ID } from "./cmo-creative-harness.service";
import {
  cmoPieceHarnessMode,
  PHOTO_NEGATIVE_SUFFIX,
  PIECE_HARNESS_INSTRUCTIONS,
  PIECE_HARNESS_PRESCREEN_MODEL_ID,
  runPieceHarness,
} from "./cmo-piece-harness.service";

const WIDTH = 400;
const HEIGHT = 500;

/** A frame whose lower third carries content, so only the test's fault shows. */
async function makeFrame(fill: string): Promise<Buffer> {
  return await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><rect width="100%" height="100%" fill="${fill}"/><rect y="320" width="200" height="140" fill="#c2410c"/><rect x="200" y="320" width="200" height="70" fill="#1d4ed8"/></svg>`,
    ),
  )
    .png()
    .toBuffer();
}

function rendered(png: Buffer, visibleText: string): CreativeRenderOutput {
  return {
    png,
    hash: createHash("sha256").update(png).digest("hex"),
    metrics: {
      width: WIDTH,
      height: HEIGHT,
      images: 0,
      missing: 0,
      issues: [],
      copy: visibleText,
      logoRects: [],
      textSizes: [{ text: visibleText, px: 64 }],
      minMobileFontPx: 60,
      visibleText,
    },
  };
}

const usage = {
  inputTokens: { total: 1200, noCache: 1000, cacheRead: 200, cacheWrite: 0 },
  outputTokens: { total: 400, text: 400, reasoning: 0 },
};

function toolCall(toolName: string, input: Record<string, unknown>) {
  return {
    content: [
      {
        type: "tool-call" as const,
        toolCallId: `call-${toolName}-${Math.random().toString(36).slice(2, 8)}`,
        toolName,
        input: JSON.stringify(input),
      },
    ],
    finishReason: { unified: "tool-calls" as const, raw: "tool_calls" },
    usage,
    warnings: [],
    providerMetadata: { gateway: { cost: "0.002" } },
  };
}

function textAnswer(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    finishReason: { unified: "stop" as const, raw: "stop" },
    usage,
    warnings: [],
    providerMetadata: { gateway: { cost: "0.0005" } },
  };
}

interface RecordedStep {
  toolNames: string[];
  text: string;
  labels: string[];
}

/** Plays the scripted model answers and records what each step was given. */
function script(answers: unknown[]): RecordedStep[] {
  const steps: RecordedStep[] = [];
  let at = 0;
  doGenerateMock.mockImplementation(
    async (options: {
      tools?: Array<{ name: string }>;
      prompt: Array<{
        role: string;
        content: Array<{ type: string; text?: string }> | string;
      }>;
    }) => {
      const user = options.prompt.findLast(
        (message) => message.role === "user",
      );
      const parts = Array.isArray(user?.content) ? user.content : [];
      const texts = parts
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "");
      steps.push({
        toolNames: (options.tools ?? []).map((tool) => tool.name),
        text: texts[0] ?? "",
        labels: texts.slice(1),
      });
      const answer = answers[at];
      at += 1;
      if (!answer) throw new Error(`No scripted answer for step ${at}`);
      return answer;
    },
  );
  return steps;
}

const FACTS = ["Creators sold 130,000 NFTs with no code."];
const COPY = {
  caption: "Creators sold 130,000 NFTs here without writing code.",
  headline: "130,000 NFTs, no code",
};

function renderer(overrides: Partial<CreativeRenderer> = {}): CreativeRenderer {
  return {
    backend: "browser",
    render: vi.fn(),
    renderBatch: vi.fn(),
    ...overrides,
  };
}

describe("cmo-piece-harness.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.CMO_CREATIVE_HARNESS_ENABLED = false;
    envState.CMO_PIECE_HARNESS_MODE = undefined;
    aiGatewayImageMock.mockReturnValue("mock-muse-model");
    sokoBotModelRequestMock.mockImplementation(
      ({ model }: { model: string }) => ({
        model: {
          specificationVersion: "v3",
          provider: "mock-gateway",
          modelId: model,
          supportedUrls: {},
          doGenerate: doGenerateMock,
          doStream: vi.fn(),
        },
        maxRetries: 0,
        providerOptions: { gateway: { zeroDataRetention: true } },
      }),
    );
  });

  it("resolves the mode from the new flag, falling back to the old one", () => {
    expect(cmoPieceHarnessMode()).toBe("off");
    envState.CMO_CREATIVE_HARNESS_ENABLED = true;
    expect(cmoPieceHarnessMode()).toBe("stills_and_decks");
    envState.CMO_PIECE_HARNESS_MODE = "flagship";
    expect(cmoPieceHarnessMode()).toBe("flagship");
    envState.CMO_PIECE_HARNESS_MODE = "off";
    expect(cmoPieceHarnessMode()).toBe("off");
  });

  it("keeps the prompt free of em dashes", () => {
    expect(PIECE_HARNESS_INSTRUCTIONS).not.toMatch(/[—–]/);
    expect(PHOTO_NEGATIVE_SUFFIX).not.toMatch(/[—–]/);
  });

  it("writes copy first, designs two options, and refuses to finalize a render with an ungrounded number", async () => {
    const optionA = await makeFrame("#101010");
    const optionB = await makeFrame("#f4f4f4");
    const render = vi
      .fn()
      .mockResolvedValueOnce(rendered(optionA, "130,000 NFTs, no code"))
      .mockResolvedValueOnce(rendered(optionB, "250,000 NFTs sold"));
    const steps = script([
      toolCall("draft_copy", { caption: "Creators sold 250,000 NFTs." }),
      toolCall("draft_copy", COPY),
      toolCall("render_html", {
        name: "a.png",
        archetype: "metric_data_poster",
        html: "<div>A</div>",
        review: "Hero numeral",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      toolCall("render_html", {
        name: "b.png",
        archetype: "swiss_editorial_poster",
        html: "<div>B</div>",
        review: "Typographic take",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
      toolCall("finalize_piece", {
        render: "b.png",
        rationale: "Bolder",
        review: "Reads well",
      }),
      toolCall("finalize_piece", {
        render: "a.png",
        rationale: "Grounded number",
        review: "Caption and numeral agree",
      }),
    ]);

    const result = await runPieceHarness({
      mode: "still",
      brief: "Show how many NFTs creators sold without code",
      channel: "x",
      width: WIDTH,
      height: HEIGHT,
      seedCopy: { caption: "Creators sold 130,000 NFTs." },
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({ render }),
    });

    expect(sokoBotModelRequestMock).toHaveBeenCalledWith({
      role: "agent",
      model: CREATIVE_HARNESS_MODEL_ID,
      purpose: "cmo",
    });
    // Copy comes first, and a refused draft leaves only draft_copy available.
    expect(steps[0]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[1]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[1]?.text).toContain("250,000");
    expect(steps[2]?.toolNames).toEqual(["render_html"]);
    expect(steps[2]?.text).toContain("Archetype 1: Metric data poster");
    expect(steps[3]?.toolNames).toEqual(["inspect_visual"]);
    // Option B is mandatory, with Option A and its phone preview attached.
    expect(steps[4]?.toolNames).toEqual(["draft_copy", "render_html"]);
    expect(steps[4]?.labels).toEqual([
      "Option A: a.png",
      "375px phone preview of a.png",
    ]);
    expect(steps[6]?.toolNames).toEqual([
      "draft_copy",
      "render_html",
      "finalize_piece",
    ]);
    expect(steps[6]?.text).toContain("250,000");
    // The refused finalize names the ungrounded number.
    expect(steps[7]?.text).toContain("Not final yet");

    expect(result.copy).toMatchObject(COPY);
    expect(result.archetypeUsed).toBe("metric_data_poster");
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0]?.png.equals(optionA)).toBe(true);
    expect(result.renders).toBe(2);
    expect(result.manifest.copyDrafts).toBe(2);
    expect(result.manifest.offeredArchetypes).toEqual([
      "metric_data_poster",
      "swiss_editorial_poster",
    ]);
    expect(result.settledUsd).toBeCloseTo(0.016, 5);
  });

  it("refuses a meme caption that repeats the text printed in the image", async () => {
    const frame = await makeFrame("#ffffff");
    const render = vi
      .fn()
      .mockResolvedValue(
        rendered(frame, "When the mint works on the first try"),
      );
    const steps = script([
      toolCall("draft_copy", {
        caption: "When the mint works on the first try",
        memeTopText: "When the mint works on the first try",
      }),
      toolCall("draft_copy", {
        caption: "Nobody on the team trusts it yet.",
        memeTopText: "When the mint works on the first try",
      }),
      toolCall("render_html", {
        name: "a.png",
        archetype: "meme_framing",
        html: "<div>A</div>",
        review: "Top bar",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      toolCall("render_html", {
        name: "b.png",
        archetype: "meme_framing",
        html: "<div>B</div>",
        review: "Two panel",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
      toolCall("finalize_piece", {
        render: "b.png",
        rationale: "Lands faster",
        review: "Caption riffs on the image",
      }),
    ]);

    const result = await runPieceHarness({
      mode: "meme",
      brief: "A relatable minting joke",
      channel: "linkedin",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: [],
      allowPhoto: false,
      renderer: renderer({ render }),
    });

    expect(steps[1]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[1]?.text).toContain("repeats the text printed in the meme");
    expect(result.archetypeUsed).toBe("meme_framing");
    expect(result.copy.caption).toBe("Nobody on the team trusts it yet.");
    expect(result.copy.memeTopText).toBe(
      "When the mint works on the first try",
    );
  });

  it("renders a carousel in one batch, repairs one slide, and returns every slide in order", async () => {
    const slides = await Promise.all(
      ["#111111", "#222222", "#333333", "#444444"].map(makeFrame),
    );
    const renderBatch = vi
      .fn()
      .mockResolvedValueOnce([
        rendered(slides[0]!, "Sell NFTs without code"),
        rendered(slides[1]!, "250,000 sold"),
        rendered(slides[2]!, "Start today"),
      ])
      .mockResolvedValueOnce([rendered(slides[3]!, "130,000 sold")]);
    const deck = [1, 2, 3].map((index) => ({
      index,
      html: `<div>Slide ${index}</div>`,
    }));
    const steps = script([
      toolCall("draft_copy", {
        ...COPY,
        slideCopy: ["Sell NFTs without code", "130,000 sold", "Start today"],
      }),
      toolCall("render_carousel_slides", { slides: deck, review: "Arc" }),
      toolCall("inspect_visual", { render: "deck-1.png" }),
      toolCall("render_carousel_slides", {
        slides: [{ index: 2, html: "<div>Slide 2 fixed</div>" }],
        review: "Use the caption's number",
      }),
      toolCall("inspect_visual", { render: "deck-2.png" }),
      toolCall("finalize_piece", {
        render: "deck-2.png",
        rationale: "One proof per slide",
        review: "Slide 2 now matches the caption",
      }),
    ]);

    const result = await runPieceHarness({
      mode: "carousel",
      slideCount: 3,
      brief: "Explain selling NFTs without code",
      channel: "instagram",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({ renderBatch }),
    });

    expect(renderBatch).toHaveBeenCalledTimes(2);
    expect(renderBatch.mock.calls[0]?.[0]).toHaveLength(3);
    expect(renderBatch.mock.calls[1]?.[0]).toHaveLength(1);
    expect(steps[1]?.toolNames).toEqual(["render_carousel_slides"]);
    // The first call has room for every slide, a repair for the flagged ones.
    expect(doGenerateMock.mock.calls[1]?.[0].maxOutputTokens).toBe(5_100);
    expect(doGenerateMock.mock.calls[3]?.[0].maxOutputTokens).toBe(3_600);
    // The first audit names the slide with the invented number.
    expect(steps[2]?.text).toContain("Slide 2: The visual shows 250,000");
    expect(steps[3]?.labels).toEqual([
      "Contact sheet: deck-1.png",
      "375px phone preview of deck-1.png (its smallest-type slide)",
    ]);
    expect(result.archetypeUsed).toBe("carousel_story_arc");
    expect(result.frames.map((frame) => frame.png)).toEqual([
      slides[0],
      slides[3],
      slides[2],
    ]);
    expect(result.frames[1]?.html).toBe("<div>Slide 2 fixed</div>");
    expect(result.copy.slideCopy).toHaveLength(3);
  });

  it("appends the wordless suffix to a photo prompt and drops a photo the pre-screen refuses", async () => {
    const photo = await makeFrame("#996633");
    generateImageMock.mockResolvedValue({
      image: { uint8Array: new Uint8Array(photo) },
      providerMetadata: { gateway: { cost: "0.03" } },
    });
    const frame = await makeFrame("#101010");
    const render = vi.fn().mockResolvedValue(rendered(frame, "No code"));
    const steps = script([
      toolCall("draft_copy", { caption: "You need no code to start." }),
      toolCall("generate_image", {
        filename: "founder.png",
        prompt: "A founder at a desk, soft window light",
        aspectRatio: "4:5",
      }),
      textAnswer({ ok: false, reason: "A code printout lies on the desk." }),
      toolCall("render_html", {
        name: "a.png",
        archetype: "swiss_editorial_poster",
        html: "<div>A</div>",
        review: "Type only",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      toolCall("render_html", {
        name: "b.png",
        archetype: "editorial_photo_scrim",
        html: "<div>B</div>",
        review: "Second take",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
      toolCall("finalize_piece", {
        render: "a.png",
        rationale: "Clean",
        review: "No photo needed",
      }),
    ]);

    const result = await runPieceHarness({
      mode: "still",
      brief: "A founder who needs no code",
      channel: "linkedin",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: [],
      renderer: renderer({ render }),
    });

    expect(generateImageMock.mock.calls[0]?.[0].prompt).toBe(
      `A founder at a desk, soft window light\n\n${PHOTO_NEGATIVE_SUFFIX}`,
    );
    expect(sokoBotModelRequestMock).toHaveBeenCalledWith({
      role: "judge",
      model: PIECE_HARNESS_PRESCREEN_MODEL_ID,
      purpose: "cmo",
    });
    expect(steps[1]?.toolNames).toEqual(["generate_image", "render_html"]);
    // The render after the refusal sees the reason and no registered photo.
    const afterRefusal = steps[3];
    expect(afterRefusal?.text).toContain("A code printout lies on the desk.");
    expect(afterRefusal?.text).not.toContain("asset:founder.png");
    expect(afterRefusal?.labels).toEqual([]);
    expect(result.usedPhoto).toBe(false);
    expect(render.mock.calls[0]?.[0].assets).toEqual({});
  });

  it("stops as soon as the last render is inspected and no render can be finalized", async () => {
    const frame = await makeFrame("#101010");
    const broken = rendered(frame, "No code");
    const render = vi.fn().mockResolvedValue({
      ...broken,
      metrics: { ...broken.metrics, missing: 1 },
    });
    const option = (name: string) => [
      toolCall("render_html", {
        name,
        archetype: "swiss_editorial_poster",
        html: "<div><img src=asset:gone.png></div>",
        review: "Poster",
      }),
      toolCall("inspect_visual", { render: name }),
    ];
    const steps = script([
      toolCall("draft_copy", { caption: "You need no code to start." }),
      ...option("a.png"),
      ...option("b.png"),
      ...option("c.png"),
      // Never reached: new words cannot mend a picture that did not load.
      toolCall("draft_copy", { caption: "Start with no code." }),
      toolCall("finalize_piece", {
        render: "c.png",
        rationale: "Last one",
        review: "Fine",
      }),
    ]);

    await expect(
      runPieceHarness({
        mode: "still",
        brief: "A founder who needs no code",
        channel: "linkedin",
        width: WIDTH,
        height: HEIGHT,
        verifiedFacts: [],
        allowPhoto: false,
        renderer: renderer({ render }),
      }),
    ).rejects.toThrow("stopped without a finalized piece");
    expect(steps).toHaveLength(7);
  });

  it("offers only finalize when the budget cannot hold another render", async () => {
    const optionA = await makeFrame("#101010");
    const optionB = await makeFrame("#f4f4f4");
    const render = vi
      .fn()
      .mockResolvedValueOnce(rendered(optionA, "130,000 NFTs, no code"))
      .mockResolvedValueOnce(rendered(optionB, "250,000 NFTs sold"));
    const steps = script([
      toolCall("draft_copy", COPY),
      toolCall("render_html", {
        name: "a.png",
        archetype: "metric_data_poster",
        html: "<div>A</div>",
        review: "Hero numeral",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      toolCall("render_html", {
        name: "b.png",
        archetype: "swiss_editorial_poster",
        // Long enough that sending it back for a repair outweighs the budget.
        html: `<div>${"B".repeat(80_000)}</div>`,
        review: "Typographic take",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
      toolCall("finalize_piece", {
        render: "a.png",
        rationale: "Grounded number",
        review: "Caption and numeral agree",
      }),
    ]);

    const result = await runPieceHarness({
      mode: "still",
      brief: "Show how many NFTs creators sold without code",
      channel: "x",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      maxUsd: 0.17,
      renderer: renderer({ render }),
    });

    // Option B holds a p0, yet no repair render is offered or paid for.
    expect(steps[5]?.toolNames).toEqual(["draft_copy", "finalize_piece"]);
    expect(steps[5]?.text).toContain("The budget leaves no room");
    expect(steps[5]?.text).toContain('"rendersLeft":0');
    expect(steps[5]?.text).not.toContain("latestHtml");
    expect(doGenerateMock.mock.calls[5]?.[0].maxOutputTokens).toBe(1_400);
    expect(result.frames[0]?.png.equals(optionA)).toBe(true);
    expect(result.renders).toBe(2);
  });

  it("keeps the last render back when a clean piece could not be finalized after it", async () => {
    const frame = await makeFrame("#101010");
    const render = vi.fn().mockResolvedValue(rendered(frame, "No code"));
    const option = (name: string) => [
      toolCall("render_html", {
        name,
        archetype: "swiss_editorial_poster",
        html: "<div>Poster</div>",
        review: "Poster",
      }),
      toolCall("inspect_visual", { render: name }),
    ];
    const steps = script([
      toolCall("draft_copy", { caption: "You need no code to start." }),
      ...option("a.png"),
      ...option("b.png"),
      toolCall("finalize_piece", {
        render: "b.png",
        rationale: "Cleaner",
        review: "Reads well",
      }),
    ]);

    await runPieceHarness({
      mode: "still",
      brief: "A founder who needs no code",
      channel: "linkedin",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: [],
      allowPhoto: false,
      maxUsd: 0.14,
      renderer: renderer({ render }),
    });

    expect(steps[5]?.toolNames).toEqual(["draft_copy", "finalize_piece"]);
  });

  it("surfaces brand website videos and video-poster stills in the prompt", async () => {
    const frame = await makeFrame("#101010");
    const poster = await makeFrame("#223344");
    const render = vi.fn().mockResolvedValue(rendered(frame, COPY.headline));
    const steps = script([
      toolCall("draft_copy", COPY),
      toolCall("render_html", {
        name: "a.png",
        archetype: "swiss_editorial_poster",
        html: "<div>130,000 NFTs</div>",
        review: "Option A",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      toolCall("render_html", {
        name: "b.png",
        archetype: "metric_data_poster",
        html: "<div>130,000 NFTs</div>",
        review: "Option B",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
      toolCall("finalize_piece", {
        render: "a.png",
        rationale: "Clearer",
        review: "Reads well",
      }),
    ]);

    await runPieceHarness({
      mode: "still",
      brief: "Product demo still",
      channel: "linkedin",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      brand: {
        businessName: "NMKR",
        brandVideos: [
          {
            name: "video-1.mp4",
            title: "Minting studio walkthrough",
            fileId: "vid-1",
            durationSec: 18,
            width: 1280,
            height: 720,
            pageUrl: "https://nmkr.io/",
          },
        ],
      },
      assets: { "video-poster-1.png": poster },
      assetDescriptions: {
        "video-poster-1.png":
          "Still from the website's product video video-1.mp4, 18s: Minting studio walkthrough",
      },
      renderer: renderer({ render }),
    });

    expect(steps[0]?.text).toContain("asset:video-poster-1.png");
    expect(steps[0]?.text).toContain(
      "- video-1.mp4 (18s, 1280x720): Minting studio walkthrough",
    );
  });

  it("stops without a piece when the copy never clears its findings", async () => {
    script(
      Array.from({ length: 4 }, () =>
        toolCall("draft_copy", { caption: "We sold 999,999 NFTs." }),
      ),
    );
    await expect(
      runPieceHarness({
        mode: "still",
        brief: "NFT sales",
        channel: "x",
        width: WIDTH,
        height: HEIGHT,
        verifiedFacts: FACTS,
        allowPhoto: false,
        renderer: renderer(),
      }),
    ).rejects.toThrow("stopped without a finalized piece");
  });
});
