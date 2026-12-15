import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  agentGenerateMock,
  renderShortVideoBeatsMock,
  sokoBotModelRequestMock,
} = vi.hoisted(() => ({
  agentGenerateMock: vi.fn(),
  renderShortVideoBeatsMock: vi.fn(),
  sokoBotModelRequestMock: vi.fn(() => ({
    model: { provider: "openai", modelId: "openai/gpt-6.2-sol" },
    providerOptions: {},
  })),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    CMO_CREATIVE_HARNESS_MAX_USD: 0.75,
    AI_GATEWAY_API_KEY: "test-key",
  }),
}));

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: sokoBotModelRequestMock,
}));

vi.mock("@/lib/image-studio/short-video-harness-renderer", async (orig) => {
  const actual =
    await orig<
      typeof import("@/lib/image-studio/short-video-harness-renderer")
    >();
  return {
    ...actual,
    renderShortVideoBeats: renderShortVideoBeatsMock,
  };
});

vi.mock("ai", async (orig) => {
  const actual = await orig<typeof import("ai")>();
  class MockToolLoopAgent {
    private config: {
      tools: Record<string, { execute: (args: unknown) => Promise<unknown> }>;
      prepareStep: (arg: { stepNumber: number }) => {
        activeTools: string[];
        messages: unknown[];
      };
      onStepEnd?: (res: unknown) => void;
      stopWhen: Array<(arg: unknown) => boolean>;
    };
    constructor(config: unknown) {
      this.config = config as MockToolLoopAgent["config"];
    }
    async generate() {
      return await agentGenerateMock(this.config);
    }
  }
  return {
    ...actual,
    ToolLoopAgent: MockToolLoopAgent,
  };
});

import type { CreativeRenderer } from "@/lib/image-studio/creative-harness-renderer";
import {
  runShortVideoPieceHarness,
  SHORT_VIDEO_HARNESS_INSTRUCTIONS,
} from "./cmo-short-video-harness.service";

async function tinyPng(color: string): Promise<Buffer> {
  return await sharp({
    create: { width: 32, height: 56, channels: 3, background: color },
  })
    .png()
    .toBuffer();
}

