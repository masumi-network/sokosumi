import { createHash } from "node:crypto";
import { APICallError } from "ai";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeRenderer } from "@/lib/image-studio/creative-harness-renderer";

const {
  doGenerateMock,
  generateImageMock,
  aiGatewayImageMock,
  sokoBotModelRequestMock,
} = vi.hoisted(() => ({
  doGenerateMock: vi.fn(),
  generateImageMock: vi.fn(),
  aiGatewayImageMock: vi.fn(),
  sokoBotModelRequestMock: vi.fn(),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateImage: generateImageMock,
  };
});

vi.mock("@/lib/ai-gateway-purpose", () => ({
  aiGatewayApiKey: () => "gateway",
  aiGateway: () => ({
    image: aiGatewayImageMock,
  }),
}));

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: sokoBotModelRequestMock,
}));

import {
  CREATIVE_HARNESS_MODEL_ID,
  CREATIVE_HARNESS_PHOTO_MODEL_ID,
  CreativeBudgetLedger,
  CreativeHarnessBudgetError,
  creativeHarnessDimensions,
  generateMusePhoto,
  HARNESS_INSTRUCTIONS,
  readGatewayCostUsd,
  runCreativeHarness,
} from "./cmo-creative-harness.service";

async function makePng(
  width: number,
  height: number,
  rgb: { r: number; g: number; b: number },
): Promise<Buffer> {
  return await sharp({
    create: { width, height, channels: 4, background: { ...rgb, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

function toolCallResponse(
  toolName: string,
  input: Record<string, unknown>,
  cost?: number,
) {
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
    usage: {
      inputTokens: {
        total: 1200,
        noCache: 1000,
        cacheRead: 200,
        cacheWrite: 0,
      },
      outputTokens: { total: 400, text: 400, reasoning: 0 },
    },
    warnings: [],
    ...(cost !== undefined
      ? { providerMetadata: { gateway: { cost: String(cost) } } }
      : {}),
  };
}

describe("cmo-creative-harness.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiGatewayImageMock.mockReturnValue("mock-muse-model");
    sokoBotModelRequestMock.mockReturnValue({
      model: {
        specificationVersion: "v3",
        provider: "mock-gateway",
        modelId: CREATIVE_HARNESS_MODEL_ID,
        supportedUrls: {},
        doGenerate: doGenerateMock,
        doStream: vi.fn(),
      },
      maxRetries: 0,
      providerOptions: {
        gateway: { zeroDataRetention: true, disallowPromptTraining: true },
      },
    });
  });

  it("settles each hold once even if a later failure retries with no metadata", () => {
    const ledger = new CreativeBudgetLedger(0.08);
    const hold = ledger.reserve(1, "photo", 0.03);
    const first = ledger.settleUsd(hold, 0.011, 10);
    const duplicate = ledger.settle({ ...hold }, undefined, undefined, 20);
    expect(duplicate).toBe(first);
    expect(ledger.charges()).toEqual([first]);
    expect(ledger.settledUsd()).toBe(0.011);
    expect(ledger.remainingUsd()).toBe(0.069);
  });

  it("retains provider costs but caps settlement at the quote", () => {
    const ledger = new CreativeBudgetLedger(0.08);
    ledger.settleUsd(ledger.reserve(1, "voiceover", 0.03), 0.03, 10);
    ledger.settleUsd(ledger.reserve(2, "avatar", 0.05), 0.08, 20);
    expect(ledger.charges().map((charge) => charge.settledUsd)).toEqual([
      0.03, 0.08,
    ]);
    expect(ledger.settledUsd()).toBe(0.08);
    expect(ledger.spentOrHeldUsd()).toBe(0.08);
    expect(ledger.remainingUsd()).toBe(0);
    expect(() => ledger.reserve(3, "repair", 0.01)).toThrow(
      CreativeHarnessBudgetError,
    );
  });

  it("keeps the single reported Muse charge when its image cannot decode", async () => {
    const ledger = new CreativeBudgetLedger(0.08);
    generateImageMock.mockResolvedValueOnce({
      image: { uint8Array: Buffer.from("invalid png") },
      providerMetadata: { gateway: { cost: "0.012" } },
    });
    await expect(
      generateMusePhoto(ledger, 1, {
        prompt: "A market stall",
        aspectRatio: "4:5",
        abortSignal: new AbortController().signal,
      }),
    ).rejects.toThrow();
    expect(ledger.charges()).toMatchObject([
      { kind: CREATIVE_HARNESS_PHOTO_MODEL_ID, settledUsd: 0.012 },
    ]);
    expect(ledger.settledUsd()).toBe(0.012);
  });

  it("releases the Muse hold when Gateway refuses the request", async () => {
    const ledger = new CreativeBudgetLedger(0.08);
    generateImageMock.mockRejectedValueOnce(
      new APICallError({
        message: "Invalid prompt",
        url: "https://ai-gateway.vercel.sh",
        requestBodyValues: {},
        statusCode: 422,
      }),
    );
    await expect(
      generateMusePhoto(ledger, 1, {
        prompt: "A market stall",
        aspectRatio: "4:5",
        abortSignal: new AbortController().signal,
      }),
    ).rejects.toThrow("Invalid prompt");
    expect(ledger.charges()).toMatchObject([{ settledUsd: 0 }]);
    expect(ledger.remainingUsd()).toBe(0.08);
  });

  it("parses valid Gateway costs and rejects empty, whitespace, or non-numeric values", () => {
    expect(readGatewayCostUsd({ gateway: { cost: 0.015 } })).toBe(0.015);
    expect(readGatewayCostUsd({ gateway: { cost: "0.0042" } })).toBe(0.0042);
    expect(readGatewayCostUsd({ gateway: { cost: 0 } })).toBe(0);
    expect(readGatewayCostUsd({ gateway: { cost: "0" } })).toBe(0);

    expect(readGatewayCostUsd({ gateway: { cost: "" } })).toBeNull();
    expect(readGatewayCostUsd({ gateway: { cost: "   " } })).toBeNull();
    expect(readGatewayCostUsd({ gateway: { cost: null } })).toBeNull();
    expect(readGatewayCostUsd({ gateway: { cost: undefined } })).toBeNull();
    expect(readGatewayCostUsd({ gateway: { cost: false } })).toBeNull();
    expect(readGatewayCostUsd({ gateway: { cost: [] } })).toBeNull();
    expect(readGatewayCostUsd({ gateway: { cost: -0.01 } })).toBeNull();
    expect(readGatewayCostUsd({ gateway: { cost: "NaN" } })).toBeNull();
  });

  it("maps aspect ratios and social channels to exact artboard dimensions", () => {
    expect(creativeHarnessDimensions("16:9")).toEqual({
      width: 1600,
      height: 900,
    });
    expect(creativeHarnessDimensions("4:5")).toEqual({
      width: 1080,
      height: 1350,
    });
    expect(creativeHarnessDimensions(undefined, "x")).toEqual({
      width: 1600,
      height: 900,
    });
    expect(creativeHarnessDimensions(undefined, "instagram")).toEqual({
      width: 1080,
      height: 1350,
    });
    expect(creativeHarnessDimensions(undefined, undefined)).toEqual({
      width: 1200,
      height: 1200,
    });
  });

  it("enforces mandatory 2-option layout + inspect + side-by-side vision pick and settles exact Gateway spend", async () => {
    const photoPng = await makePng(600, 600, { r: 200, g: 120, b: 40 });
    const optionAPng = await makePng(1600, 900, { r: 20, g: 40, b: 80 });
    const optionBPng = await makePng(1600, 900, { r: 10, g: 140, b: 90 });

    generateImageMock.mockResolvedValue({
      image: { uint8Array: new Uint8Array(photoPng) },
      providerMetadata: { gateway: { cost: "0.01" } },
    });

    const renderMock = vi
      .fn()
      .mockResolvedValueOnce({
        png: optionAPng,
        hash: createHash("sha256").update(optionAPng).digest("hex"),
        metrics: {
          width: 1600,
          height: 900,
          images: 1,
          missing: 0,
          issues: [],
          copy: "Option A",
        },
      })
      .mockResolvedValueOnce({
        png: optionBPng,
        hash: createHash("sha256").update(optionBPng).digest("hex"),
        metrics: {
          width: 1600,
          height: 900,
          images: 1,
          missing: 0,
          issues: [],
          copy: "Option B",
        },
      });

    const renderer: CreativeRenderer = {
      backend: "sandbox",
      render: renderMock,
      renderBatch: vi.fn(),
    };

    const recordedSteps: Array<{
      toolNames: string[];
      fileCount: number;
      providerOptions: unknown;
    }> = [];

    const scripted = [
      toolCallResponse(
        "generate_photo",
        {
          filename: "scene.png",
          prompt: "Editorial workshop table in morning window light",
          aspectRatio: "16:9",
        },
        0.006,
      ),
      toolCallResponse(
        "write_html_and_render_png",
        {
          filename: "option-a.png",
          html: '<div style="width:1600px;height:900px"><img src="asset:scene.png"/><h1>Option A</h1></div>',
          width: 1600,
          height: 900,
          review: "First editorial split layout",
        },
        0.012,
      ),
      toolCallResponse("inspect_png", { filename: "option-a.png" }, 0.003),
      toolCallResponse(
        "write_html_and_render_png",
        {
          filename: "option-b.png",
          html: '<div style="width:1600px;height:900px"><img src="asset:scene.png"/><h1>Option B</h1></div>',
          width: 1600,
          height: 900,
          review:
            "Option A headline was small at 375px; test bold asymmetric poster layout",
        },
        0.015,
      ),
      toolCallResponse("inspect_png", { filename: "option-b.png" }, 0.003),
      toolCallResponse(
        "finalize_visual",
        {
          imagePath: "option-b.png",
          rationale: "Stronger focal hierarchy at mobile scale",
          review: "Option B reads cleanly at 375px with sharper contrast",
          winningDifference:
            "Larger typographic scale and full-bleed framing outperform Option A",
        },
        0.008,
      ),
    ];

    let stepIndex = 0;
    doGenerateMock.mockImplementation(
      async (params: Record<string, unknown>) => {
        const prompt =
          (params.prompt as Array<{ role: string; content: unknown }>) ?? [];
        const userMessage = prompt.find((entry) => entry.role === "user");
        const parts = Array.isArray(userMessage?.content)
          ? (userMessage.content as Array<{ type: string }>)
          : [];
        const toolDefs = Array.isArray(params.tools)
          ? (params.tools as Array<{ name: string }>).map((t) => t.name)
          : [];
        recordedSteps.push({
          toolNames: toolDefs,
          fileCount: parts.filter((part) => part.type === "file").length,
          providerOptions: params.providerOptions,
        });
        return scripted[stepIndex++]!;
      },
    );

    const result = await runCreativeHarness({
      jobId: "job-creative-1",
      brief: "Announce faster invoice reconciliation for operations teams",
      headline: "Close books in 12 minutes",
      channel: "x",
      designKind: "launch_graphic",
      width: 1600,
      height: 900,
      allowPhoto: true,
      brand: {
        businessName: "Acme Ledger",
        colours: ["#111111", "#2266EE"],
        fonts: ["Helvetica Neue"],
        darkSurface: false,
      },
      maxUsd: 0.25,
      renderer,
    });

    // Verify model request configuration and provider options.
    expect(sokoBotModelRequestMock).toHaveBeenCalledWith({
      role: "agent",
      model: CREATIVE_HARNESS_MODEL_ID,
      purpose: "cmo",
    });
    expect(aiGatewayImageMock).toHaveBeenCalledWith(
      CREATIVE_HARNESS_PHOTO_MODEL_ID,
    );
    expect(recordedSteps[0]?.providerOptions).toMatchObject({
      gateway: { zeroDataRetention: true, disallowPromptTraining: true },
      openai: {
        reasoningEffort: "low",
        parallelToolCalls: false,
        store: false,
      },
    });

    // Verify deterministic state machine across all 6 steps:
    // Step 1 (start): generate_photo + write_html_and_render_png, 0 images
    expect(recordedSteps[0]?.toolNames.sort()).toEqual([
      "generate_photo",
      "write_html_and_render_png",
    ]);
    expect(recordedSteps[0]?.fileCount).toBe(0);
    // Step 2 (after photo): write_html_and_render_png only, photo attached (1 file)
    expect(recordedSteps[1]?.toolNames).toEqual(["write_html_and_render_png"]);
    expect(recordedSteps[1]?.fileCount).toBe(1);
    // Step 3 (after Option A): inspect_png only, 0 files
    expect(recordedSteps[2]?.toolNames).toEqual(["inspect_png"]);
    expect(recordedSteps[2]?.fileCount).toBe(0);
    // Step 4 (mandatory Option B challenge): write_html_and_render_png only, Option A attached (1 file)
    expect(recordedSteps[3]?.toolNames).toEqual(["write_html_and_render_png"]);
    expect(recordedSteps[3]?.fileCount).toBe(1);
    // Step 5 (after Option B): inspect_png only, 0 files
    expect(recordedSteps[4]?.toolNames).toEqual(["inspect_png"]);
    expect(recordedSteps[4]?.fileCount).toBe(0);
    // Step 6 (side-by-side pick): finalize_visual + optional 3rd render, BOTH Option A & Option B attached (2 files!)
    expect(recordedSteps[5]?.toolNames.sort()).toEqual([
      "finalize_visual",
      "write_html_and_render_png",
    ]);
    expect(recordedSteps[5]?.fileCount).toBe(2);

    // Verify final output and exact settled Gateway cost (0.01 + 0.006 + 0.012 + 0.003 + 0.015 + 0.003 + 0.008 = 0.057).
    expect(result.winningFilename).toBe("option-b.png");
    expect(result.png.equals(optionBPng)).toBe(true);
    expect(result.renders).toBe(2);
    expect(result.usedPhoto).toBe(true);
    expect(result.totalUsd).toBeCloseTo(0.057, 6);
    expect(result.settledUsd).toBeCloseTo(0.057, 6);
    expect(result.manifest.charges).toHaveLength(7);
  });

  it("throws CreativeHarnessBudgetError BEFORE dispatching a model call when maxUsd would be exceeded", async () => {
    const renderer: CreativeRenderer = {
      backend: "sandbox",
      render: vi.fn(),
      renderBatch: vi.fn(),
    };

    await expect(
      runCreativeHarness({
        brief: "Tiny budget check",
        width: 1200,
        height: 1200,
        allowPhoto: false,
        maxUsd: 0.01,
        renderer,
      }),
    ).rejects.toThrow(CreativeHarnessBudgetError);

    expect(doGenerateMock).not.toHaveBeenCalled();
  });

  it("keeps full conservative hold when providerMetadata.gateway.cost is missing", async () => {
    const optionAPng = await makePng(1200, 1200, { r: 30, g: 30, b: 30 });
    const optionBPng = await makePng(1200, 1200, { r: 60, g: 60, b: 60 });
    const renderMock = vi
      .fn()
      .mockResolvedValueOnce({
        png: optionAPng,
        hash: createHash("sha256").update(optionAPng).digest("hex"),
        metrics: {
          width: 1200,
          height: 1200,
          images: 0,
          missing: 0,
          issues: [],
          copy: "A",
        },
      })
      .mockResolvedValueOnce({
        png: optionBPng,
        hash: createHash("sha256").update(optionBPng).digest("hex"),
        metrics: {
          width: 1200,
          height: 1200,
          images: 0,
          missing: 0,
          issues: [],
          copy: "B",
        },
      });

    // Omit Gateway cost on step 1 -> full conservative hold (~$0.07) must be retained!
    doGenerateMock
      .mockResolvedValueOnce(
        toolCallResponse("write_html_and_render_png", {
          filename: "a.png",
          html: "<div>A</div>",
          width: 1200,
          height: 1200,
          review: "A",
        }),
      )
      .mockResolvedValueOnce(
        toolCallResponse("inspect_png", { filename: "a.png" }, 0.002),
      )
      .mockResolvedValueOnce(
        toolCallResponse(
          "write_html_and_render_png",
          {
            filename: "b.png",
            html: "<div>B</div>",
            width: 1200,
            height: 1200,
            review: "B",
          },
          0.01,
        ),
      )
      .mockResolvedValueOnce(
        toolCallResponse("inspect_png", { filename: "b.png" }, 0.002),
      )
      .mockResolvedValueOnce(
        toolCallResponse(
          "finalize_visual",
          {
            imagePath: "a.png",
            rationale: "A cleaner",
            review: "A holds contrast",
            winningDifference: "A avoids overlap",
          },
          0.005,
        ),
      );

    const result = await runCreativeHarness({
      brief: "Missing cost metadata test",
      width: 1200,
      height: 1200,
      allowPhoto: false,
      maxUsd: 0.5,
      renderer: {
        backend: "sandbox",
        render: renderMock,
        renderBatch: vi.fn(),
      },
    });

    expect(result.manifest.charges[0]?.costReported).toBe(false);
    expect(result.manifest.charges[0]?.settledUsd).toBe(
      result.manifest.charges[0]?.holdUsd,
    );
    expect(result.totalUsd).toBeGreaterThan(0.05);
  });

  it("includes asset dimensions, descriptions, brand tone/summary, and anti-wireframe rules in harness prompts", async () => {
    expect(HARNESS_INSTRUCTIONS).toContain("asset:logo.png");
    expect(HARNESS_INSTRUCTIONS).toContain("asset:site-*.png");
    expect(HARNESS_INSTRUCTIONS).toContain("barebones wireframe rectangles");
    expect(HARNESS_INSTRUCTIONS).not.toContain("—");

    const logoPng = await makePng(320, 120, { r: 10, g: 10, b: 10 });
    const sitePng = await makePng(1280, 800, { r: 240, g: 240, b: 245 });
    const optionPng = await makePng(1200, 1200, { r: 20, g: 30, b: 40 });
    const renderMock = vi.fn().mockResolvedValue({
      png: optionPng,
      hash: createHash("sha256").update(optionPng).digest("hex"),
      metrics: {
        width: 1200,
        height: 1200,
        textNodes: 2,
        overflowCount: 0,
        brokenImages: 0,
        clippedElements: 0,
      },
    });

    doGenerateMock
      .mockResolvedValueOnce(
        toolCallResponse(
          "write_html_and_render_png",
          {
            filename: "a.png",
            html: '<div><img src="asset:logo.png" /><img src="asset:site-1.png" /></div>',
            width: 1200,
            height: 1200,
            review: "A uses real logo and site capture",
          },
          0.01,
        ),
      )
      .mockResolvedValueOnce(
        toolCallResponse("inspect_png", { filename: "a.png" }, 0.002),
      )
      .mockResolvedValueOnce(
        toolCallResponse(
          "write_html_and_render_png",
          {
            filename: "b.png",
            html: '<div><img src="asset:logo.png" /></div>',
            width: 1200,
            height: 1200,
            review: "B tests typography-led lockup",
          },
          0.01,
        ),
      )
      .mockResolvedValueOnce(
        toolCallResponse("inspect_png", { filename: "b.png" }, 0.002),
      )
      .mockResolvedValueOnce(
        toolCallResponse(
          "finalize_visual",
          {
            imagePath: "a.png",
            rationale: "A uses real screenshot proof",
            review: "Clean contrast",
            winningDifference: "Shows actual product interface",
          },
          0.005,
        ),
      );

    await runCreativeHarness({
      brief: "Show the live approval queue",
      width: 1200,
      height: 1200,
      allowPhoto: false,
      brand: {
        businessName: "Acme Labs",
        website: "https://acme.example",
        colours: ["#111111", "#6c5ce7"],
        fonts: ["Inter"],
        voiceTone: "Direct, founder-led",
        contentLanguage: "German",
        voiceExamples: ["Prüfe deine Freigaben."],
        voiceNeverSay: ["Ganz ohne Risiko"],
        offer: {
          what: "Testzugang",
          why: "Vorab prüfen",
          proof: ["Täglich kündbar"],
          action: "Jetzt starten",
        },
        brandSummary: "Automated workflow QA for engineering teams.",
        brandVideos: [
          {
            name: "video-1.mp4",
            title: "Approval queue\n walkthrough",
            fileId: "file-video-1",
            durationSec: 12.4,
            width: 1280,
            height: 720,
            pageUrl: "https://acme.example/",
          },
          {
            name: "video-2.webm",
            title: "",
            fileId: "file-video-2",
            durationSec: null,
            width: null,
            height: null,
            pageUrl: "https://acme.example/pricing",
          },
        ],
      },
      assets: {
        "logo.png": logoPng,
        "site-1.png": sitePng,
      },
      assetDescriptions: {
        "logo.png": "Official brand logo mark",
        "site-1.png": "Real product/website capture: Homepage",
      },
      maxUsd: 0.5,
      renderer: {
        backend: "sandbox",
        render: renderMock,
        renderBatch: vi.fn(),
      },
    });

    const firstStepCall = doGenerateMock.mock.calls[0]?.[0] as {
      prompt?: Array<{
        role: string;
        content: Array<{ type: string; text?: string }>;
      }>;
    };
    const userMsg = firstStepCall.prompt?.find((m) => m.role === "user");
    const promptText = (userMsg?.content ?? [])
      .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
      .join("\n");

    expect(promptText).toContain("Website: https://acme.example");
    expect(promptText).toContain("Voice tone: Direct, founder-led");
    expect(promptText).toContain("Write all audience-facing words in German");
    expect(promptText).toContain("Voice examples: Prüfe deine Freigaben.");
    expect(promptText).toContain("Never say: Ganz ohne Risiko");
    expect(promptText).toContain("Offer: Testzugang");
    expect(promptText).toContain("Vorab prüfen");
    expect(promptText).toContain("Täglich kündbar");
    expect(promptText).toContain("Jetzt starten");
    expect(promptText).toContain(
      "Brand summary: Automated workflow QA for engineering teams.",
    );
    expect(promptText).toContain(
      [
        "Videos on the brand's website (real product footage; only a registered video-poster still can be placed):",
        "- video-1.mp4 (12s, 1280x720): Approval queue walkthrough",
        "- video-2.webm: untitled",
      ].join("\n"),
    );
    expect(promptText).toContain(
      "- asset:logo.png (320x120): Official brand logo mark",
    );
    expect(promptText).toContain(
      "- asset:site-1.png (1280x800): Real product/website capture: Homepage",
    );
  });
});
