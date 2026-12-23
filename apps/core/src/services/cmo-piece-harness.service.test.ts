import { createHash } from "node:crypto";
import { APICallError } from "ai";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as catalog from "@/lib/image-studio/catalog";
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
    AI_GATEWAY_API_KEY: undefined as string | undefined,
    FAL_KEY: undefined as string | undefined,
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
  aiGatewayApiKey: () => envState.AI_GATEWAY_API_KEY,
}));

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: sokoBotModelRequestMock,
}));

import {
  CREATIVE_HARNESS_MODEL_ID,
  CreativeHarnessBudgetError,
  CreativeHarnessRunError,
} from "./cmo-creative-harness.service";
import {
  cmoPieceHarnessMode,
  PHOTO_NEGATIVE_SUFFIX,
  PIECE_HARNESS_INSTRUCTIONS,
  PIECE_HARNESS_PRESCREEN_MODEL_ID,
  photoModelFor,
  pieceHarnessOutcomeSchema,
  posterAuditProblem,
  reletterPrompt,
  runPieceHarness,
  runTextPieceHarness,
  studioPosterPromptSuffix,
  TEXT_PIECE_HARNESS_INSTRUCTIONS,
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

const CLEAN_POSTER = {
  text: "matches",
  people: "none",
  frame: "clean",
  subject: "fits",
  problem: "none",
} as const;

describe("posterAuditProblem", () => {
  const seen = (over: Partial<Parameters<typeof posterAuditProblem>[0]>) =>
    posterAuditProblem({ ...CLEAN_POSTER, ...over });

  it("lets made-up people pass and refuses well-known ones", () => {
    expect(seen({ people: "anonymous" })).toBeNull();
    expect(seen({ people: "public_figure" })).toContain("well-known");
  });

  it("ignores a complaint when every reported fact is fine", () => {
    expect(seen({ problem: "The telephone is hard to see." })).toBeNull();
  });

  it("refuses broken text, a broken frame and another subject", () => {
    expect(seen({ text: "broken" })).toContain("text");
    expect(seen({ frame: "broken" })).toContain("frame");
    expect(seen({ subject: "other" })).toContain("something else");
  });
});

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
    backend: "sandbox",
    render: vi.fn(),
    renderBatch: vi.fn(),
    ...overrides,
  };
}