describe("cmo-short-video-harness.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps instructions free of em dashes and enforces safe-zone rules", () => {
    expect(SHORT_VIDEO_HARNESS_INSTRUCTIONS).not.toMatch(/[—–]/);
    expect(SHORT_VIDEO_HARNESS_INSTRUCTIONS).toContain("website_video_clip");
    expect(SHORT_VIDEO_HARNESS_INSTRUCTIONS).toContain("studio_scene");
    expect(SHORT_VIDEO_HARNESS_INSTRUCTIONS).toContain("inspect_visual");
  });

  it("authors script, rejects hook duplicating caption, renders beats, inspects contact sheet, and finalizes MP4", async () => {
    const posterPng = await tinyPng("#10141c");
    const contactSheetPng = await tinyPng("#202836");
    const mp4 = Buffer.from("fake-mp4-bytes");

    renderShortVideoBeatsMock.mockResolvedValue({
      mp4,
      posterPng,
      contactSheetPng,
      durationSeconds: 15.5,
      beats: [
        {
          index: 0,
          kind: "studio_scene",
          durationSec: 4,
          hash: "h1",
          clipMp4: Buffer.from("b1"),
          keyframePng: posterPng,
          costUsd: 0.036,
          modelUsed: "mai-image-2-7",
        },
        {
          index: 1,
          kind: "website_video_clip",
          durationSec: 4,
          hash: "h2",
          clipMp4: Buffer.from("b2"),
          keyframePng: posterPng,
          costUsd: 0,
        },
        {
          index: 2,
          kind: "site_capture",
          durationSec: 4,
          hash: "h3",
          clipMp4: Buffer.from("b3"),
          keyframePng: posterPng,
          costUsd: 0,
        },
        {
          index: 3,
          kind: "html_card",
          durationSec: 3.5,
          hash: "h4",
          clipMp4: Buffer.from("b4"),
          keyframePng: posterPng,
          costUsd: 0,
        },
      ],
    });

    const stepTools: string[][] = [];
    agentGenerateMock.mockImplementation(async (config) => {
      const runStep = async (
        stepNumber: number,
        toolName: string,
        args: unknown,
      ) => {
        const prepared = config.prepareStep({ stepNumber });
        stepTools.push(prepared.activeTools);
        const out = await config.tools[toolName]!.execute(args);
        config.onStepEnd?.({
          providerMetadata: { gateway: { cost: "0.004" } },
          usage: { inputTokens: 800, outputTokens: 200 },
        });
        return out;
      };

      const badScript = (await runStep(0, "draft_video_script", {
        caption: "Stop chasing agency status updates every Monday morning.",
        hook: "Stop chasing agency status updates",
        voiceover: "Every week founders spend hours chasing agency threads.",
        beats: [
          { kind: "studio_scene", durationSec: 4, scenePrompt: "Desk at dawn" },
          {
            kind: "website_video_clip",
            durationSec: 4,
            videoAsset: "video-1.mp4",
          },
          { kind: "site_capture", durationSec: 4, siteAsset: "site-1.png" },
          { kind: "html_card", durationSec: 3.5, html: "<div>CTA</div>" },
        ],
      })) as { audit: string[] };
      expect(badScript.audit.join(" ")).toContain(
        "repeats the caption opening",
      );

      const goodScript = (await runStep(1, "draft_video_script", {
        caption:
          "Your marketing calendar writes, designs and schedules itself while you approve in one tap.",
        hook: "Zero agency status calls",
        voiceover:
          "Skip Monday agency threads. One plan, crisp visuals, and one-tap approval before anything goes live.",
        beats: [
          {
            kind: "studio_scene",
            durationSec: 4,
            kicker: "MARKETING",
            onScreenText: "Zero agency status calls",
            scenePrompt:
              "Minimal warm desk with brass compass in morning light",
          },
          {
            kind: "website_video_clip",
            durationSec: 4,
            videoAsset: "video-1.mp4",
            onScreenText: "Watch the calendar build",
          },
          {
            kind: "site_capture",
            durationSec: 4,
            siteAsset: "site-1.png",
            onScreenText: "Approve in one tap",
          },
          {
            kind: "html_card",
            durationSec: 3.5,
            html: "<div>Try acme.example</div>",
          },
        ],
      })) as { audit: string[] };
      expect(goodScript.audit).toEqual([]);

      await runStep(2, "render_short_video", {
        review: "First 4-beat cut mixing scene, site video, capture, and CTA",
      });
      await runStep(3, "inspect_visual", { render: "cut-1.mp4" });
      await runStep(4, "finalize_video", {
        rationale:
          "Every beat is distinct, legible at phone width, and safe-zone clear.",
        review:
          "Hook punches cleanly, site video and capture prove product, CTA closes cleanly.",
      });
    });

    const mockRenderer: CreativeRenderer = {
      backend: "browser",
      render: vi.fn(),
      renderBatch: vi.fn(),
    };

    const result = await runShortVideoPieceHarness({
      brief: "Show founders how autonomous marketing replaces agency threads",
      channel: "instagram",
      verifiedFacts: [
        "CMO plans, writes, designs and schedules social posts with owner approval.",
      ],
      assets: { "site-1.png": await tinyPng("#111111") },
      videoAssets: { "video-1.mp4": Buffer.from("mp4-source") },
      renderer: mockRenderer,
    });

    expect(stepTools[0]).toEqual(["draft_video_script"]);
    expect(stepTools[1]).toEqual(["draft_video_script"]);
    expect(stepTools[2]).toEqual(["render_short_video", "draft_video_script"]);
    expect(stepTools[3]).toEqual(["inspect_visual"]);
    expect(stepTools[4]).toEqual(["finalize_video", "render_short_video"]);
    expect(result.mp4).toEqual(mp4);
    expect(result.durationSeconds).toBe(15.5);
    expect(result.manifest.beatKinds).toEqual([
      "studio_scene",
      "website_video_clip",
      "site_capture",
      "html_card",
    ]);
    expect(result.settledUsd).toBeCloseTo(0.02, 4);
  });
});
