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

  it("forces finalize_video instead of a doomed Pass-2 render when <95s remain and audio-sync is clean", async () => {
    const mp4 = Buffer.from("pass1-mp4-bytes");
    const posterPng = await tinyPng("#0a0a0a");
    const sheetPng = await tinyPng("#1a1a1a");
    renderShortVideoBeatsMock.mockResolvedValue({
      mp4,
      posterPng,
      contactSheetPng: sheetPng,
      durationSeconds: 12,
      beats: [
        {
          index: 0,
          kind: "studio_scene",
          durationSec: 4,
          hash: "h1",
          clipMp4: Buffer.from("b1"),
          keyframePng: posterPng,
          costUsd: 0,
        },
        {
          index: 1,
          kind: "site_capture",
          durationSec: 4,
          hash: "h2",
          clipMp4: Buffer.from("b2"),
          keyframePng: posterPng,
          costUsd: 0,
        },
        {
          index: 2,
          kind: "html_card",
          durationSec: 4,
          hash: "h3",
          clipMp4: Buffer.from("b3"),
          keyframePng: posterPng,
          costUsd: 0,
        },
      ],
      audioSyncAudit: {
        voiceoverDurationSec: 10.5,
        totalVideoDurationSec: 12,
        beats: [],
        findings: [],
      },
    });

    const stepTools: string[][] = [];
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      const runStep = async (
        stepNumber: number,
        toolName: string,
        args: Record<string, unknown>,
      ) => {
        const prepared = cfg.prepareStep({ stepNumber });
        stepTools.push(prepared.activeTools);
        const toolDef = cfg.tools[toolName]!;
        const out = await toolDef.execute(args);
        cfg.onStepEnd?.({
          usage: { inputTokens: 800, outputTokens: 200 },
          providerMetadata: { gateway: { cost: 0.005 } },
        });
        return out;
      };

      const drafted = (await runStep(0, "draft_video_script", {
        caption:
          "Your marketing calendar writes, designs and schedules itself while you approve in one tap.",
        hook: "Zero agency status calls",
        voiceover:
          "Skip Monday agency threads. One plan, crisp visuals, and one-tap approval before anything goes live.",
        beats: [
          {
            kind: "website_video_clip",
            durationSec: 4,
            videoAsset: "video-1.mp4",
            onScreenText: "Zero agency status calls",
          },
          {
            kind: "site_capture",
            durationSec: 4,
            siteAsset: "site-1.png",
          },
          {
            kind: "html_card",
            durationSec: 4,
            html: "<div>Try acme.example</div>",
          },
        ],
      })) as { audit: string[] };
      expect(drafted.audit).toEqual([]);
      await runStep(1, "render_short_video", { review: "Pass 1 cut" });
      await runStep(2, "inspect_visual", { render: "cut-1.mp4" });
      const finalized = (await runStep(3, "finalize_video", {
        rationale: "Clean audio sync and legible visuals within time budget.",
        review: "Approved Pass 1 cut.",
      })) as { finalized?: boolean };
      expect(finalized.finalized).toBe(true);
    });

    const mockRenderer: CreativeRenderer = {
      backend: "browser",
      render: vi.fn(),
      renderBatch: vi.fn(),
    };

    // timeoutMs = 80s (< PASS2_MIN_REMAINING_SEC = 95s) simulates tight Lambda budget
    // after Pass 1; even when Claude review flags a p0, prepareStep must force
    // finalize_video and finalize_video must accept the audio-sync-clean cut.
    const result = await runShortVideoPieceHarness({
      brief: "Show founders autonomous marketing",
      channel: "instagram",
      verifiedFacts: ["CMO plans, writes, designs and schedules social posts."],
      assets: { "site-1.png": await tinyPng("#111111") },
      videoAssets: { "video-1.mp4": Buffer.from("mp4-source") },
      renderer: mockRenderer,
      timeoutMs: 80_000,
      reviewFinalVideo: false,
      reviewCreative: async () => ({
        modelId: "anthropic/claude-sonnet-4-6",
        pass: false,
        craftScore: 7,
        summary: "Hook could punch harder",
        findings: [
          {
            severity: "p0",
            category: "hook",
            detail: "Tighten Beat 1 wording",
            fix: "Shorten hook",
          },
        ],
        costUsd: 0.01,
      }),
    });

    expect(stepTools[3]).toEqual(["finalize_video"]);
    expect(result.mp4).toEqual(mp4);
    expect(result.manifest.renders).toBe(1);
  });

  it("auto-finalizes a clean rendered Pass-1 cut when agent.generate aborts on Lambda timeout", async () => {
    const mp4 = Buffer.from("clean-pass1-mp4");
    const posterPng = await tinyPng("#101010");
    const sheetPng = await tinyPng("#202020");
    renderShortVideoBeatsMock.mockResolvedValue({
      mp4,
      posterPng,
      contactSheetPng: sheetPng,
      durationSeconds: 12,
      beats: [
        {
          index: 0,
          kind: "studio_scene",
          durationSec: 4,
          hash: "h1",
          clipMp4: Buffer.from("b1"),
          keyframePng: posterPng,
          costUsd: 0,
        },
        {
          index: 1,
          kind: "site_capture",
          durationSec: 4,
          hash: "h2",
          clipMp4: Buffer.from("b2"),
          keyframePng: posterPng,
          costUsd: 0,
        },
        {
          index: 2,
          kind: "html_card",
          durationSec: 4,
          hash: "h3",
          clipMp4: Buffer.from("b3"),
          keyframePng: posterPng,
          costUsd: 0,
        },
      ],
      audioSyncAudit: {
        voiceoverDurationSec: 10.5,
        totalVideoDurationSec: 12,
        beats: [],
        findings: [],
      },
    });

    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      cfg.prepareStep({ stepNumber: 0 });
      const drafted = (await cfg.tools.draft_video_script!.execute({
        caption:
          "Your marketing calendar writes, designs and schedules itself while you approve in one tap.",
        hook: "Zero agency status calls",
        voiceover:
          "Skip Monday agency threads. One plan, crisp visuals, and one-tap approval before anything goes live.",
        beats: [
          {
            kind: "website_video_clip",
            durationSec: 4,
            videoAsset: "video-1.mp4",
            onScreenText: "Zero agency status calls",
          },
          {
            kind: "site_capture",
            durationSec: 4,
            siteAsset: "site-1.png",
          },
          {
            kind: "html_card",
            durationSec: 4,
            html: "<div>Try acme.example</div>",
          },
        ],
      })) as { audit: string[] };
      expect(drafted.audit).toEqual([]);
      cfg.prepareStep({ stepNumber: 1 });
      await cfg.tools.render_short_video!.execute({ review: "Pass 1 cut" });
      const timeoutErr = new Error("The operation was aborted due to timeout");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    });

    const mockRenderer: CreativeRenderer = {
      backend: "browser",
      render: vi.fn(),
      renderBatch: vi.fn(),
    };

    const result = await runShortVideoPieceHarness({
      brief: "Show founders autonomous marketing",
      channel: "instagram",
      verifiedFacts: ["CMO plans, writes, designs and schedules social posts."],
      assets: { "site-1.png": await tinyPng("#111111") },
      videoAssets: { "video-1.mp4": Buffer.from("mp4-source") },
      renderer: mockRenderer,
      reviewFinalVideo: false,
      reviewCreative: false,
    });

    expect(result.mp4).toEqual(mp4);
    expect(result.manifest.rationale).toContain("Auto-finalized");
    expect(result.manifest.renders).toBe(1);
  });

  it("fails fast with scriptAuditCodes instead of deadlocking once MAX_SCRIPT_DRAFTS is exhausted", async () => {
    const badDraft = {
      caption:
        "Your marketing calendar writes, designs and schedules itself while you approve in one tap.",
      hook: "Zero agency status calls — today",
      voiceover: "Skip Monday agency threads.",
      beats: [
        {
          kind: "site_capture" as const,
          durationSec: 4,
          siteAsset: "site-1.png",
        },
        {
          kind: "html_card" as const,
          durationSec: 4,
          html: "<div>Try acme.example</div>",
        },
        {
          kind: "html_card" as const,
          durationSec: 4,
          html: "<div>Second card</div>",
        },
      ],
    };

    let prepareStepCalls = 0;
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      for (let i = 0; i < 8; i += 1) {
        prepareStepCalls += 1;
        cfg.prepareStep({ stepNumber: i });
        await cfg.tools.draft_video_script!.execute(badDraft);
      }
    });

    const mockRenderer: CreativeRenderer = {
      backend: "browser",
      render: vi.fn(),
      renderBatch: vi.fn(),
    };

    let caught: unknown;
    try {
      await runShortVideoPieceHarness({
        brief: "Show founders autonomous marketing",
        channel: "instagram",
        verifiedFacts: [
          "CMO plans, writes, designs and schedules social posts.",
        ],
        assets: { "site-1.png": await tinyPng("#111111") },
        renderer: mockRenderer,
        reviewFinalVideo: false,
        reviewCreative: false,
      });
    } catch (error) {
      caught = error;
    }

    expect(prepareStepCalls).toBe(6);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("CreativeHarnessRunError");
    expect(
      (caught as { diagnostics?: Record<string, unknown> }).diagnostics,
    ).toEqual(
      expect.objectContaining({
        stage: "script",
        scriptDrafts: 5,
        scriptAuditCodes: expect.arrayContaining([
          "copy_slop",
          "copy_incomplete",
        ]),
      }),
    );
  });

  it("strips optional asset: prefixes on siteAsset, poseAsset, and videoAsset refs during script drafting", async () => {
    const mp4 = Buffer.from("mp4-asset-prefix-ok");
    const poster = await tinyPng("#0d0d0d");
    const sheet = await tinyPng("#1a1a1a");
    renderShortVideoBeatsMock.mockResolvedValueOnce({
      mp4,
      posterPng: poster,
      contactSheetPng: sheet,
      durationSeconds: 12,
      beats: [
        {
          index: 0,
          kind: "website_video_clip",
          durationSec: 4,
          hash: "h1",
          clipMp4: Buffer.from("b1"),
          keyframePng: poster,
          costUsd: 0,
        },
        {
          index: 1,
          kind: "site_capture",
          durationSec: 4,
          hash: "h2",
          clipMp4: Buffer.from("b2"),
          keyframePng: poster,
          costUsd: 0,
        },
        {
          index: 2,
          kind: "html_card",
          durationSec: 4,
          hash: "h3",
          clipMp4: Buffer.from("b3"),
          keyframePng: poster,
          costUsd: 0,
        },
      ],
      audioSyncAudit: {
        voiceoverDurationSec: 9.5,
        totalVideoDurationSec: 12,
        beats: [],
        findings: [],
      },
    });

    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      cfg.prepareStep({ stepNumber: 0 });
      const drafted = (await cfg.tools.draft_video_script!.execute({
        caption:
          "Your marketing calendar writes, designs and schedules itself while you approve in one tap.",
        hook: "Zero agency status calls",
        voiceover:
          "Skip Monday agency threads. One plan, crisp visuals, and one-tap approval before anything goes live.",
        beats: [
          {
            kind: "website_video_clip",
            durationSec: 4,
            videoAsset: "asset:video-1.mp4",
            onScreenText: "Zero agency status calls",
          },
          {
            kind: "site_capture",
            durationSec: 4,
            siteAsset: "asset:site-1.png",
          },
          {
            kind: "character_pose",
            durationSec: 3,
            poseAsset: "asset:char-pose-1.png",
          },
          {
            kind: "html_card",
            durationSec: 3,
            html: "<div>Try acme.example</div>",
          },
        ],
      })) as { audit: string[] };
      expect(drafted.audit).toEqual([]);
      cfg.prepareStep({ stepNumber: 1 });
      await cfg.tools.render_short_video!.execute({ review: "Pass 1 cut" });
      cfg.prepareStep({ stepNumber: 2 });
      await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
      cfg.prepareStep({ stepNumber: 3 });
      await cfg.tools.finalize_video!.execute({
        rationale: "Clean normalized asset refs.",
        review: "All beats clear.",
      });
    });

    const mockRenderer: CreativeRenderer = {
      backend: "browser",
      render: vi.fn(),
      renderBatch: vi.fn(),
    };

    const result = await runShortVideoPieceHarness({
      brief: "Show founders autonomous marketing",
      channel: "instagram",
      verifiedFacts: ["CMO plans, writes, designs and schedules social posts."],
      assets: {
        "site-1.png": await tinyPng("#111111"),
        "char-pose-1.png": await tinyPng("#222222"),
      },
      videoAssets: { "video-1.mp4": Buffer.from("mp4-source") },
      renderer: mockRenderer,
      reviewFinalVideo: false,
      reviewCreative: false,
    });

    expect(result.script.beats[0]?.videoAsset).toBe("video-1.mp4");
    expect(result.script.beats[1]?.siteAsset).toBe("site-1.png");
    expect(result.script.beats[2]?.poseAsset).toBe("char-pose-1.png");
    expect(result.mp4).toEqual(mp4);
  });
});