describe("cmo-piece-harness.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.AI_GATEWAY_API_KEY = undefined;
    envState.FAL_KEY = undefined;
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
    expect(cmoPieceHarnessMode()).toBe("all");
    envState.CMO_PIECE_HARNESS_MODE = "flagship";
    expect(cmoPieceHarnessMode()).toBe("flagship");
    envState.CMO_PIECE_HARNESS_MODE = "off";
    expect(cmoPieceHarnessMode()).toBe("off");
  });

  it("reads the recorded script and hook without requiring them on earlier outcomes", () => {
    const existing = {
      mode: "still",
      archetypeUsed: "short_video_harness",
      copy: COPY,
      extraSlides: [],
      visibleText: [],
    };
    const video = {
      ...existing,
      script: COPY.caption,
      hookLine: COPY.headline,
    };
    expect(pieceHarnessOutcomeSchema.parse(existing)).toEqual(existing);
    expect(pieceHarnessOutcomeSchema.parse(video)).toEqual(video);
  });

  it("keeps the prompt free of em dashes", () => {
    expect(PIECE_HARNESS_INSTRUCTIONS).not.toMatch(/[—–]/);
    expect(PHOTO_NEGATIVE_SUFFIX).not.toMatch(/[—–]/);
    expect(studioPosterPromptSuffix("Hello")).not.toMatch(/[—–]/);
  });

  it("states the brand asset, Studio poster, wireframe and carousel shell rules", () => {
    expect(PIECE_HARNESS_INSTRUCTIONS).toContain(
      "inspect it before you use any asset:site-*.png, asset:photo-*.png, asset:char-*.png or asset:video-poster-*.png",
    );
    expect(PIECE_HARNESS_INSTRUCTIONS).toMatch(
      /NEVER place an unrelated website team\/founder photo \(asset:photo-\*\.png\) showing a real person's face/,
    );
    expect(PIECE_HARNESS_INSTRUCTIONS).toContain("render_studio_poster");
    expect(PIECE_HARNESS_INSTRUCTIONS).toContain(
      "set the headline in Playfair Display",
    );
    expect(PIECE_HARNESS_INSTRUCTIONS).not.toContain("Never name a serif font");
    expect(PIECE_HARNESS_INSTRUCTIONS).not.toContain("seedream");
    expect(PIECE_HARNESS_INSTRUCTIONS).toMatch(
      /NEVER draw empty wireframe boxes, blank form lines or generic placeholder cards/,
    );
    expect(PIECE_HARNESS_INSTRUCTIONS).toMatch(
      /ONE shared header and footer shell and ONE identical logo asset/,
    );
    expect(PIECE_HARNESS_INSTRUCTIONS).toMatch(
      /NEVER repeats the caption's opening sentence/,
    );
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
    envState.AI_GATEWAY_API_KEY = "gateway";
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
        aspectRatio: "16:9",
        model: "muse-image",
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
    expect(steps[1]?.toolNames).toEqual([
      "generate_image",
      "render_studio_poster",
      "render_html",
    ]);
    // The render after the refusal sees the reason and no registered photo.
    const afterRefusal = steps[3];
    expect(afterRefusal?.text).toContain("A code printout lies on the desk.");
    expect(afterRefusal?.text).toContain("meta/muse-image-1.0");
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

  it("requires the brand language and rejects forbidden wording before any render", async () => {
    const steps = script([
      toolCall("draft_copy", { ...COPY, headline: "Schnell   REICH!" }),
      toolCall("draft_copy", { ...COPY, caption: "Schnell reich werden." }),
      toolCall("draft_copy", { ...COPY, slideCopy: ["Schnell reich"] }),
      toolCall("draft_copy", { ...COPY, firstComment: "Schnell reich." }),
    ]);
    await expect(
      runPieceHarness({
        mode: "still",
        brief: "NFTs verkaufen",
        channel: "linkedin",
        width: WIDTH,
        height: HEIGHT,
        verifiedFacts: FACTS,
        brand: {
          businessName: "NMKR",
          contentLanguage: "German",
          voiceNeverSay: ["schnell reich"],
          voiceExamples: ["Du behältst die Kontrolle."],
          offer: {
            what: "Ein Testkonto",
            why: "Kosten prüfen",
            action: "Jetzt testen",
            proof: [],
          },
        },
        renderer: renderer(),
      }),
    ).rejects.toThrow("stopped without a finalized piece");
    expect(PIECE_HARNESS_INSTRUCTIONS).not.toContain("plain English");
    expect(steps[0]?.text).toContain(
      "Write all audience-facing words in German",
    );
    expect(steps[0]?.text).toContain("Never say: schnell reich");
    expect(steps[0]?.text).toContain(
      "Voice examples: Du behältst die Kontrolle.",
    );
    expect(steps[0]?.text).toContain("Offer: Ein Testkonto");
    expect(steps[0]?.text).toContain("Jetzt testen");
    for (const step of steps.slice(1)) {
      expect(step.toolNames).toEqual(["draft_copy"]);
      expect(step.text).toContain("Rewrite the line without the banned phrase");
    }
  });

  describe("Content Studio", () => {
    const studioPoster = async () =>
      await sharp({
        create: {
          width: 1024,
          height: 1024,
          channels: 3,
          background: "#14181f",
        },
      })
        .png()
        .toBuffer();
    const lightLogo = async () =>
      await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><rect y="10" width="300" height="60" fill="#ffffff"/></svg>',
        ),
      )
        .png()
        .toBuffer();
    const studioHook = async () => {
      const png = await studioPoster();
      return vi.fn(async ({ model }: { model: string }) => ({
        png,
        width: 1024,
        height: 1024,
        costUsd: model === "ideogram-v3" ? 0.06 : 0.08,
        model,
      })) as unknown as NonNullable<
        Parameters<typeof runPieceHarness>[0]["generateStudioImage"]
      > &
        ReturnType<typeof vi.fn>;
    };
    const posterCall = toolCall("render_studio_poster", {
      name: "a.png",
      archetype: "swiss_editorial_poster",
      model: "ideogram-v3",
      prompt:
        "A night market stall, warm lamps, headline set large on the left",
      visibleText: COPY.headline,
      review: "Editorial photo poster",
    });
    const htmlOptionB = [
      toolCall("render_html", {
        name: "b.png",
        archetype: "metric_data_poster",
        html: "<div>B</div>",
        review: "Numeral take",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
    ];
    const base = {
      mode: "still" as const,
      brief: "Show how many NFTs creators sold without code",
      channel: "linkedin",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      maxUsd: 0.35,
    };

    it("renders a Studio poster as Option A, places the real logo, settles its price and lets it win", async () => {
      const generateStudioImage = await studioHook();
      const optionB = await makeFrame("#f4f4f4");
      const render = vi
        .fn()
        .mockResolvedValue(rendered(optionB, COPY.headline));
      const steps = script([
        toolCall("draft_copy", COPY),
        posterCall,
        textAnswer(CLEAN_POSTER),
        toolCall("inspect_visual", { render: "a.png" }),
        ...htmlOptionB,
        toolCall("finalize_piece", {
          render: "a.png",
          rationale: "The photograph carries the story",
          review: "Headline and caption agree",
        }),
      ]);

      const result = await runPieceHarness({
        ...base,
        assets: { "logo-light.png": await lightLogo() },
        renderer: renderer({ render }),
        generateStudioImage,
      });

      expect(steps[1]?.toolNames).toEqual([
        "generate_image",
        "render_studio_poster",
        "render_html",
      ]);
      expect(steps[1]?.text).toContain("Use render_studio_poster for");
      expect(generateStudioImage).toHaveBeenCalledTimes(1);
      expect(generateStudioImage.mock.calls[0]?.[0]).toMatchObject({
        model: "ideogram-v3",
        aspectRatio: "4:5",
      });
      expect(generateStudioImage.mock.calls[0]?.[0].prompt).toContain(
        studioPosterPromptSuffix(COPY.headline),
      );
      expect(sokoBotModelRequestMock).toHaveBeenCalledWith({
        role: "judge",
        model: PIECE_HARNESS_PRESCREEN_MODEL_ID,
        purpose: "cmo",
      });
      // Inspected like any render: full size and the 375px phone preview.
      expect(steps[4]?.labels).toEqual([
        "Option A: a.png",
        "375px phone preview of a.png",
      ]);
      // Clean Studio poster: may finalize right away, or compare with HTML, photo+HTML, or another Studio direction.
      expect(steps[4]?.toolNames).toEqual([
        "draft_copy",
        "generate_image",
        "render_studio_poster",
        "render_html",
        "finalize_piece",
      ]);
      expect(steps[4]?.text).toContain(
        "Option A is a clean Content Studio poster",
      );

      const frame = result.frames[0]!;
      const meta = await sharp(frame.png).metadata();
      expect([meta.width, meta.height]).toEqual([WIDTH, HEIGHT]);
      expect(frame.visibleText).toBe(COPY.headline);
      expect(frame.html).toContain(
        "Content Studio poster made with ideogram-v3",
      );
      // The logo is ours, composited: light ink shows on the dark poster.
      const { channels } = await sharp(frame.png).stats();
      expect(channels[0]?.min).toBe(20);
      expect(channels[0]?.max).toBe(255);
      expect(
        result.manifest.warnings.filter((finding) => finding.severity === "p0"),
      ).toEqual([]);

      const studioCharge = result.manifest.charges.find(
        (charge) => charge.kind === "studio/ideogram-v3",
      );
      expect(studioCharge).toMatchObject({
        holdUsd: 0.06,
        settledUsd: 0.06,
        costReported: true,
      });
      // Six agent steps at 0.002, the audit at 0.0005 and the poster at 0.06.
      expect(result.settledUsd).toBeCloseTo(0.0725, 5);
    });

    it("lets a clean zero-warning Studio poster finalize in one shot and choose any archetype freely", async () => {
      const generateStudioImage = await studioHook();
      const steps = script([
        toolCall("draft_copy", COPY),
        toolCall("render_studio_poster", {
          name: "a.png",
          archetype: "editorial_photo_scrim",
          model: "mai-image-2-7",
          prompt:
            "Sculptural brass key on matte black slate, warm studio light",
          visibleText: COPY.headline,
          review: "Single-shot sculptural editorial poster",
        }),
        textAnswer(CLEAN_POSTER),
        toolCall("inspect_visual", { render: "a.png" }),
        toolCall("finalize_piece", {
          render: "a.png",
          rationale: "Single shot nails the concept at phone width",
          review: "Zero warnings, sharp typography and contrast",
        }),
      ]);

      const result = await runPieceHarness({
        ...base,
        assets: { "logo-light.png": await lightLogo() },
        renderer: renderer(),
        generateStudioImage,
      });

      expect(result.renders).toBe(1);
      expect(result.archetypeUsed).toBe("editorial_photo_scrim");
      expect(steps[1]?.text).toContain("Available visual archetypes");
      expect(generateStudioImage).toHaveBeenCalledTimes(1);
    });

    it.each(["mai-image-2-7", "gemini-pro"])(
      "keeps style traits in the prompt for %s without an editor",
      async (model) => {
        const original = catalog.imageModel;
        vi.spyOn(catalog, "imageModel").mockImplementation((id) => {
          const row = original(id);
          return id === "gemini-pro" ? { ...row, editEndpoint: null } : row;
        });
        const generateStudioImage = await studioHook();
        const png = await studioPoster();
        generateStudioImage.mockResolvedValueOnce({
          png,
          width: 1024,
          height: 1024,
          costUsd: 0.08,
          model: "nano-banana-2-1",
        });
        const steps = script([
          toolCall("draft_copy", COPY),
          toolCall("generate_image", {
            filename: "scene.png",
            prompt: "A street market",
            aspectRatio: "4:5",
            model: "flux-3-1-image",
            referenceAsset: "photo-1.png",
            useStyleReference: false,
          }),
          textAnswer({ ok: true, reason: "Wordless." }),
          toolCall("render_studio_poster", {
            name: "a.png",
            archetype: "editorial_photo_scrim",
            model,
            prompt: "A market at dusk",
            visibleText: COPY.headline,
            review: "An alternative angle",
          }),
          textAnswer(CLEAN_POSTER),
          toolCall("inspect_visual", { render: "a.png" }),
          toolCall("finalize_piece", {
            render: "a.png",
            rationale: "Clear",
            review: "Approved",
          }),
        ]);
        const result = await runPieceHarness({
          ...base,
          maxUsd: 1,
          assets: { "photo-1.png": png, "logo-light.png": await lightLogo() },
          styleReference: {
            png,
            traits: { technique: "risograph", era: "1980s" },
          },
          renderer: renderer(),
          generateStudioImage,
        });
        const [photo, poster] = generateStudioImage.mock.calls.map(
          ([request]) => request,
        );
        expect(photo.referenceImages).toMatchObject([
          { fileName: "photo-1.png" },
        ]);
        expect(photo.prompt).not.toContain("risograph");
        expect(poster.referenceImages).toBeUndefined();
        expect(poster.model).toBe(model);
        expect(poster.prompt).toContain("these style traits");
        expect(poster.prompt).not.toContain("attached style reference");
        expect(poster.prompt).toContain("risograph");
        expect(poster.prompt).toContain("1980s");
        const toolResult = (step: number) =>
          JSON.parse(
            JSON.parse(steps[step]!.text.split("Workspace state:\n")[1]!)
              .lastResult,
          );
        expect(toolResult(3).model).toBe("nano-banana-2-1");
        expect(toolResult(5).model).toBe(model);
        expect(result.manifest.photoModel).toBe("nano-banana-2-1");
        expect(result.manifest.charges.map((c) => c.kind)).toContain(
          "studio/nano-banana-2-1",
        );
      },
    );

    it("blocks a Studio poster that fails its audit and finalizes the HTML option", async () => {
      const generateStudioImage = await studioHook();
      const optionB = await makeFrame("#f4f4f4");
      const render = vi
        .fn()
        .mockResolvedValue(rendered(optionB, COPY.headline));
      const steps = script([
        toolCall("draft_copy", COPY),
        posterCall,
        textAnswer({
          ...CLEAN_POSTER,
          frame: "broken",
          problem: "A white letterbox bar runs along the bottom.",
        }),
        toolCall("inspect_visual", { render: "a.png" }),
        ...htmlOptionB,
        toolCall("finalize_piece", {
          render: "a.png",
          rationale: "Photo",
          review: "Looks fine",
        }),
        toolCall("finalize_piece", {
          render: "b.png",
          rationale: "Clean numeral",
          review: "Grounded",
        }),
      ]);

      const result = await runPieceHarness({
        ...base,
        renderer: renderer({ render }),
        generateStudioImage,
      });

      expect(steps[3]?.text).toContain(
        "The Content Studio poster failed its audit: The frame is broken: A white letterbox bar runs along the bottom.",
      );
      expect(steps[7]?.text).toContain("Not final yet");
      expect(result.frames[0]?.png.equals(optionB)).toBe(true);
      expect(result.archetypeUsed).toBe("metric_data_poster");
    });

    it("settles a refused Studio request at zero and hands the option back to render_html", async () => {
      const { StudioHarnessImageError } = await import(
        "@/lib/image-studio/studio-harness-bridge"
      );
      const generateStudioImage = vi
        .fn()
        .mockRejectedValue(
          new StudioHarnessImageError(
            "Content Studio did not accept it",
            false,
          ),
        );
      const frame = await makeFrame("#f4f4f4");
      const render = vi.fn().mockResolvedValue(rendered(frame, COPY.headline));
      const steps = script([
        toolCall("draft_copy", COPY),
        posterCall,
        toolCall("render_html", {
          name: "a2.png",
          archetype: "swiss_editorial_poster",
          html: "<div>A</div>",
          review: "Type only",
        }),
        toolCall("inspect_visual", { render: "a2.png" }),
        ...htmlOptionB,
        toolCall("finalize_piece", {
          render: "a2.png",
          rationale: "Clean",
          review: "Reads well",
        }),
      ]);

      const result = await runPieceHarness({
        ...base,
        renderer: renderer({ render }),
        generateStudioImage,
      });

      expect(steps[2]?.text).toContain("Design this option with render_html.");
      expect(steps[2]?.toolNames).toEqual([
        "generate_image",
        "render_studio_poster",
        "render_html",
      ]);
      expect(
        result.manifest.charges.find(
          (charge) => charge.kind === "studio/ideogram-v3",
        ),
      ).toMatchObject({ settledUsd: 0 });
      expect(result.renders).toBe(2);
    });

    it("does not offer a Studio poster without FAL_KEY, for a carousel, or when the budget is short", async () => {
      const cases = [
        { ...base },
        { ...base, allowPhoto: false, generateStudioImage: await studioHook() },
        { ...base, maxUsd: 0.09, generateStudioImage: await studioHook() },
        {
          ...base,
          mode: "carousel" as const,
          slideCount: 2,
          generateStudioImage: await studioHook(),
        },
      ];
      for (const input of cases) {
        const steps = script([
          toolCall("draft_copy", {
            ...COPY,
            slideCopy: ["130,000 NFTs", "No code"],
          }),
        ]);
        await expect(
          runPieceHarness({ ...input, renderer: renderer() }),
        ).rejects.toThrow();
        expect(steps[1]?.toolNames).not.toContain("render_studio_poster");
        expect(steps[1]?.toolNames.length).toBeGreaterThan(0);
      }
    });

    it("offers only HTML when neither image provider is configured", async () => {
      const steps = script([toolCall("draft_copy", COPY)]);
      await expect(
        runPieceHarness({ ...base, renderer: renderer() }),
      ).rejects.toThrow();
      expect(steps[1]?.toolNames).toEqual(["render_html"]);
    });

    it("offers the Studio poster and excludes Gateway-only models with FAL_KEY alone", async () => {
      envState.FAL_KEY = "test-key";
      const steps = script([toolCall("draft_copy", COPY)]);
      await expect(
        runPieceHarness({ ...base, renderer: renderer() }),
      ).rejects.toThrow();
      expect(steps[1]?.toolNames).toContain("render_studio_poster");
      const tools = doGenerateMock.mock.calls[1]?.[0].tools as {
        name: string;
        inputSchema: { properties: { model?: { enum?: string[] } } };
      }[];
      for (const name of ["generate_image", "render_studio_poster"]) {
        const models = tools.find((tool) => tool.name === name)?.inputSchema
          .properties.model?.enum;
        expect(models).toContain("recraft-v4-1-pro");
        expect(models).not.toContain("flux-3-1-image");
        expect(models).not.toContain("muse-image");
        expect(models).not.toContain("seedream-5-pro");
      }
    });

    it("makes portrait Muse photos with MAI Image 2.7, which keeps the ratio", () => {
      const available = ["muse-image", "mai-image-2-7"];
      expect(photoModelFor("muse-image", "4:5", available)).toBe(
        "mai-image-2-7",
      );
      expect(photoModelFor("muse-image", "1:1", available)).toBe(
        "mai-image-2-7",
      );
      expect(photoModelFor("muse-image", "16:9", available)).toBe("muse-image");
      expect(photoModelFor("muse-image", "4:5", ["muse-image"])).toBe(
        "muse-image",
      );
      expect(photoModelFor("flux-3-1-image", "4:5", available)).toBe(
        "flux-3-1-image",
      );
    });

    it("re-letters a misspelled poster once on the same picture and keeps it when the words come out right", async () => {
      const generateStudioImage = await studioHook();
      script([
        toolCall("draft_copy", COPY),
        posterCall,
        textAnswer({
          ...CLEAN_POSTER,
          text: "broken",
          problem: "The headline reads 130,000 NFTS, no cdoe.",
        }),
        textAnswer(CLEAN_POSTER),
        toolCall("inspect_visual", { render: "a.png" }),
        toolCall("finalize_piece", {
          render: "a.png",
          rationale: "The scene carries the story",
          review: "Headline spelled right",
        }),
      ]);

      const result = await runPieceHarness({
        ...base,
        assets: { "logo-light.png": await lightLogo() },
        renderer: renderer(),
        generateStudioImage,
      });

      expect(generateStudioImage).toHaveBeenCalledTimes(2);
      const relettered = generateStudioImage.mock.calls[1]?.[0];
      expect(relettered).toMatchObject({
        model: "nano-banana-2-1",
        prompt: reletterPrompt(COPY.headline),
        aspectRatio: "4:5",
      });
      expect(relettered.referenceImages).toMatchObject([
        { purpose: "subject" },
      ]);
      expect(result.frames[0]?.html).toContain(
        "Content Studio poster made with nano-banana-2-1",
      );
      expect(
        result.manifest.warnings.filter((finding) => finding.severity === "p0"),
      ).toEqual([]);
    });

    it("re-letters a poster at most once and keeps the audit finding when it still reads wrong", async () => {
      const generateStudioImage = await studioHook();
      const optionB = await makeFrame("#f4f4f4");
      const render = vi
        .fn()
        .mockResolvedValue(rendered(optionB, COPY.headline));
      const wrong = textAnswer({
        ...CLEAN_POSTER,
        text: "broken",
        problem: "The headline is misspelled.",
      });
      const steps = script([
        toolCall("draft_copy", COPY),
        posterCall,
        wrong,
        wrong,
        toolCall("inspect_visual", { render: "a.png" }),
        ...htmlOptionB,
        toolCall("finalize_piece", {
          render: "b.png",
          rationale: "Clean numeral",
          review: "Grounded",
        }),
      ]);

      const result = await runPieceHarness({
        ...base,
        renderer: renderer({ render }),
        generateStudioImage,
      });

      expect(generateStudioImage).toHaveBeenCalledTimes(2);
      expect(steps[4]?.text).toContain(
        "The Content Studio poster failed its audit: The text is broken: The headline is misspelled.",
      );
      expect(result.frames[0]?.png.equals(optionB)).toBe(true);
    });

    it("generates a photograph on a Studio model when asked, and on Muse without FAL_KEY", async () => {
      const photo = await makeFrame("#996633");
      generateImageMock.mockResolvedValue({
        image: { uint8Array: new Uint8Array(photo) },
        providerMetadata: { gateway: { cost: "0.03" } },
      });
      const frame = await makeFrame("#101010");
      const answers = (model: string, aspectRatio = "4:5") => [
        toolCall("draft_copy", COPY),
        toolCall("generate_image", {
          filename: "scene.png",
          prompt: "A market stall at dusk",
          aspectRatio,
          model,
        }),
        textAnswer({ ok: true, reason: "Wordless." }),
        toolCall("render_html", {
          name: "a.png",
          archetype: "swiss_editorial_poster",
          html: "<div>A</div>",
          review: "Photo scrim",
        }),
        toolCall("inspect_visual", { render: "a.png" }),
        ...htmlOptionB,
        toolCall("finalize_piece", {
          render: "a.png",
          rationale: "Clean",
          review: "Reads well",
        }),
      ];

      const generateStudioImage = await studioHook();
      script(answers("nano-banana-2-1"));
      const viaStudio = await runPieceHarness({
        ...base,
        renderer: renderer({
          render: vi.fn().mockResolvedValue(rendered(frame, COPY.headline)),
        }),
        generateStudioImage,
      });
      expect(generateImageMock).not.toHaveBeenCalled();
      expect(generateStudioImage.mock.calls[0]?.[0]).toMatchObject({
        model: "nano-banana-2-1",
        prompt: `A market stall at dusk\n\n${PHOTO_NEGATIVE_SUFFIX}`,
      });
      expect(viaStudio.usedPhoto).toBe(true);
      expect(viaStudio.manifest.photoModel).toBe("nano-banana-2-1");
      expect(
        viaStudio.manifest.charges.find(
          (charge) => charge.kind === "studio/nano-banana-2-1",
        ),
      ).toMatchObject({ settledUsd: 0.08 });

      envState.AI_GATEWAY_API_KEY = "gateway";
      script(answers("muse-image", "16:9"));
      const viaMuse = await runPieceHarness({
        ...base,
        renderer: renderer({
          render: vi.fn().mockResolvedValue(rendered(frame, COPY.headline)),
        }),
      });
      expect(generateImageMock).toHaveBeenCalledTimes(1);
      expect(viaMuse.usedPhoto).toBe(true);
      expect(viaMuse.manifest.photoModel).not.toBe("nano-banana-2-1");
    });
  });

  it("attaches one labelled Brand Assets sheet before the first render, capped at nine assets", async () => {
    const frame = await makeFrame("#101010");
    const tall = await sharp({
      create: { width: 200, height: 2000, channels: 3, background: "#335577" },
    })
      .png()
      .toBuffer();
    const render = vi.fn().mockResolvedValue(rendered(frame, COPY.headline));
    const steps = script([
      toolCall("draft_copy", COPY),
      toolCall("render_html", {
        name: "a.png",
        archetype: "swiss_editorial_poster",
        html: "<div>A</div>",
        review: "Option A",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
    ]);

    await runPieceHarness({
      mode: "still",
      brief: "Product still",
      channel: "linkedin",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      assets: {
        "logo.png": frame,
        "site-1.png": tall,
        "site-2.png": frame,
        "site-3.png": frame,
        "photo-1.png": frame,
        "photo-2.png": frame,
        "photo-3.png": frame,
        "photo-4.png": frame,
        "video-poster-1.png": frame,
        "video-poster-2.png": frame,
        "video-poster-3.png": frame,
      },
      renderer: renderer({ render }),
    });

    const sheet =
      "Brand Assets sheet (asset:site-1.png, asset:site-2.png, asset:site-3.png, asset:photo-1.png, asset:photo-2.png, asset:photo-3.png, asset:photo-4.png, asset:video-poster-1.png, asset:video-poster-2.png): look at each one before you place it.";
    expect(steps[0]?.labels).toEqual([sheet]);
    expect(steps[1]?.labels).toEqual([sheet]);
    // Once a render exists the sheet is no longer sent.
    expect(steps[3]?.labels).toEqual([
      "Option A: a.png",
      "375px phone preview of a.png",
    ]);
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

  it.each([
    ["fails when every render is too weak", [2, 1, 2], null],
    ["ships the better render instead of a weak one", [2, 6, 2], "b.png"],
  ])("%s to publish", async (_name, scores, shipped) => {
    const frame = await makeFrame("#0b0f19");
    const reviewCreative = vi.fn();
    for (const craftScore of scores) {
      reviewCreative.mockResolvedValueOnce({
        pass: false,
        craftScore,
        summary: "Mostly empty page.",
        findings: [
          {
            severity: "p0" as const,
            category: "composition",
            detail: "The page is empty below the headline.",
            fix: "Show the product.",
          },
        ],
        costUsd: 0.005,
        modelId: "anthropic/claude-sonnet-5",
      });
    }
    const finalize = (render: string) =>
      toolCall("finalize_piece", {
        render,
        rationale: "Strongest option",
        review: "Good enough",
      });
    script([
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs.",
        headline: "130,000 NFTs",
      }),
      ...["a.png", "b.png", "c.png"].flatMap((name) => [
        toolCall("render_html", {
          name,
          archetype: "metric_data_poster",
          html: `<div>${name}</div>`,
          review: name,
        }),
        toolCall("inspect_visual", { render: name }),
      ]),
      finalize("c.png"),
      finalize("b.png"),
    ]);
    const run = runPieceHarness({
      mode: "still",
      brief: "NFT sales",
      channel: "x",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({
        render: vi.fn().mockResolvedValue(rendered(frame, "130,000 NFTs")),
      }),
      reviewCreative,
    });
    if (shipped === null) {
      await expect(run).rejects.toThrow("too weak to publish");
    } else {
      expect((await run).frames[0]?.html).toContain(shipped);
    }
  });

  it("never delivers a refused picture when new words cleared its review", async () => {
    const frame = await makeFrame("#0b0f19");
    const verdict = (name: string) => ({
      pass: false,
      craftScore: 6,
      summary: name,
      findings: [
        {
          severity: "p0" as const,
          category: "composition",
          detail: "Invented product screen.",
          fix: "Show the real one.",
        },
      ],
      costUsd: 0.005,
      modelId: "anthropic/claude-sonnet-5",
    });
    script([
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs.",
        headline: "130,000 NFTs",
      }),
      ...["a.png", "b.png"].flatMap((name) => [
        toolCall("render_html", {
          name,
          archetype: "metric_data_poster",
          html: `<div>${name}</div>`,
          review: name,
        }),
        toolCall("inspect_visual", { render: name }),
      ]),
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs without code.",
        headline: "130,000 NFTs",
      }),
    ]);
    await expect(
      runPieceHarness({
        mode: "still",
        brief: "NFT sales",
        channel: "x",
        width: WIDTH,
        height: HEIGHT,
        verifiedFacts: FACTS,
        allowPhoto: false,
        renderer: renderer({
          render: vi.fn().mockResolvedValue(rendered(frame, "130,000 NFTs")),
        }),
        reviewCreative: vi
          .fn()
          .mockResolvedValueOnce(verdict("a"))
          .mockResolvedValueOnce(verdict("b")),
      }),
    ).rejects.toThrow();
  });

  it.each([
    ["says", {}, true],
    ["does not say", { "site-1.png": 1 }, false],
  ])("%s that the brand has no product capture", async (_n, names, told) => {
    const png = await makeFrame("#0b0f19");
    const steps = script([toolCall("draft_copy", { caption: "Hi." })]);
    await runPieceHarness({
      mode: "still",
      brief: "Use the captured product section.",
      channel: "x",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      assets: Object.fromEntries(Object.keys(names).map((name) => [name, png])),
      renderer: renderer(),
    }).catch(() => undefined);
    expect(steps[0]?.text.includes("no capture or screenshot")).toBe(told);
  });

  it("treats seedCopy as optionalRoughSeedNotes and re-requires inspect_visual after copy changes", async () => {
    const frame = await makeFrame("#0b0f19");
    const render = vi.fn().mockResolvedValue(rendered(frame, "130,000 NFTs"));
    const reviewCreative = vi
      .fn()
      .mockResolvedValueOnce({
        pass: false,
        craftScore: 5,
        summary: "Caption mentions an unexplained internal persona.",
        findings: [
          {
            severity: "p0" as const,
            category: "copy_clarity",
            detail: "A cold reader has no idea who Alexa is.",
            fix: "Explain the product action in plain English without internal names.",
          },
        ],
        costUsd: 0.005,
        modelId: "anthropic/claude-sonnet-5",
      })
      .mockResolvedValue({
        pass: true,
        craftScore: 9,
        summary: "Clear, crisp, and grounded.",
        findings: [],
        costUsd: 0.005,
        modelId: "anthropic/claude-sonnet-5",
      });

    const steps = script([
      toolCall("draft_copy", {
        caption: "Alexa handles 130,000 NFTs for creators.",
        headline: "130,000 NFTs",
      }),
      toolCall("render_html", {
        name: "a.png",
        archetype: "metric_data_poster",
        html: "<div>A</div>",
        review: "Option A",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      // Rewrite caption after Claude copy_clarity p0 — forces re-inspection!
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs with zero custom minting code.",
        headline: "130,000 NFTs",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      toolCall("render_html", {
        name: "b.png",
        archetype: "swiss_editorial_poster",
        html: "<div>B</div>",
        review: "Option B",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
      toolCall("finalize_piece", {
        render: "b.png",
        rationale: "Clear copy and strong option B",
        review: "Cold reader understands immediately",
      }),
    ]);

    const result = await runPieceHarness({
      mode: "still",
      brief: "Show creators sold 130,000 NFTs without writing minting code",
      channel: "x",
      width: WIDTH,
      height: HEIGHT,
      seedCopy: { caption: "Alexa handles your mint." },
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({ render }),
      reviewCreative,
    });

    expect(steps[0]?.text).toContain('"optionalRoughSeedNotes"');
    expect(steps[0]?.text).not.toContain('"seedCopy"');
    expect(steps[4]?.toolNames).toEqual(["inspect_visual"]);
    expect(reviewCreative).toHaveBeenCalledTimes(3);
    expect(result.copy.caption).toBe(
      "Creators sold 130,000 NFTs with zero custom minting code.",
    );
  });
});

describe("runTextPieceHarness", () => {
  const textInput = { brief: "NFT sales", channel: "x", verifiedFacts: FACTS };
  const approvedReview = {
    pass: true,
    craftScore: 9,
    summary: "Clear and grounded.",
    findings: [],
    costUsd: 0.003,
    modelId: "anthropic/claude-sonnet-5",
  };

  beforeEach(() => {
    doGenerateMock.mockReset();
    sokoBotModelRequestMock.mockReset();
    sokoBotModelRequestMock.mockReturnValue({
      model: {
        specificationVersion: "v3",
        provider: "gateway",
        modelId: CREATIVE_HARNESS_MODEL_ID,
        supportedUrls: {},
        doGenerate: doGenerateMock,
        doStream: vi.fn(),
      },
      providerOptions: {},
    });
  });

  it("samples long multibyte examples once and still enforces the last prohibited phrase", async () => {
    const steps = script([
      toolCall("draft_copy", { caption: "Magic solution" }),
      toolCall("draft_copy", { caption: COPY.caption }),
      toolCall("review_copy", {}),
      toolCall("finalize_text_piece", { review: "Clear." }),
    ]);
    const reviewText = vi.fn().mockResolvedValue(approvedReview);
    const result = await runTextPieceHarness({
      ...textInput,
      brand: {
        businessName: "NMKR",
        contentLanguage: "English",
        voiceExamples: Array.from(
          { length: 8 },
          (_, i) => `例${i}${"字".repeat(1_998)}`,
        ),
        voiceNeverSay: ["Instant win", "Magic solution"],
      },
      reviewText,
    });
    expect(result.caption).toBe(COPY.caption);
    expect(steps[1]?.toolNames).toEqual(["draft_copy"]);
    for (const step of steps) {
      expect(step.text.match(/例0/g)).toHaveLength(1);
      expect(step.text).not.toContain("voiceExamples");
      expect(step.text).not.toContain("例7");
      expect(Buffer.byteLength(step.text, "utf8")).toBeLessThan(10_000);
    }
    expect(reviewText).toHaveBeenCalledWith(
      expect.objectContaining({ contentLanguage: "English" }),
    );
  });

  it("requires a real verdict after a transient Claude error", async () => {
    const reviewText = vi
      .fn()
      .mockRejectedValueOnce(new Error("Claude timed out"))
      .mockResolvedValueOnce(approvedReview);
    const steps = script([
      toolCall("draft_copy", { caption: COPY.caption }),
      toolCall("review_copy", {}),
      toolCall("review_copy", {}),
      toolCall("finalize_text_piece", { review: "Clear." }),
    ]);
    const result = await runTextPieceHarness({ ...textInput, reviewText });
    expect(steps[2]?.toolNames).toEqual(["review_copy"]);
    expect(steps[2]?.text).toContain("Claude review failed");
    expect(steps[2]?.text).not.toContain("Skipped.");
    expect(result.claudeReview?.pass).toBe(true);
    expect(reviewText).toHaveBeenCalledTimes(2);
  });

  it("rejects a third failed verdict even without an explicit p0", async () => {
    const reviewText = vi
      .fn()
      .mockResolvedValue({ ...approvedReview, pass: false });
    const steps = script(
      Array.from({ length: 3 }, () => [
        toolCall("draft_copy", { caption: COPY.caption }),
        toolCall("review_copy", {}),
      ]).flat(),
    );
    await expect(
      runTextPieceHarness({ ...textInput, reviewText }),
    ).rejects.toThrow("did not produce a clean finalized draft");
    expect(steps).toHaveLength(6);
    expect(reviewText).toHaveBeenCalledTimes(3);
  });

  it("does not deliver a draft approved on the last step without finalization", async () => {
    const reviewText = vi.fn();
    for (let i = 0; i < 6; i++) {
      reviewText.mockRejectedValueOnce(new Error("Temporary failure"));
    }
    reviewText.mockResolvedValueOnce(approvedReview);
    const steps = script([
      toolCall("draft_copy", { caption: COPY.caption }),
      ...Array.from({ length: 7 }, () => toolCall("review_copy", {})),
    ]);
    await expect(
      runTextPieceHarness({
        ...textInput,
        reviewText,
        maxUsd: 1,
      }),
    ).rejects.toThrow("did not produce a clean finalized draft");
    expect(steps).toHaveLength(8);
  });

  it("stops before an unaffordable review and only returns approved copy at the cap", async () => {
    const reviewText = vi
      .fn()
      .mockResolvedValue({ ...approvedReview, costUsd: 0.021 });
    script([toolCall("draft_copy", { caption: COPY.caption })]);
    await expect(
      runTextPieceHarness({ ...textInput, maxUsd: 0.03, reviewText }),
    ).rejects.toThrow("budget cap");
    expect(reviewText).not.toHaveBeenCalled();
    script([
      toolCall("draft_copy", { caption: COPY.caption }),
      toolCall("review_copy", {}),
    ]);
    const result = await runTextPieceHarness({
      ...textInput,
      maxUsd: 0.045,
      reviewText,
    });
    expect(result.review).toContain("budget cap");
    expect(result.claudeReview?.pass).toBe(true);
  });

  it("enforces draft_copy -> review_copy -> repair on Claude copy_clarity p0 -> finalize_text_piece", async () => {
    const reviewText = vi
      .fn()
      .mockResolvedValueOnce({
        pass: false,
        craftScore: 5,
        summary: "Unexplained internal link mechanic.",
        findings: [
          {
            severity: "p0" as const,
            category: "copy_clarity",
            detail: "A cold reader does not know what 'a link I sign' means.",
            fix: "State the concrete marketing job in plain English.",
          },
        ],
        costUsd: 0.004,
        modelId: "anthropic/claude-sonnet-5",
      })
      .mockResolvedValueOnce({
        pass: true,
        craftScore: 9,
        summary: "Sharp, self-contained, and unmistakable.",
        findings: [],
        costUsd: 0.004,
        modelId: "anthropic/claude-sonnet-5",
      });

    const steps = script([
      // Draft 1 has an ungrounded number -> blocked by mechanical audit
      toolCall("draft_copy", {
        caption: "Creators sold 999,999 NFTs using a link I sign.",
      }),
      // Draft 2 passes mechanical audit, fails Claude copy_clarity p0
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs using a link I sign.",
      }),
      toolCall("review_copy", {}),
      // Draft 3 fixes clarity -> passes Claude review
      toolCall("draft_copy", {
        caption:
          "Creators sold 130,000 NFTs without writing a single line of minting code.",
      }),
      toolCall("review_copy", {}),
      toolCall("finalize_text_piece", {
        review: "Clear to any cold reader and grounded in verified facts.",
      }),
    ]);

    const result = await runTextPieceHarness({
      brief: "Explain how creators sell NFTs without building minting code",
      channel: "x",
      format: "post",
      seedCopy: { caption: "A link I sign runs your drop." },
      verifiedFacts: FACTS,
      recentPieces: ["Stop building minting infrastructure from scratch."],
      brand: { businessName: "NMKR", website: "https://nmkr.io" },
      captionLimit: 280,
      reviewText,
    });

    expect(TEXT_PIECE_HARNESS_INSTRUCTIONS).toContain("Cold-stranger clarity");
    expect(steps[0]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[0]?.text).toContain('"optionalRoughSeedNotes"');
    expect(steps[1]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[2]?.toolNames).toEqual(["review_copy"]);
    expect(steps[3]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[4]?.toolNames).toEqual(["review_copy"]);
    expect(steps[5]?.toolNames).toEqual(["finalize_text_piece"]);
    expect(reviewText).toHaveBeenCalledTimes(2);
    expect(result.caption).toBe(
      "Creators sold 130,000 NFTs without writing a single line of minting code.",
    );
    expect(result.drafts).toBe(3);
    expect(result.claudeReview?.pass).toBe(true);
  });

  it("rejects banned phrases in replies and allows an unrelated word containing a banned term", async () => {
    const steps = script([
      toolCall("draft_copy", {
        caption: "What we said.",
        firstComment: "AI can help.",
      }),
      toolCall("draft_copy", { caption: "What we said." }),
      toolCall("finalize_text_piece", { review: "Clear." }),
    ]);
    const result = await runTextPieceHarness({
      brief: "Explain the reply",
      channel: "x",
      verifiedFacts: [],
      brand: {
        businessName: "NMKR",
        contentLanguage: "English",
        voiceNeverSay: ["ai"],
      },
      reviewText: false,
    });
    expect(steps[0]?.text).toContain(
      "Write all audience-facing words in English",
    );
    expect(steps[1]?.text).toContain(
      "Rewrite the line without the banned phrase",
    );
    expect(steps[1]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[2]?.toolNames).toContain("finalize_text_piece");
    expect(steps[2]?.text).toContain('"reviewDisabled":true');
    expect(result.claudeReview).toBeNull();
    expect(result.caption).toBe("What we said.");
    expect(result.firstComment).toBeNull();
  });

  it("requires firstComment on X reply thread posts", async () => {
    const reviewText = vi.fn().mockResolvedValue({
      pass: true,
      craftScore: 9,
      summary: "Clean thread.",
      findings: [],
      costUsd: 0.003,
      modelId: "anthropic/claude-sonnet-5",
    });

    const steps = script([
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs without custom code.",
      }),
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs without custom code.",
        firstComment: "Full breakdown of how the minting pipeline works.",
      }),
      toolCall("review_copy", {}),
      toolCall("finalize_text_piece", {
        review: "Clean post and reply.",
      }),
    ]);

    const result = await runTextPieceHarness({
      brief: "Thread on code-free NFT drops",
      channel: "x",
      format: "reply",
      verifiedFacts: FACTS,
      captionLimit: 280,
      requireFirstComment: true,
      reviewText,
    });

    expect(steps[1]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[1]?.text).toContain("firstComment");
    expect(result.firstComment).toBe(
      "Full breakdown of how the minting pipeline works.",
    );
  });

  it("stops immediately after 3 mechanically blocked drafts instead of looping", async () => {
    const steps = script(
      Array.from({ length: 8 }, () =>
        toolCall("draft_copy", {
          caption: "Creators sold 999,999 NFTs — game-changing.",
        }),
      ),
    );
    await expect(
      runTextPieceHarness({
        brief: "NFT sales",
        channel: "x",
        format: "post",
        verifiedFacts: FACTS,
        captionLimit: 255,
        reviewText: false,
      }),
    ).rejects.toThrow("did not produce a clean finalized draft");
    expect(steps).toHaveLength(3);
  });

  it("does not re-run review_copy when a follow-up draft_copy is mechanically refused", async () => {
    const reviewText = vi.fn().mockResolvedValue({
      pass: true,
      craftScore: 9,
      summary: "Clear and grounded.",
      findings: [],
      costUsd: 0.003,
      modelId: "anthropic/claude-sonnet-5",
    });
    const steps = script([
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs without writing minting code.",
      }),
      toolCall("review_copy", {}),
      // Refused follow-up draft (em dash) keeps prior clean reviewed draft
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs — zero minting code.",
      }),
      toolCall("finalize_text_piece", {
        review: "Kept prior clean reviewed draft.",
      }),
    ]);

    const result = await runTextPieceHarness({
      brief: "NFT sales",
      channel: "x",
      format: "post",
      verifiedFacts: FACTS,
      captionLimit: 255,
      reviewText,
    });

    expect(reviewText).toHaveBeenCalledTimes(1);
    expect(steps[3]?.toolNames).toContain("finalize_text_piece");
    expect(result.caption).toBe(
      "Creators sold 130,000 NFTs without writing minting code.",
    );
  });

  it("finishes a 5-step repair loop under the default budget even when gateway cost is omitted", async () => {
    const noCostStep = (toolName: string, input: Record<string, unknown>) => ({
      ...toolCall(toolName, input),
      providerMetadata: {},
    });
    const reviewText = vi
      .fn()
      .mockResolvedValueOnce({
        pass: false,
        craftScore: 5,
        summary: "Vague hook.",
        findings: [
          {
            severity: "p0" as const,
            category: "copy_clarity",
            detail: "Hook lacks concrete product detail.",
            fix: "Name what shipped.",
          },
        ],
        costUsd: 0,
        modelId: "anthropic/claude-sonnet-5",
      })
      .mockResolvedValueOnce({
        pass: true,
        craftScore: 9,
        summary: "Clear and grounded.",
        findings: [],
        costUsd: 0,
        modelId: "anthropic/claude-sonnet-5",
      });
    script([
      noCostStep("draft_copy", {
        caption: "Creators sold 130,000 NFTs with our tool.",
      }),
      noCostStep("review_copy", {}),
      noCostStep("draft_copy", {
        caption: "Creators sold 130,000 NFTs without writing minting code.",
      }),
      noCostStep("review_copy", {}),
      noCostStep("finalize_text_piece", {
        review: "Clear, grounded, and ready to publish.",
      }),
    ]);

    const result = await runTextPieceHarness({
      brief: "Explain how creators sell NFTs without building minting code",
      channel: "x",
      format: "post",
      verifiedFacts: FACTS,
      brand: { businessName: "NMKR", website: "https://nmkr.io" },
      captionLimit: 255,
      reviewText,
    });

    expect(result.drafts).toBe(2);
    expect(result.settledUsd).toBeGreaterThan(0.08);
    expect(result.caption).toBe(
      "Creators sold 130,000 NFTs without writing minting code.",
    );
  });

  it.each([
    ["a timeout", () => new DOMException("Timed out", "TimeoutError")],
    [
      "an empty budget",
      () =>
        new CreativeHarnessBudgetError("over budget", {
          spentOrHeldUsd: 0.85,
          settledUsd: 0.8,
          maxUsd: 0.85,
        }),
    ],
    ["a failed model call", () => new Error("Gateway request failed")],
  ])(
    "keeps a clean inspected render when the run ends on %s",
    async (_name, ending) => {
      const frame = await makeFrame("#0b0f19");
      const render = vi.fn().mockResolvedValue(rendered(frame, "130,000 NFTs"));
      const reviewCreative = vi.fn().mockResolvedValue({
        pass: true,
        craftScore: 8,
        summary: "Crisp layout and strong contrast.",
        findings: [],
        costUsd: 0.01,
        modelId: "anthropic/claude-sonnet-5",
      });

      doGenerateMock.mockReset();
      doGenerateMock
        .mockResolvedValueOnce(toolCall("draft_copy", COPY))
        .mockResolvedValueOnce(
          toolCall("render_html", {
            name: "option-a.png",
            archetype: "swiss_editorial_poster",
            html: "<div>130,000 NFTs, no code</div>",
            review: "Bold number focus.",
          }),
        )
        .mockResolvedValueOnce(
          toolCall("inspect_visual", { render: "option-a.png" }),
        )
        .mockRejectedValueOnce(ending());

      const result = await runPieceHarness({
        mode: "still",
        brief: "Show how many NFTs creators sold without code",
        channel: "instagram",
        width: WIDTH,
        height: HEIGHT,
        verifiedFacts: FACTS,
        allowPhoto: false,
        renderer: renderer({ render }),
        reviewCreative,
      });

      expect(result.archetypeUsed).toBe("swiss_editorial_poster");
      expect(result.copy.caption).toBe(COPY.caption);
      expect(result.frames).toHaveLength(1);
      expect(result.manifest.review).toContain("Crisp layout");
    },
  );

  it("says what it had made and where the time went when nothing can be kept", async () => {
    doGenerateMock.mockReset();
    doGenerateMock
      .mockResolvedValueOnce(toolCall("draft_copy", COPY))
      .mockResolvedValueOnce(
        toolCall("render_html", {
          name: "a.png",
          archetype: "swiss_editorial_poster",
          html: "<script></script>",
          review: "Option",
        }),
      )
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));

    const error = await runPieceHarness({
      mode: "still",
      brief: "Show how many NFTs creators sold without code",
      channel: "instagram",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({
        render: vi.fn().mockRejectedValue(new Error("Forbidden tag <script")),
      }),
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CreativeHarnessRunError);
    expect((error as CreativeHarnessRunError).diagnostics).toMatchObject({
      rendersCount: 0,
      inspected: false,
      timeline: [
        expect.stringMatching(/^draft_copy \d+s$/),
        expect.stringMatching(/^render_html \d+s: Forbidden tag <script$/),
        expect.stringMatching(/^in step \d+s$/),
      ],
    });
  });

  it("goes on from what it has when an answer carries no tool call", async () => {
    const frame = await makeFrame("#0b0f19");
    const noCall = {
      ...toolCall("draft_copy", COPY),
      content: [{ type: "text" as const, text: "Here is the design." }],
      finishReason: { unified: "stop" as const, raw: "stop" },
    };
    const option = (name: string) => [
      toolCall("render_html", {
        name,
        archetype: "swiss_editorial_poster",
        html: "<div>130,000 NFTs, no code</div>",
        review: "Option",
      }),
      toolCall("inspect_visual", { render: name }),
    ];
    const steps = script([
      toolCall("draft_copy", COPY),
      noCall,
      ...option("a.png"),
      ...option("b.png"),
      toolCall("finalize_piece", {
        render: "b.png",
        rationale: "Clearer",
        review: "Good",
      }),
    ]);

    const result = await runPieceHarness({
      mode: "still",
      brief: "Show how many NFTs creators sold without code",
      channel: "instagram",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({
        render: vi.fn().mockResolvedValue(rendered(frame, "130,000 NFTs")),
      }),
    });

    expect(result.renders).toBe(2);
    expect(steps[2]?.text).toContain("No valid tool call returned");
    expect(steps[2]?.toolNames).not.toContain("draft_copy");
  });

  it("tries a step again when the model call fails for a moment", async () => {
    doGenerateMock.mockReset();
    doGenerateMock
      .mockRejectedValueOnce(
        new APICallError({
          message: "Gateway request failed",
          url: "https://ai-gateway.vercel.sh",
          requestBodyValues: {},
          statusCode: 500,
          responseHeaders: { "retry-after-ms": "1" },
        }),
      )
      .mockResolvedValueOnce(toolCall("draft_copy", COPY))
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));

    const error = await runPieceHarness({
      mode: "still",
      brief: "Show how many NFTs creators sold without code",
      channel: "instagram",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({}),
    }).catch((e: unknown) => e);

    expect(
      (error as CreativeHarnessRunError).diagnostics?.timeline?.[0],
    ).toMatch(/^draft_copy/);
  });

  it("auto-finalizes a mechanically clean draft when runTextPieceHarness times out before review completes", async () => {
    doGenerateMock.mockReset();
    doGenerateMock
      .mockResolvedValueOnce(
        toolCall("draft_copy", {
          caption: "Creators sold 130,000 NFTs without writing minting code.",
        }),
      )
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));

    const result = await runTextPieceHarness({
      brief: "Explain how creators sell NFTs without building minting code",
      channel: "x",
      format: "post",
      verifiedFacts: FACTS,
      brand: { businessName: "NMKR", website: "https://nmkr.io" },
      captionLimit: 255,
      reviewText: vi.fn().mockResolvedValue({
        pass: true,
        craftScore: 9,
        summary: "Clear.",
        findings: [],
        costUsd: 0.01,
        modelId: "anthropic/claude-sonnet-5",
      }),
    });

    expect(result.caption).toBe(
      "Creators sold 130,000 NFTs without writing minting code.",
    );
    expect(result.review).toContain("timed out");
  });

  it("blocks 'Link in the reply' on still posts without a reply link and rejects unlinked waitlist CTAs in text harness", async () => {
    const frame = await makeFrame("#0b0f19");
    const render = vi.fn().mockResolvedValue(rendered(frame, "130,000 NFTs"));
    const steps = script([
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs cleanly. Link in the reply.",
        headline: "130,000 NFTs",
      }),
      toolCall("draft_copy", COPY),
      toolCall("render_html", {
        name: "a.png",
        archetype: "swiss_editorial_poster",
        html: "<div>130,000 NFTs, no code</div>",
        review: "Clean layout",
      }),
      toolCall("inspect_visual", { render: "a.png" }),
      toolCall("render_html", {
        name: "b.png",
        archetype: "metric_data_poster",
        html: "<div>130,000 NFTs, no code</div>",
        review: "Clean layout B",
      }),
      toolCall("inspect_visual", { render: "b.png" }),
      toolCall("finalize_piece", {
        render: "a.png",
        rationale: "Grounded",
        review: "Clean",
      }),
    ]);

    const stillResult = await runPieceHarness({
      mode: "still",
      brief: "Show how creators sold NFTs cleanly",
      channel: "x",
      format: "post",
      width: WIDTH,
      height: HEIGHT,
      verifiedFacts: FACTS,
      allowPhoto: false,
      renderer: renderer({ render }),
      reviewCreative: false,
    });
    expect(steps[1]?.toolNames).toEqual(["draft_copy"]);
    expect(steps[1]?.text).toContain("firstComment holds no link");
    expect(stillResult.copy.caption).toBe(COPY.caption);

    const textSteps = script([
      toolCall("draft_copy", {
        caption: "Join the waitlist to get your free first month.",
      }),
      toolCall("draft_copy", {
        caption: "Creators sold 130,000 NFTs without writing minting code.",
      }),
      toolCall("finalize_text_piece", { review: "Self-contained." }),
    ]);
    const textResult = await runTextPieceHarness({
      brief: "Explain how creators sell NFTs cleanly",
      channel: "x",
      format: "post",
      verifiedFacts: FACTS,
      captionLimit: 255,
      reviewText: false,
    });
    expect(textSteps[1]?.toolNames).toEqual(["draft_copy"]);
    expect(textSteps[1]?.text).toContain("no approved destination URL");
    expect(textResult.caption).toBe(
      "Creators sold 130,000 NFTs without writing minting code.",
    );
  });
});
