import sharp from "sharp";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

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

// The real one downloads ffmpeg on Linux. The footage here is not a video, so
// it could not be read either way.
vi.mock("@/lib/ffmpeg", async (orig) => ({
  ...(await orig<typeof import("@/lib/ffmpeg")>()),
  readFfmpegLog: vi.fn(async () => {
    throw new Error("Not a video");
  }),
}));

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

import * as footage from "@/lib/cmo-video-format/footage";
import {
  type CreativeRenderer,
  CreativeRendererUnavailable,
} from "@/lib/image-studio/creative-harness-renderer";
import * as gateway from "@/lib/image-studio/video-gateway-fallback";
import { VoiceoverRefusedError } from "@/lib/soko-bot/voiceover";
import { planHeyGenClips } from "./cmo-short-video-audio.service";
import {
  clampBeatText,
  pickShortVideoClosing,
  runShortVideoPieceHarness,
  type ShortVideoHarnessInput,
  type ShortVideoScript,
  shortVideoInstructions,
} from "./cmo-short-video-harness.service";

async function tinyPng(color: string): Promise<Buffer> {
  return await sharp({
    create: { width: 32, height: 56, channels: 3, background: color },
  })
    .png()
    .toBuffer();
}

async function shortVideoFixture(syncProblem?: string): Promise<{
  input: ShortVideoHarnessInput;
  draft: ShortVideoScript;
}> {
  const png = await tinyPng("#101010");
  renderShortVideoBeatsMock.mockImplementation(async ({ beats }) => ({
    mp4: Buffer.from("mp4"),
    posterPng: png,
    contactSheetPng: png,
    durationSeconds: 12,
    beats,
    audioSyncAudit: {
      beats: [],
      findings: syncProblem ? [{ severity: "p0", message: syncProblem }] : [],
    },
  }));
  return {
    input: {
      brief: "Show how to plan the week",
      channel: "instagram",
      verifiedFacts: ["Plan the week together."],
      videoAssets: { "video-1.mp4": Buffer.from("footage") },
      renderer: { backend: "sandbox", render: vi.fn(), renderBatch: vi.fn() },
      reviewFinalVideo: false,
      reviewCreative: false,
    },
    draft: {
      caption: "Wir planen die Woche gemeinsam.",
      hook: "Alles im Blick",
      voiceover: "Am Montag planen wir gemeinsam die ganze Woche.",
      beats: [
        {
          kind: "website_video_clip",
          durationSec: 4,
          videoAsset: "video-1.mp4",
        },
        {
          kind: "website_video_clip",
          durationSec: 4,
          videoAsset: "video-1.mp4",
          clipStartSec: 4,
        },
        { kind: "html_card", durationSec: 4, html: "<div>Los geht's</div>" },
      ],
    },
  };
}

const narration = {
  voiceoverAudio: Buffer.from("audio"),
  durationSeconds: 10,
  wordTimings: [],
  sentenceTimings: [],
  costUsd: 0.01,
};

const videoVerdict = {
  modelId: "reviewer",
  pass: true,
  craftScore: 9,
  summary: "Clean",
  findings: [],
  costUsd: 0.01,
};

describe("cmo-short-video-harness.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps instructions free of em dashes and enforces safe-zone rules", () => {
    expect(shortVideoInstructions()).not.toMatch(/[—–]/);
    expect(shortVideoInstructions()).not.toContain("plain-English");
    expect(shortVideoInstructions()).toContain("website_video_clip");
    expect(shortVideoInstructions()).toContain("studio_scene");
    expect(shortVideoInstructions()).toContain("inspect_visual");
  });

  it.each([
    { referenceShortVideos: true, maxUsd: 1.065, holdUsd: 1, fallback: true },
    {
      referenceShortVideos: true,
      maxUsd: 1.064,
      holdUsd: 0.32,
      fallback: false,
    },
    { referenceShortVideos: false, maxUsd: 2.2, holdUsd: 0.32, fallback: true },
    {
      referenceShortVideos: false,
      maxUsd: 0.361,
      holdUsd: 0.32,
      fallback: true,
    },
  ])(
    "keeps the B-roll reserve and fallback versioned at $maxUsd USD with reference editor $referenceShortVideos",
    async ({ referenceShortVideos, maxUsd, holdUsd, fallback }) => {
      const { input, draft } = await shortVideoFixture();
      draft.beats[0] = {
        kind: "ai_video_clip",
        videoPrompt: "Pan over this week's planner",
        durationSec: 4,
      };
      const shots = ["Overhead push", "Screen", "End card"].map(
        (direction) => ({ direction }),
      );
      const generate = vi
        .spyOn(gateway, "generateGatewayVideoClip")
        .mockResolvedValue({
          bytes: Buffer.from("new footage"),
          mediaType: "video/mp4",
          costUsd: 0.3,
          modelId: gateway.GATEWAY_VIDEO_FALLBACK_MODEL_ID,
        });
      onTestFinished(() => {
        generate.mockRestore();
      });
      agentGenerateMock.mockImplementationOnce(async ({ tools }) => {
        const { draft_video_script, render_short_video, inspect_visual } =
          tools;
        expect((await draft_video_script.execute(draft)).audit).toEqual([]);
        for (const cut of [1, 2]) {
          const result = await render_short_video.execute({
            review: "Check timing.",
          });
          expect(result.error).toBeUndefined();
          await inspect_visual.execute({ render: "cut-" + cut + ".mp4" });
        }
      });
      const result = await runShortVideoPieceHarness({
        ...input,
        maxUsd,
        referenceShortVideos,
        reference: referenceShortVideos
          ? {
              id: "ref1",
              durationSec: 12,
              cutTimes: [4, 8],
              needsPresenter: false,
              productDemo: false,
              guide: "",
              shots,
            }
          : undefined,
      });
      expect(generate).toHaveBeenCalledTimes(1);
      const [request] = generate.mock.calls[0]!;
      if (referenceShortVideos)
        expect(request.prompt).toContain("Overhead push");
      expect(request).not.toHaveProperty("reference");
      expect(request.aspectRatio).toBe("9:16");
      expect(request.modelId).toBe(
        fallback ? undefined : gateway.GATEWAY_VIDEO_FALLBACK_MODEL_ID,
      );
      expect(result.manifest.charges).toContainEqual(
        expect.objectContaining({ kind: "video/ai-video-clip", holdUsd }),
      );
      expect(renderShortVideoBeatsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          referenceShots: referenceShortVideos ? shots : undefined,
        }),
      );
    },
  );

  it.each([false, true])(
    "only the reference editor stops before rendering on any failed prewarm (%s)",
    async (referenceShortVideos) => {
      const { input, draft } = await shortVideoFixture();
      const generateAiVideoClip = vi
        .fn()
        .mockRejectedValue(new Error("clip unavailable"));
      agentGenerateMock.mockImplementationOnce(async ({ tools }) => {
        const { draft_video_script, render_short_video, inspect_visual } =
          tools;
        const candidate = {
          ...draft,
          beats: [
            {
              kind: "ai_video_clip",
              videoPrompt: "Pan over a planner",
              durationSec: 4,
            },
            ...draft.beats.slice(1),
          ],
        };
        expect((await draft_video_script.execute(candidate)).audit).toEqual([]);
        const first = await render_short_video.execute({
          review: "Try a pan.",
        });
        if (referenceShortVideos) {
          expect(first.error).toContain("clip unavailable");
          expect(renderShortVideoBeatsMock).not.toHaveBeenCalled();
          await render_short_video.execute({
            review: "Use the existing footage.",
            beats: draft.beats,
          });
        } else {
          expect(first.error).toBeUndefined();
          const render = renderShortVideoBeatsMock.mock.calls[0]![0];
          const [request] = generateAiVideoClip.mock.calls[0]!;
          await expect(render.generateAiVideoClip(request)).rejects.toThrow(
            "clip unavailable",
          );
        }
        await inspect_visual.execute({ render: "cut-1.mp4" });
      });
      await runShortVideoPieceHarness({
        ...input,
        referenceShortVideos,
        generateAiVideoClip,
        maxUsd: 2.2,
      });
      expect(generateAiVideoClip).toHaveBeenCalledTimes(1);
    },
  );

  it("checks the combined audio and footage budget before starting either job", async () => {
    const { input, draft } = await shortVideoFixture();
    const prepareAudioAndCharacter = vi.fn().mockResolvedValue(narration);
    const generateAiVideoClip = vi.fn();
    agentGenerateMock.mockImplementationOnce(async ({ tools }) => {
      const { draft_video_script, render_short_video, inspect_visual } = tools;
      const candidate = {
        ...draft,
        beats: [
          {
            kind: "ai_video_clip",
            videoPrompt: "Pan over a planner",
            durationSec: 4,
          },
          ...draft.beats.slice(1),
        ],
      };
      expect((await draft_video_script.execute(candidate)).audit).toEqual([]);
      const rejected = await render_short_video.execute({
        review: "Check timing.",
      });
      expect(rejected.error).toContain("Budget is too tight");
      expect(prepareAudioAndCharacter).not.toHaveBeenCalled();
      expect(generateAiVideoClip).not.toHaveBeenCalled();
      await render_short_video.execute({
        review: "Use existing video",
        beats: draft.beats,
      });
      await inspect_visual.execute({ render: "cut-1.mp4" });
    });
    await runShortVideoPieceHarness({
      ...input,
      referenceShortVideos: true,
      maxUsd: 0.365,
      prepareAudioAndCharacter,
      generateAiVideoClip,
    });
    expect(prepareAudioAndCharacter).toHaveBeenCalledTimes(1);
    expect(generateAiVideoClip).not.toHaveBeenCalled();
  });

  it("applies the brand language and rejects banned wording before synthesis and on beat repairs", async () => {
    const { input, draft } = await shortVideoFixture();
    const prepareVoiceover = vi.fn().mockResolvedValue(narration);
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      const prompt = cfg.prepareStep({ stepNumber: 0 }).messages[0].content[0]
        .text;
      expect(prompt).toContain("German (de)");
      expect(prompt).toContain("on-screen text and voiceover");
      expect(prompt).toContain("Never say: sofort reich");
      expect(prompt).toContain("Voice examples: Bleib dran.");
      expect(prompt.split("Bleib dran.")).toHaveLength(2);
      expect(prompt).toContain("Offer: Wochenplan");
      expect(prompt).toContain("DO NOT repeat");
      expect(prompt).toContain("Tipps für Montag");
      const { draft_video_script, render_short_video, inspect_visual } =
        cfg.tools;
      expect(draft_video_script.inputSchema.safeParse(draft).success).toBe(
        true,
      );
      expect(
        draft_video_script.inputSchema.safeParse({
          ...draft,
          hook: "x".repeat(49),
        }).success,
      ).toBe(false);
      expect(
        draft_video_script.inputSchema.safeParse({
          ...draft,
          voiceover: "x".repeat(601),
        }).success,
      ).toBe(false);
      for (const field of ["caption", "hook", "voiceover"]) {
        const result = await draft_video_script.execute({
          ...draft,
          [field]: "So wirst du SOFORT reich.",
        });
        expect(result.audit.join(" ")).toContain(
          'banned phrase "sofort reich"',
        );
      }
      const beats = draft.beats.map((beat, index) =>
        index === 0 ? { ...beat, onScreenText: "Sofort reich!" } : beat,
      );
      const badOverlay = await draft_video_script.execute({ ...draft, beats });
      expect(badOverlay.audit.join(" ")).toContain("sofort reich");
      expect(prepareVoiceover).not.toHaveBeenCalled();
      const clean = await draft_video_script.execute(draft);
      expect(clean.audit).toEqual([]);
      const badRepair = await render_short_video.execute({
        review: "Change CTA",
        beats: draft.beats.map((beat) =>
          beat.kind === "html_card"
            ? { ...beat, html: "<div>Sofort <b>reich</b></div>" }
            : beat,
        ),
      });
      expect(badRepair.error).toContain("sofort reich");
      const svgRepair = await render_short_video.execute({
        review: "SVG CTA",
        beats: draft.beats.map((beat) =>
          beat.kind === "html_card"
            ? {
                ...beat,
                html: "<svg><text>Sof&#111;rt <tspan>reich</tspan></text></svg>",
              }
            : beat,
        ),
      });
      expect(svgRepair.error).toContain("sofort reich");
      expect(renderShortVideoBeatsMock).not.toHaveBeenCalled();
      await render_short_video.execute({ review: "Keep the original" });
      await inspect_visual.execute({ render: "cut-1.mp4" });
    });
    const result = await runShortVideoPieceHarness({
      ...input,
      languageCode: "de",
      brand: {
        businessName: "Planer",
        contentLanguage: "German",
        voiceNeverSay: ["sofort reich"],
        voiceExamples: ["Bleib dran."],
        offer: {
          what: "Wochenplan",
          why: "Zeit sparen",
          action: "Loslegen",
          proof: [],
        },
      },
      recentPieces: ["Tipps für Montag"],
      prepareVoiceover,
    });
    expect(result.script.voiceover).toBe(draft.voiceover);
    expect(prepareVoiceover).toHaveBeenCalledTimes(1);
  });

  it("commits only matching narration and script across failed drafts", async () => {
    const { input, draft } = await shortVideoFixture();
    const prepareVoiceover = vi
      .fn()
      .mockRejectedValueOnce(new VoiceoverRefusedError("503"))
      .mockResolvedValueOnce({
        ...narration,
        voiceoverAudio: Buffer.alloc(0),
        costUsd: 0,
      })
      .mockResolvedValueOnce(narration)
      .mockRejectedValueOnce(new VoiceoverRefusedError("503"));
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      const { draft_video_script, render_short_video, inspect_visual } =
        cfg.tools;
      await expect(draft_video_script.execute(draft)).rejects.toThrow("503");
      expect(cfg.prepareStep({ stepNumber: 1 }).activeTools).toEqual([
        "draft_video_script",
      ]);
      expect((await draft_video_script.execute(draft)).error).toContain(
        "empty",
      );
      expect((await render_short_video.execute({})).error).toContain(
        "draft_video_script",
      );
      expect(renderShortVideoBeatsMock).not.toHaveBeenCalled();
      await draft_video_script.execute(draft);
      await expect(
        draft_video_script.execute({
          ...draft,
          voiceover: "Wir nehmen uns morgen Zeit.",
        }),
      ).rejects.toThrow("503");
      await render_short_video.execute({});
      await inspect_visual.execute({ render: "cut-1.mp4" });
    });
    const result = await runShortVideoPieceHarness({
      ...input,
      prepareVoiceover,
    });
    expect(result.script.voiceover).toBe(draft.voiceover);
    expect(renderShortVideoBeatsMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ voiceoverAudio: narration.voiceoverAudio }),
    );
    expect(result.settledUsd).toBeCloseTo(0.01);
  });

  it("saves the decoded visible copy of each beat without styles or hidden SVG titles", async () => {
    const { input, draft } = await shortVideoFixture();
    draft.beats[0]!.kicker = "Planung";
    draft.beats[1]!.subline = "Montag";
    draft.beats[2]!.html =
      "<style>text{fill:red}</style><svg><title>Hidden</title><text>Los <tspan>geht&#39;s</tspan></text></svg>";
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({});
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
    });
    const result = await runShortVideoPieceHarness(input);
    expect(result.visibleText).toEqual(["Planung", "Montag", "Los geht's"]);
  });

  it.each(["gemini", "claude"])(
    "keeps %s blockers during rerenders and retries missing verdicts only",
    async (reviewer) => {
      const { input, draft } = await shortVideoFixture();
      const png = await tinyPng("#112233");
      const reviewerMock = vi
        .fn()
        .mockResolvedValueOnce({
          ...videoVerdict,
          pass: false,
          findings: [
            {
              severity: "p0",
              timestampSec: 1,
              category: "lip_sync",
              detail: "Out of sync",
              fix: "Recut",
            },
          ],
        })
        .mockRejectedValueOnce(
          new DOMException("Judge timeout", "TimeoutError"),
        )
        .mockResolvedValueOnce(videoVerdict);
      const other = vi.fn().mockResolvedValue(videoVerdict);
      let cut = 0;
      renderShortVideoBeatsMock.mockImplementation(async () => ({
        mp4: Buffer.from(++cut < 3 ? "unchanged" : "new"),
        posterPng: png,
        contactSheetPng: png,
        beats: draft.beats,
        durationSeconds: 12,
        audioSyncAudit: { beats: [], findings: [] },
      }));
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const {
          draft_video_script,
          render_short_video,
          inspect_visual,
          finalize_video,
        } = cfg.tools;
        await draft_video_script.execute(draft);
        for (let i = 1; i <= 3; i++) {
          await render_short_video.execute({});
          const inspection = await inspect_visual.execute({
            render: `cut-${i}.mp4`,
          });
          if (i === 3) expect(inspection.error).toContain("Out of sync");
          expect((await finalize_video.execute({})).error).toBeDefined();
        }
        expect(cfg.prepareStep({ stepNumber: 7 }).activeTools).toEqual([
          "inspect_visual",
        ]);
        await inspect_visual.execute({ render: "cut-3.mp4" });
        expect((await finalize_video.execute({})).finalized).toBe(true);
      });
      const result = await runShortVideoPieceHarness({
        ...input,
        brand: { businessName: "Planer", contentLanguage: "German" },
        reviewFinalVideo: reviewer === "gemini" ? reviewerMock : other,
        reviewCreative: reviewer === "claude" ? reviewerMock : other,
      });
      expect(result.mp4).toEqual(Buffer.from("new"));
      expect(reviewerMock).toHaveBeenCalledTimes(3);
      expect(other).toHaveBeenCalledTimes(2);
      expect(reviewerMock).toHaveBeenCalledWith(
        expect.objectContaining({ contentLanguage: "German" }),
      );
    },
  );

  it("requires all enabled reviews even when the outer signal is still live", async () => {
    const { input, draft } = await shortVideoFixture();
    const reviewCreative = vi.fn().mockResolvedValue(videoVerdict);
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({});
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
    });
    await expect(
      runShortVideoPieceHarness({
        ...input,
        reviewCreative,
        timeoutMs: 30_000,
      }),
    ).rejects.toMatchObject({ name: "CreativeHarnessRunError" });
    expect(reviewCreative).not.toHaveBeenCalled();
  });

  it("retries a rate-limited review, then stops re-inspecting when reviews keep failing", async () => {
    const { input, draft } = await shortVideoFixture();
    const rateLimited = Object.assign(new Error("Too many requests"), {
      statusCode: 429,
    });
    const retried = vi
      .fn()
      .mockRejectedValueOnce(rateLimited)
      .mockResolvedValue(videoVerdict);
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({});
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
      expect((await cfg.tools.finalize_video.execute({})).finalized).toBe(true);
    });
    await runShortVideoPieceHarness({ ...input, reviewFinalVideo: retried });
    expect(retried).toHaveBeenCalledTimes(2);

    const down = vi.fn().mockRejectedValue(rateLimited);
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({});
      const first = await cfg.tools.inspect_visual.execute({
        render: "cut-1.mp4",
      });
      expect(first.error).toContain("Missing a required review");
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
    });
    await expect(
      runShortVideoPieceHarness({ ...input, reviewFinalVideo: down }),
    ).rejects.toThrow(/review kept failing.*429/);
    expect(down).toHaveBeenCalledTimes(4);
  }, 20_000);

  it("captures pages of the brand's own site, at most twice, and registers them for site_capture", async () => {
    const { input, draft } = await shortVideoFixture();
    const tall = await sharp({
      create: { width: 40, height: 300, channels: 3, background: "#f0f0f0" },
    })
      .jpeg()
      .toBuffer();
    const capturePhonePage = vi.fn().mockResolvedValue(tall);
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      expect(cfg.prepareStep({ stepNumber: 0 }).activeTools).toContain(
        "capture_page",
      );
      const { capture_page } = cfg.tools;
      expect(
        (await capture_page.execute({ url: "https://evil.test/x", why: "" }))
          .error,
      ).toContain("own site");
      expect(
        await capture_page.execute({
          url: "https://studio.nmkr.io/claim",
          why: "claim fees",
        }),
      ).toEqual({
        asset: "asset:mobile-site-capture-1.png",
        url: "https://studio.nmkr.io/claim",
      });
      await capture_page.execute({ url: "https://nmkr.io/pay", why: "" });
      expect(
        (await capture_page.execute({ url: "https://nmkr.io/", why: "" }))
          .error,
      ).toContain("already took 2");
      expect(cfg.prepareStep({ stepNumber: 1 }).activeTools).not.toContain(
        "capture_page",
      );
      await cfg.tools.draft_video_script.execute({
        ...draft,
        beats: [
          ...draft.beats.slice(0, 2),
          {
            kind: "site_capture",
            durationSec: 3,
            siteAsset: "mobile-site-capture-1.png",
          },
          draft.beats[2]!,
        ],
      });
      await cfg.tools.render_short_video.execute({});
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
      expect((await cfg.tools.finalize_video.execute({})).finalized).toBe(true);
    });
    await runShortVideoPieceHarness({
      ...input,
      brand: { businessName: "NMKR", website: "https://www.nmkr.io" },
      sitePages: [
        {
          url: "https://studio.nmkr.io/claim",
          title: "Claim pages",
          summary: "Free NFT claims",
        },
      ],
      capturePhonePage,
    });
    expect(capturePhonePage).toHaveBeenCalledTimes(2);
    const rendered = renderShortVideoBeatsMock.mock.calls.at(-1)![0];
    expect(Object.keys(rendered.assets)).toContain("mobile-site-capture-1.png");
  });

  it("rechecks an absolute deadline after tool inference before paid repair", async () => {
    const { input, draft } = await shortVideoFixture();
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    const prepareAudioAndCharacter = vi.fn().mockResolvedValue({});
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({});
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
      expect(cfg.prepareStep({ stepNumber: 3 }).activeTools).toContain(
        "render_short_video",
      );
      now.mockReturnValue(101_001);
      const refused = await cfg.tools.render_short_video.execute({
        beats: [
          { kind: "talking_character_clip", durationSec: 4 },
          ...draft.beats.slice(1),
        ],
      });
      expect(refused.error).toContain("time");
      expect(cfg.prepareStep({ stepNumber: 4 }).activeTools).toEqual([
        "finalize_video",
      ]);
    });
    try {
      await runShortVideoPieceHarness({
        ...input,
        deadlineMs: 256_000,
        timeoutMs: 260_000,
        prepareAudioAndCharacter,
        talkingCharacterVideo: Buffer.from("clip"),
      });
      expect(prepareAudioAndCharacter).toHaveBeenCalledTimes(1);
      expect(renderShortVideoBeatsMock).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it("stops invented customer stories before paying for a presenter", async () => {
    const { input, draft } = await shortVideoFixture();
    draft.beats[0] = { kind: "talking_character_clip", durationSec: 4 };
    const prepareVoiceover = vi.fn(async () => narration);
    agentGenerateMock.mockImplementationOnce(async ({ tools }) => {
      const result = await tools.draft_video_script.execute({
        ...draft,
        voiceover: "As a customer I bought my first tickets in Studio.",
      });
      expect(result.audit.join(" ")).toContain("cannot speak as a customer");
      expect(prepareVoiceover).not.toHaveBeenCalled();
      const blocked = await tools.render_short_video.execute({});
      expect(blocked.error).toContain("p0");
      expect(renderShortVideoBeatsMock).not.toHaveBeenCalled();
      await tools.draft_video_script.execute(draft);
      await tools.render_short_video.execute({});
      await tools.inspect_visual.execute({ render: "cut-1.mp4" });
      await tools.finalize_video.execute({
        rationale: "Brand voice.",
        review: "Clean.",
      });
    });
    await runShortVideoPieceHarness({
      ...input,
      talkingCharacterVideo: Buffer.from("clip"),
      prepareVoiceover,
    });
    expect(prepareVoiceover).toHaveBeenCalledTimes(1);
  });

  it("holds avatar spend before preparation and retains settled narration on a budget stop", async () => {
    const { input, draft } = await shortVideoFixture();
    draft.beats[0] = { kind: "talking_character_clip", durationSec: 4 };
    const prepareAudioAndCharacter = vi.fn();
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({});
    });
    await expect(
      runShortVideoPieceHarness({
        ...input,
        maxUsd: 0.2,
        talkingCharacterVideo: Buffer.from("clip"),
        prepareVoiceover: async () => narration,
        prepareAudioAndCharacter,
      }),
    ).rejects.toMatchObject({
      name: "CreativeHarnessBudgetError",
      settledUsd: 0.01,
    });
    expect(prepareAudioAndCharacter).not.toHaveBeenCalled();
  });

  it("blocks portrait-only fallback when website footage is available", async () => {
    const { input, draft } = await shortVideoFixture();
    const png = await tinyPng("#112233");
    draft.beats[0] = { kind: "talking_character_clip", durationSec: 4 };
    draft.beats[1] = {
      kind: "site_capture",
      siteAsset: "site.png",
      durationSec: 4,
    };
    renderShortVideoBeatsMock.mockResolvedValueOnce({
      mp4: Buffer.from("static"),
      posterPng: png,
      contactSheetPng: png,
      beats: [{ kind: "site_capture" }, ...draft.beats.slice(1)],
      durationSeconds: 12,
      audioSyncAudit: { beats: [], findings: [] },
    });
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({});
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
      expect((await cfg.tools.finalize_video.execute({})).error).toContain(
        "motion",
      );
      expect(cfg.prepareStep({ stepNumber: 3 }).activeTools).toEqual([
        "render_short_video",
      ]);
    });
    const result = await runShortVideoPieceHarness({
      ...input,
      assets: { "site.png": png },
      talkingCharacterVideo: Buffer.from("clip"),
    });
    expect(result.reviewFindings).toEqual([
      expect.stringContaining("[motion p0]"),
    ]);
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
      backend: "sandbox",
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

  it("retries missing HeyGen beats and reuses a complete response for the same script", async () => {
    const { input, draft } = await shortVideoFixture();
    const portraitPng = await tinyPng("#f4dabb");
    draft.beats[0] = { kind: "talking_character_clip", durationSec: 4 };
    const clips = new Map([[0, Buffer.from("lip-sync")]]);
    const prepare = vi
      .fn()
      .mockResolvedValueOnce({ talkingCharacterClips: new Map() })
      .mockResolvedValue({ talkingCharacterClips: clips });
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      const missingClipCut = (await cfg.tools.render_short_video.execute({
        review: "Attempt 1 with missing HeyGen clip",
      })) as { error?: string };
      expect(missingClipCut.error).toContain("Beat 1");
      for (let cut = 1; cut <= 2; cut++) {
        await cfg.tools.render_short_video.execute({
          review: "Update overlays",
        });
        await cfg.tools.inspect_visual.execute({ render: `cut-${cut}.mp4` });
      }
      await cfg.tools.finalize_video.execute({
        rationale: "Clean",
        review: "Ready",
      });
    });
    const result = await runShortVideoPieceHarness({
      ...input,
      brandCharacter: {
        id: "mara",
        name: "Mara",
        role: "Founder",
        vibe: "Direct",
        voice: "Mara",
        portraitPng,
      },
      prepareAudioAndCharacter: prepare,
    });
    expect(result.manifest.renders).toBe(2);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(renderShortVideoBeatsMock).toHaveBeenCalledTimes(2);
    expect(
      renderShortVideoBeatsMock.mock.calls[0]?.[0].talkingCharacterClips,
    ).toEqual(clips);
    expect(
      renderShortVideoBeatsMock.mock.calls[1]?.[0].talkingCharacterClips,
    ).toEqual(clips);
  });

  /** Renders three cuts of a Reel with one presenter beat whose lip sync the reviewer names every time. */
  async function namedLipSync(maxUsd: number) {
    const { input, draft } = await shortVideoFixture();
    const base = renderShortVideoBeatsMock.getMockImplementation()!;
    renderShortVideoBeatsMock.mockImplementation(async (args) => ({
      ...(await base(args)),
      mp4: Buffer.from(String(args.talkingCharacterClips?.get(0) ?? "none")),
    }));
    draft.beats[0] = { kind: "talking_character_clip", durationSec: 3 };
    let ordered = 0;
    const prepare = vi.fn(
      async ({
        talkingWindows,
        clipCache,
        existingVoiceover,
      }: Parameters<
        NonNullable<ShortVideoHarnessInput["prepareAudioAndCharacter"]>
      >[0]) => {
        const { windows } = planHeyGenClips({
          voiceoverMp3: existingVoiceover!.audio,
          voiceoverDurationSec: existingVoiceover!.durationSeconds,
          talkingWindows,
          clipCache,
        });
        const [key] = windows.keys();
        const kept = clipCache.get(key!);
        if (!kept || kept.refused) {
          ordered += 1;
          clipCache.set(key!, {
            requestId: `job-${ordered}`,
            url: "https://fal.media/clip.mp4",
            bytes: Buffer.from(`clip-${ordered}`),
          });
        }
        return {
          talkingCharacterClips: new Map([[0, clipCache.get(key!)!.bytes!]]),
          costUsd: 0.2,
        };
      },
    );
    const errors: (string | undefined)[] = [];
    let assignment = "";
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      for (let cut = 1; cut <= 3; cut++) {
        const { error } = (await cfg.tools.render_short_video.execute({
          review: "Same words again",
        })) as { error?: string };
        errors.push(error);
        // Looking at one cut twice counts once.
        await cfg.tools.inspect_visual.execute({ render: `cut-${cut}.mp4` });
        await cfg.tools.inspect_visual.execute({ render: `cut-${cut}.mp4` });
        if (cut === 2 && maxUsd > 1)
          assignment = JSON.stringify(
            cfg.prepareStep({ stepNumber: 6 }).messages,
          );
      }
    });
    const held = await runShortVideoPieceHarness({
      ...input,
      maxUsd,
      brandCharacter: {
        id: "mara",
        name: "Mara",
        role: "Founder",
        vibe: "Direct",
        voice: "Mara",
        portraitPng: await tinyPng("#f4dabb"),
      },
      prepareVoiceover: async () => narration,
      prepareAudioAndCharacter: prepare,
      reviewFinalVideo: async () => ({
        ...videoVerdict,
        pass: false,
        findings: [
          {
            severity: "p0",
            category: "lip_sync",
            timestampSec: 1.5,
            detail: "Mouth closed",
            fix: "Match the voice",
          },
        ],
      }),
    });
    expect(held.reviewFindings).toEqual([expect.stringContaining("lip_sync")]);
    return {
      assignment,
      errors,
      ordered,
      films: renderShortVideoBeatsMock.mock.calls.map(([args]) =>
        String(args.talkingCharacterClips?.get(0)),
      ),
    };
  }

  it("orders the lip-sync clip a reviewer named again once, then asks for another shot", async () => {
    const { assignment, errors, ordered, films } = await namedLipSync(2.2);
    // The repair step already says so, before a render is refused for it.
    expect(assignment).toContain(
      "refused the lip sync of Beat 1 twice, so the presenter cannot be in that beat again",
    );
    expect(films).toEqual(["clip-1", "clip-2"]);
    expect(ordered).toBe(2);
    expect(errors).toEqual([
      undefined,
      undefined,
      expect.stringContaining("refused the lip sync of Beat 1 twice"),
    ]);
  });

  it("asks for another shot when the budget cannot pay for a new lip-sync clip", async () => {
    const { errors, ordered } = await namedLipSync(0.45);
    expect(ordered).toBe(1);
    expect(errors[1]).toContain(
      "Too little budget or time is left for a new lip-sync clip on Beat 1",
    );
  });

  it("refuses a presenter cut inside a phrase before any clip is ordered", async () => {
    const { input, draft } = await shortVideoFixture();
    draft.beats[0] = { kind: "talking_character_clip", durationSec: 2.84 };
    draft.beats[1] = { ...draft.beats[1]!, durationSec: 4.5 };
    const prepare = vi.fn();
    let error: string | undefined;
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      ({ error } = (await cfg.tools.render_short_video.execute({
        review: "Cut",
      })) as { error?: string });
    });
    await runShortVideoPieceHarness({
      ...input,
      brandCharacter: {
        id: "mara",
        name: "Mara",
        role: "Founder",
        vibe: "Direct",
        voice: "Mara",
        portraitPng: await tinyPng("#f4dabb"),
      },
      prepareVoiceover: async () => ({
        ...narration,
        wordTimings: [
          { word: "No", start: 0.2, end: 1.4 },
          { word: "brief.", start: 1.5, end: 2.2 },
          { word: "The", start: 2.34, end: 2.6 },
          { word: "plan", start: 2.62, end: 3.3 },
          { word: "works", start: 3.32, end: 9 },
        ],
      }),
      prepareAudioAndCharacter: prepare,
    }).catch(() => undefined);
    expect(error).toContain(
      "The cut after Beat 1 falls at 2.84s, inside a spoken phrase",
    );
    expect(error).toContain("2.3s");
    expect(prepare).not.toHaveBeenCalled();
    expect(renderShortVideoBeatsMock).not.toHaveBeenCalled();
  });

  it("orders lip-sync clips for the lengths the film is cut to", async () => {
    const { input, draft } = await shortVideoFixture();
    draft.beats[draft.beats.length - 1] = {
      kind: "talking_character_clip",
      durationSec: 2,
    };
    const prepare = vi.fn(async () => ({
      talkingCharacterClips: new Map([
        [draft.beats.length - 1, Buffer.from("clip")],
      ]),
    }));
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({ review: "Cut" });
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
      await cfg.tools.finalize_video.execute({
        rationale: "Clean",
        review: "Ready",
      });
    });
    await runShortVideoPieceHarness({
      ...input,
      closing: "presenter",
      brandCharacter: {
        id: "mara",
        name: "Mara",
        role: "Founder",
        vibe: "Direct",
        voice: "Mara",
        portraitPng: await tinyPng("#f4dabb"),
      },
      prepareVoiceover: async () => ({ ...narration, durationSeconds: 12 }),
      prepareAudioAndCharacter: prepare,
    });
    // Two 4 s shots, then 4 s of speech plus the tail: scripted as only 2 s.
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        talkingWindows: [{ beatIndex: 2, startSec: 8, durationSec: 4.1 }],
      }),
    );
    expect(
      renderShortVideoBeatsMock.mock.calls[0]?.[0].beats.at(-1)?.durationSec,
    ).toBe(4.1);
  });

  it("lets a video close without the presenter once the closing clip failed", async () => {
    const { input, draft } = await shortVideoFixture();
    const portraitPng = await tinyPng("#f4dabb");
    const card = draft.beats.at(-1)!;
    draft.beats[draft.beats.length - 1] = {
      kind: "talking_character_clip",
      durationSec: 3,
    };
    const last = draft.beats.length;
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      const lost = (await cfg.tools.render_short_video.execute({
        review: "First cut",
      })) as { error?: string };
      expect(lost.error).toContain(`Beat ${last}`);
      expect(lost.error).toContain(
        "This Reel now closes on a branded card: make the last beat a html_card.",
      );
      const cut = (await cfg.tools.render_short_video.execute({
        beats: [...draft.beats.slice(0, -1), card],
        review: "Close on the card",
      })) as { error?: string };
      expect(cut.error).toBeUndefined();
      await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
      await cfg.tools.finalize_video.execute({
        rationale: "Clean",
        review: "Ready",
      });
    });
    const result = await runShortVideoPieceHarness({
      ...input,
      closing: "presenter",
      brandCharacter: {
        id: "mara",
        name: "Mara",
        role: "Founder",
        vibe: "Direct",
        voice: "Mara",
        portraitPng,
      },
      prepareAudioAndCharacter: vi
        .fn()
        .mockResolvedValue({ talkingCharacterClips: new Map() }),
    });
    expect(result.closing).toBe("card");
  });

  it("tells the model why its tool call was invalid or threw", async () => {
    const { input } = await shortVideoFixture();
    let state = "";
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.prepareStep({ stepNumber: 0, steps: [] });
      cfg.onStepEnd({
        content: [
          {
            type: "tool-error",
            toolName: "render_short_video",
            error: new Error("beats.2.durationSec: expected number"),
          },
        ],
      });
      state = JSON.stringify(
        await cfg.prepareStep({ stepNumber: 1, steps: [] }),
      );
    });
    await expect(runShortVideoPieceHarness(input)).rejects.toThrow();
    expect(state).toContain("beats.2.durationSec: expected number");
  });

  it.each(["sync", "gemini", "claude"] as const)(
    "holds a cut with a %s p0 for a person when there is no time to repair it",
    async (reviewer) => {
      const issue = {
        severity: "p0" as const,
        category: "audio_cutoff" as const,
        timestampSec: 1,
        detail: "Voiceover cut off",
        fix: "Extend the final beat",
      };
      const { input, draft } = await shortVideoFixture(
        reviewer === "sync" ? `${issue.detail}. ${issue.fix}` : undefined,
      );
      const verdict = {
        modelId: reviewer,
        pass: false,
        summary: issue.detail,
        craftScore: 4,
        findings: [issue],
        costUsd: 0.01,
      };
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        await cfg.tools.draft_video_script.execute(draft);
        await cfg.tools.render_short_video.execute({ review: "First cut" });
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        const result = await cfg.tools.finalize_video.execute({
          rationale: "Time is tight",
          review: "Tried to finalize",
        });
        expect(result.error).toContain(issue.fix);
        cfg.prepareStep({ stepNumber: 3 });
      });
      const result = await runShortVideoPieceHarness({
        ...input,
        timeoutMs: 80_000,
        reviewFinalVideo: reviewer === "gemini" ? async () => verdict : false,
        reviewCreative: reviewer === "claude" ? async () => verdict : false,
      });
      expect(result.reviewFindings).toEqual([
        expect.stringContaining(issue.detail),
      ]);
      expect(result.manifest.reviewFindings).toEqual(result.reviewFindings);
    },
  );

  it.each(["timeout", "step limit", "render limit"])(
    "holds a cut with an open director p0 for a person at the %s",
    async (limit) => {
      const { input, draft } = await shortVideoFixture();
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        await cfg.tools.draft_video_script.execute(draft);
        for (let cut = 1; cut <= (limit === "render limit" ? 3 : 1); cut++) {
          await cfg.tools.render_short_video.execute({ review: "Repair" });
          await cfg.tools.inspect_visual.execute({ render: `cut-${cut}.mp4` });
        }
        if (limit === "timeout")
          throw new DOMException("Timed out", "TimeoutError");
        if (limit === "render limit") cfg.prepareStep({ stepNumber: 7 });
      });
      const result = await runShortVideoPieceHarness({
        ...input,
        reviewCreative: async () => ({
          modelId: "claude",
          pass: false,
          summary: "Illegible",
          craftScore: 3,
          findings: [
            {
              severity: "p0",
              category: "readability",
              detail: "Clipped text",
              fix: "Enlarge",
            },
          ],
          costUsd: 0.01,
        }),
      });
      expect(result.reviewFindings).toEqual([
        expect.stringContaining("Clipped text"),
      ]);
    },
  );

  it("holds the cut with the fewest findings, a viewer-visible fault counting most", async () => {
    const { input, draft } = await shortVideoFixture();
    const p0 = (category: string, detail: string) => ({
      severity: "p0" as const,
      category,
      detail,
      fix: "Fix it",
    });
    const verdicts = [
      [p0("readability", "Clipped text")],
      [p0("hook_strength", "Flat hook"), p0("pacing", "Slow middle")],
      [p0("readability", "Clipped text"), p0("hook_strength", "Flat hook")],
    ];
    let cutIndex = 0;
    renderShortVideoBeatsMock.mockImplementation(async ({ beats }) => ({
      mp4: Buffer.from(`mp4-${++cutIndex}`),
      posterPng: await tinyPng("#101010"),
      contactSheetPng: await tinyPng("#101010"),
      durationSeconds: 12,
      beats,
      audioSyncAudit: { beats: [], findings: [] },
    }));
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      for (let cut = 1; cut <= 3; cut++) {
        await cfg.tools.render_short_video.execute({ review: "Repair" });
        await cfg.tools.inspect_visual.execute({ render: `cut-${cut}.mp4` });
      }
      cfg.prepareStep({ stepNumber: 7 });
    });
    let review = 0;
    const result = await runShortVideoPieceHarness({
      ...input,
      reviewCreative: async () => ({
        modelId: "claude",
        pass: false,
        summary: "Not yet",
        craftScore: 4,
        findings: verdicts[review++]!,
        costUsd: 0.01,
      }),
    });
    expect(result.mp4).toEqual(Buffer.from("mp4-2"));
    expect(result.reviewFindings).toEqual([
      expect.stringContaining("Flat hook"),
      expect.stringContaining("Slow middle"),
    ]);
  });

  it("cuts on-screen words over a beat's limit at a word instead of refusing the call", () => {
    expect(
      clampBeatText(
        "Glance at the next point, then say it out loud with confidence",
        54,
      ),
    ).toBe("Glance at the next point, then say it out loud with");
    expect(clampBeatText("Short hook", 54)).toBe("Short hook");
  });

  it.each([
    { craftScore: 7, category: "hook_strength", ships: true },
    { craftScore: 5, category: "hook_strength", ships: false },
    { craftScore: 7, category: "brand_fit", ships: false },
    { craftScore: 6, category: "hook_strength", ships: true },
    { craftScore: 8, category: "product_proof", ships: true },
  ])(
    "at the render limit a craft $craftScore cut with a $category p0 ships: $ships",
    async ({ craftScore, category, ships }) => {
      const { input, draft } = await shortVideoFixture();
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        await cfg.tools.draft_video_script.execute(draft);
        for (let cut = 1; cut <= 3; cut++) {
          await cfg.tools.render_short_video.execute({ review: "Repair" });
          await cfg.tools.inspect_visual.execute({ render: `cut-${cut}.mp4` });
        }
        if (!ships) cfg.prepareStep({ stepNumber: 7 });
      });
      const run = runShortVideoPieceHarness({
        ...input,
        reviewCreative: async () => ({
          modelId: "claude",
          pass: false,
          summary: "Voiceover opening is flat",
          craftScore,
          findings: [
            {
              severity: "p0",
              category,
              detail: "The spoken opening is flat",
              fix: "Rewrite the voiceover",
            },
          ],
          costUsd: 0.01,
        }),
      });
      const result = await run;
      expect(result.mp4).toEqual(Buffer.from("mp4"));
      if (!ships) {
        expect(result.reviewFindings).toEqual([
          expect.stringContaining(
            `[claude director p0 ${category}] The spoken opening is flat`,
          ),
        ]);
        return;
      }
      expect(result.reviewFindings).toBeUndefined();
      expect(result.manifest.review).toContain(`craft ${craftScore}/10`);
    },
  );

  it("forces finalize_video instead of a doomed Pass-2 render when <95s remain and reviewers only report warnings", async () => {
    const { input, draft } = await shortVideoFixture();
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

      const drafted = await runStep(0, "draft_video_script", { ...draft });
      expect(drafted.audit).toEqual([]);
      await runStep(1, "render_short_video", { review: "Pass 1 cut" });
      await runStep(2, "inspect_visual", { render: "cut-1.mp4" });
      const finalized = (await runStep(3, "finalize_video", {
        rationale: "Clean audio sync and legible visuals within time budget.",
        review: "Approved Pass 1 cut.",
      })) as { finalized?: boolean };
      expect(finalized.finalized).toBe(true);
    });

    // Previous behavior, now limited to non-blocking warnings:
    // timeoutMs = 50s (< PASS2_MIN_REMAINING_MS = 95s, > CLAUDE_REVIEW_MIN_REMAINING_SEC = 35s)
    // simulates tight Lambda budget after Pass 1; when reviewers only report warnings,
    // prepareStep must force finalize_video and finalize_video must accept the audio-sync-clean cut.
    const result = await runShortVideoPieceHarness({
      ...input,
      timeoutMs: 50_000,
      reviewFinalVideo: false,
      reviewCreative: async () => ({
        modelId: "anthropic/claude-sonnet-4-6",
        pass: false,
        craftScore: 7,
        summary: "Hook could punch harder",
        findings: [
          {
            severity: "warn",
            category: "hook",
            detail: "Tighten Beat 1 wording",
            fix: "Shorten hook",
          },
        ],
        costUsd: 0.01,
      }),
    });

    expect(stepTools[3]).toEqual(["finalize_video"]);
    expect(result.mp4).toEqual(Buffer.from("mp4"));
    expect(result.manifest.renders).toBe(1);
  });

  it("will not auto-finalize if a timeout interrupts the cut before inspection", async () => {
    const { input, draft } = await shortVideoFixture();
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script.execute(draft);
      await cfg.tools.render_short_video.execute({ review: "First cut" });
      throw new DOMException("Timed out before inspection", "TimeoutError");
    });
    await expect(
      runShortVideoPieceHarness({
        ...input,
        reviewCreative:
          vi.fn<
            Exclude<
              NonNullable<
                Parameters<
                  typeof runShortVideoPieceHarness
                >[0]["reviewCreative"]
              >,
              false
            >
          >(),
      }),
    ).rejects.toThrow("Timed out before inspection");
  });

  it("auto-finalizes a clean rendered Pass-1 cut when agent.generate aborts on Lambda timeout", async () => {
    const { input, draft } = await shortVideoFixture();
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      cfg.prepareStep({ stepNumber: 0 });
      const drafted = await cfg.tools.draft_video_script.execute(draft);
      expect(drafted.audit).toEqual([]);
      cfg.prepareStep({ stepNumber: 1 });
      await cfg.tools.render_short_video!.execute({ review: "Pass 1 cut" });
      const timeoutErr = new Error("The operation was aborted due to timeout");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    });

    const result = await runShortVideoPieceHarness(input);
    expect(result.mp4).toEqual(Buffer.from("mp4"));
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
      backend: "sandbox",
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

  it("strips optional asset: prefixes on siteAsset and videoAsset refs during script drafting", async () => {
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
            kind: "studio_scene",
            durationSec: 3,
            scenePrompt:
              "Close-up hands packing an order at a sunny wooden table.",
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
      backend: "sandbox",
      render: vi.fn(),
      renderBatch: vi.fn(),
    };

    const result = await runShortVideoPieceHarness({
      brief: "Show founders autonomous marketing",
      channel: "instagram",
      verifiedFacts: ["CMO plans, writes, designs and schedules social posts."],
      assets: {
        "site-1.png": await tinyPng("#111111"),
      },
      videoAssets: { "video-1.mp4": Buffer.from("mp4-source") },
      renderer: mockRenderer,
      reviewFinalVideo: false,
      reviewCreative: false,
    });

    expect(result.script.beats[0]?.videoAsset).toBe("video-1.mp4");
    expect(result.script.beats[1]?.siteAsset).toBe("site-1.png");
    expect(result.script.beats[2]?.kind).toBe("studio_scene");
    expect(result.mp4).toEqual(mp4);
  });

  it("rejects static character_pose presenter photos in Reel scripts", async () => {
    const { input, draft } = await shortVideoFixture();
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      const drafted = (await cfg.tools.draft_video_script!.execute({
        ...draft,
        beats: [
          {
            kind: "character_pose",
            durationSec: 3,
            poseAsset: "char-mara-candid.png",
          },
          ...draft.beats.slice(1),
        ],
      })) as { audit: string[] };
      expect(
        drafted.audit.some((line) => line.includes("character_pose")),
      ).toBe(true);
      await cfg.tools.draft_video_script!.execute(draft);
      await cfg.tools.render_short_video!.execute({ review: "Clean cut" });
      await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
      await cfg.tools.finalize_video!.execute({
        rationale: "Live motion only.",
        review: "Clean.",
      });
    });

    const out = await runShortVideoPieceHarness({
      ...input,
      assets: {
        ...input.assets,
        "char-mara-candid.png": await tinyPng("#333333"),
      },
    });
    expect(out.script.beats.every((b) => b.kind !== "character_pose")).toBe(
      true,
    );
  });

  it.each([
    ["I'm Jonas from NMKR. Start in Studio and upload your art.", true],
    ["My name is Mara and I mint tickets every week.", true],
    ["This is Jonas from NMKR. Upload your art in Studio.", true],
    ["I'm done guessing which wallet buyers use.", false],
    // The brand naming itself is not a presenter posing as staff.
    ["This is NMKR with a faster way to mint your tickets.", false],
    ["This is Sokosumi at work. Your tasks finish overnight.", false],
  ])(
    "flags a presenter self-introduction in %j: %s",
    async (voiceover, flagged) => {
      const { input, draft } = await shortVideoFixture();
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const drafted = (await cfg.tools.draft_video_script!.execute({
          ...draft,
          voiceover,
        })) as { audit: string[] };
        expect(
          drafted.audit.some((line) => line.includes("presenter by name")),
        ).toBe(flagged);
        await cfg.tools.draft_video_script!.execute(draft);
        await cfg.tools.render_short_video!.execute({ review: "Clean cut" });
        await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video!.execute({
          rationale: "No invented identity.",
          review: "Clean.",
        });
      });
      await runShortVideoPieceHarness(input);
    },
  );

  it.each([
    // The Project's last video opened the same way.
    [{ recent: true, seed: false }, true],
    // An earlier attempt at this same piece: its approved hook stays allowed.
    [{ recent: true, seed: true }, false],
    [{ recent: false, seed: false }, false],
  ])(
    "flags a hook that opens like a recent video %j: %s",
    async ({ recent, seed }, flagged) => {
      const { input, draft } = await shortVideoFixture();
      const earlier = "Alles im Blick behalten, ohne fünf Tabs";
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const drafted = (await cfg.tools.draft_video_script!.execute({
          ...draft,
          hook: "Alles im Blick behalten in einer App",
        })) as { audit: string[] };
        expect(
          drafted.audit.some((line) =>
            line.includes("opens like a recent video"),
          ),
        ).toBe(flagged);
        await cfg.tools.draft_video_script!.execute(draft);
        await cfg.tools.render_short_video!.execute({ review: "Clean cut" });
        await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video!.execute({
          rationale: "Fresh opening.",
          review: "Clean.",
        });
      });
      await runShortVideoPieceHarness({
        ...input,
        recentHooks: recent ? [earlier] : [],
        seedHook: seed ? earlier : null,
      });
    },
  );

  it("rotates how a brand's videos end among the endings it can make", () => {
    expect(pickShortVideoClosing({ hasCharacter: true, recent: [] })).toBe(
      "card",
    );
    expect(
      pickShortVideoClosing({ hasCharacter: true, recent: ["card"] }),
    ).toBe("presenter");
    // A retired page-screenshot ending in the history counts for nothing.
    expect(
      pickShortVideoClosing({
        hasCharacter: true,
        recent: ["product", "presenter", "card"],
      }),
    ).toBe("card");
    expect(
      pickShortVideoClosing({ hasCharacter: false, recent: ["card", "card"] }),
    ).toBe("card");
  });

  it("follows the owner's remake note and never closes on a website screenshot", async () => {
    const { input, draft } = await shortVideoFixture();
    const portrait = await sharp({
      create: { width: 390, height: 844, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const note =
      "Do not use cropped website screenshots, and end on a clean end card with the brand name and URL.";
    let prompt = "";
    let audit: string[] = [];
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      prompt = cfg.prepareStep({ stepNumber: 0 }).messages[0].content[0].text;
      audit = (
        (await cfg.tools.draft_video_script!.execute({
          ...draft,
          beats: draft.beats.map(
            (beat: { kind: string; html?: string | null }) =>
              beat.kind === "html_card"
                ? {
                    ...beat,
                    html: `${beat.html}<img src="asset:mobile-site-1.png">`,
                  }
                : beat,
          ),
        })) as { audit: string[] }
      ).audit;
      await cfg.tools.draft_video_script!.execute(draft);
      await cfg.tools.render_short_video!.execute({ review: "Clean cut" });
      await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
      await cfg.tools.finalize_video!.execute({
        rationale: "Ends on the card.",
        review: "Clean.",
      });
    });
    const out = await runShortVideoPieceHarness({
      ...input,
      closing: "presenter",
      ownerDirection: note,
      assets: { ...input.assets, "mobile-site-1.png": portrait },
    });
    expect(prompt).toContain(`OWNER DIRECTION for this remake`);
    expect(prompt).toContain(note);
    expect(prompt).toContain("CLOSING: end on one designed html_card");
    expect(audit.join("\n")).toContain(
      "Take the website screenshot out of its HTML.",
    );
    expect(out.closing).toBe("card");
  });

  it("refuses a closing card that types the brand name instead of showing the logo", async () => {
    const { input, draft } = await shortVideoFixture();
    const logo = await sharp({
      create: { width: 200, height: 60, channels: 4, background: "#000" },
    })
      .png()
      .toBuffer();
    const withCard = (html: string) => ({
      ...draft,
      beats: draft.beats.map((beat: { kind: string }) =>
        beat.kind === "html_card" ? { ...beat, html } : beat,
      ),
    });
    let audits: string[][] = [];
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      const run = async (html: string) =>
        (
          (await cfg.tools.draft_video_script!.execute(withCard(html))) as {
            audit: string[];
          }
        ).audit;
      audits = [
        await run("<div>Acme</div>"),
        await run('<div><img src="asset:logo-dark.png">acme.io</div>'),
        await run('<div><img src="asset:logo.png">acme.io</div>'),
      ];
      await cfg.tools.render_short_video!.execute({ review: "Clean cut" });
      await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
      await cfg.tools.finalize_video!.execute({
        rationale: "Ends on the logo.",
        review: "Clean.",
      });
    });
    await runShortVideoPieceHarness({
      ...input,
      assets: { ...input.assets, "logo-dark.png": logo, "logo.png": logo },
    });
    expect(audits[0]?.join("\n")).toContain(
      "The closing card shows no brand logo: place asset:logo-dark.png",
    );
    expect(audits[1]?.join("\n") ?? "").not.toContain("no brand logo");
    // The Project's own logo file counts as the logo too.
    expect(audits[2]?.join("\n") ?? "").not.toContain("no brand logo");
  });

  it("buys the music bed only once the run has its renderer, and renders with it", async () => {
    const { input, draft } = await shortVideoFixture();
    const music = Buffer.from("music");
    const loadMusicAudio = vi.fn().mockResolvedValue(music);
    const { renderer: _renderer, ...withoutRenderer } = input;

    // No render sandbox (none configured here): the run stops before any
    // purchase and never renders in Core.
    const failure = await runShortVideoPieceHarness({
      ...withoutRenderer,
      loadMusicAudio,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CreativeRendererUnavailable);
    expect(loadMusicAudio).not.toHaveBeenCalled();
    expect(agentGenerateMock).not.toHaveBeenCalled();
    expect(renderShortVideoBeatsMock).not.toHaveBeenCalled();

    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script!.execute(draft);
      await cfg.tools.render_short_video!.execute({ review: "Attempt 1" });
    });
    await runShortVideoPieceHarness({
      ...input,
      loadMusicAudio,
      prepareVoiceover: vi.fn().mockResolvedValue(narration),
    }).catch(() => undefined);
    expect(loadMusicAudio).toHaveBeenCalledOnce();
    expect(renderShortVideoBeatsMock.mock.calls[0]?.[0].musicAudio).toBe(music);
  });

  it("settles only after a music bed bought for a run that failed early, so its spend is recorded", async () => {
    const { input } = await shortVideoFixture();
    let deliverMusic!: () => void;
    const loadMusicAudio = vi.fn(
      () =>
        new Promise<Buffer | null>((resolve) => {
          deliverMusic = () => resolve(Buffer.from("music"));
        }),
    );
    agentGenerateMock.mockRejectedValueOnce(new Error("agent failed"));
    let settled = false;
    const run = runShortVideoPieceHarness({ ...input, loadMusicAudio }).finally(
      () => {
        settled = true;
      },
    );
    run.catch(() => undefined);
    await vi.waitFor(() => expect(loadMusicAudio).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    deliverMusic();
    await expect(run).rejects.toThrow();
    expect(settled).toBe(true);
  });

  it("fails render_short_video loudly when a talking beat has no lip-sync clip instead of rendering a still portrait", async () => {
    const { input, draft } = await shortVideoFixture();
    const prepareAudioAndCharacter = vi.fn().mockResolvedValue({
      talkingCharacterClips: new Map(),
      musicAudio: null,
      costUsd: 0,
    });

    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script!.execute({
        ...draft,
        beats: [
          { kind: "talking_character_clip", durationSec: 3 },
          ...draft.beats.slice(1),
        ],
      });
      const failedRender = (await cfg.tools.render_short_video!.execute({
        review: "Attempt 1",
      })) as { error?: string };
      expect(failedRender.error).toContain("Beat 1");
      expect(failedRender.error).toContain("still photo");
      expect(renderShortVideoBeatsMock).not.toHaveBeenCalled();

      await cfg.tools.render_short_video!.execute({
        beats: draft.beats,
        review: "Replaced missing talking beat with moving B-roll",
      });
      await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
      const finalized = (await cfg.tools.finalize_video!.execute({
        rationale: "Swapped unavailable lip-sync beat cleanly.",
        review: "No frozen presenter.",
      })) as { finalized?: boolean };
      expect(finalized.finalized).toBe(true);
    });

    const out = await runShortVideoPieceHarness({
      ...input,
      talkingCharacterVideo: undefined,
      brandCharacter: {
        id: "mara",
        name: "Mara",
        role: "Founder",
        vibe: "direct",
        voice: "nova",
        portraitPng: await tinyPng("#444444"),
      },
      prepareVoiceover: async () => ({
        voiceoverAudio: Buffer.from("vo"),
        durationSeconds: 11,
        wordTimings: [{ word: "Skip", start: 0.1, end: 0.5 }],
        sentenceTimings: [{ start: 0, end: 11, text: draft.voiceover }],
        costUsd: 0.01,
      }),
      prepareAudioAndCharacter,
    });
    expect(out.manifest.renders).toBe(1);
    expect(out.script.beats[0]?.kind).not.toBe("talking_character_clip");
  });

  it("fails inspect_visual immediately when remaining time is below the required reviewer threshold", async () => {
    const { input, draft } = await shortVideoFixture();
    const reviewCreative = vi.fn();
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      await cfg.tools.draft_video_script!.execute(draft);
      await cfg.tools.render_short_video!.execute({ review: "Cut 1" });
      await cfg.tools.inspect_visual!.execute({ render: "cut-1.mp4" });
    });

    await expect(
      runShortVideoPieceHarness({
        ...input,
        timeoutMs: 30_000,
        reviewFinalVideo: false,
        reviewCreative,
      }),
    ).rejects.toMatchObject({
      name: "CreativeHarnessRunError",
      message: expect.stringContaining("ran out of time"),
    });
    expect(reviewCreative).not.toHaveBeenCalled();
  });

  describe("pass-2 repair budget", () => {
    // Render 1 has a Claude p0; the repair render takes 60s and Gemini 30s.
    async function repairWith(remainingAtRepairMs: number) {
      const { input, draft } = await shortVideoFixture();
      let clock = 1_000_000;
      const deadline = clock + 540_000;
      const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
      onTestFinished(() => now.mockRestore());
      const base = renderShortVideoBeatsMock.getMockImplementation()!;
      renderShortVideoBeatsMock.mockImplementation(async (args) => {
        const out = await base(args);
        clock += 60_000;
        return {
          ...out,
          mp4: Buffer.from(
            `mp4-${renderShortVideoBeatsMock.mock.calls.length}`,
          ),
        };
      });
      const reviewFinalVideo = vi.fn(async () => {
        clock += REVIEW_MS;
        return videoVerdict;
      });
      const reviewCreative = vi
        .fn()
        .mockResolvedValueOnce({
          ...videoVerdict,
          pass: false,
          findings: [
            {
              severity: "p0",
              category: "readability",
              detail: "site_capture body text illegible at 375px",
              fix: "Use a mobile capture",
            },
          ],
        })
        .mockResolvedValue(videoVerdict);
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        await cfg.tools.draft_video_script.execute(draft);
        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        clock = deadline - remainingAtRepairMs;
        cfg.prepareStep({ stepNumber: 3 });
        await cfg.tools.render_short_video.execute({
          // The closing card stays last: a repair that moved it is refused.
          beats: [...draft.beats.slice(0, -1).reverse(), draft.beats.at(-1)!],
        });
        await cfg.tools.inspect_visual.execute({ render: "cut-2.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Fixed Beat 2",
          review: "Clean",
        });
      });
      const run = runShortVideoPieceHarness({
        ...input,
        timeoutMs: 540_000,
        reviewFinalVideo,
        reviewCreative,
      });
      return { run, reviewCreative };
    }
    const REVIEW_MS = 30_000;

    it("stops before a repair render that would leave no time for review, and holds the cut for a person", async () => {
      const { run } = await repairWith(96_000);
      await expect(run).resolves.toMatchObject({
        reviewFindings: [
          expect.stringContaining("site_capture body text illegible"),
        ],
      });
      expect(renderShortVideoBeatsMock).toHaveBeenCalledTimes(1);
    });

    it("reviews a repair render started at the gate with both reviewers", async () => {
      const { run, reviewCreative } = await repairWith(156_000);
      await expect(run).resolves.toMatchObject({ manifest: { renders: 2 } });
      expect(reviewCreative).toHaveBeenCalledTimes(2);
    });
  });

  describe("mobile capture preference and upfront script clarity gate", () => {
    it("rejects landscape desktop site_capture before rendering when portrait mobile-site-* exists", async () => {
      const portraitPng = await sharp({
        create: { width: 32, height: 64, channels: 3, background: "#112233" },
      })
        .png()
        .toBuffer();
      const landscapePng = await sharp({
        create: { width: 64, height: 32, channels: 3, background: "#223344" },
      })
        .png()
        .toBuffer();
      const { input, draft } = await shortVideoFixture();
      const prepareVoiceover = vi.fn(async () => narration);
      const desktopBeats = [
        {
          kind: "website_video_clip" as const,
          durationSec: 4,
          videoAsset: "video-1.mp4",
        },
        {
          kind: "site_capture" as const,
          durationSec: 4,
          siteAsset: "site-1.png",
        },
        {
          kind: "html_card" as const,
          durationSec: 4,
          html: "<div>Los geht's</div>",
        },
      ];
      const mobileBeats = [
        desktopBeats[0]!,
        {
          kind: "site_capture" as const,
          durationSec: 4,
          siteAsset: "mobile-site-1.png",
        },
        desktopBeats[2]!,
      ];

      let seenMobileCatalog = "";
      let firstAudit: string[] = [];
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const step0 = cfg.prepareStep({ stepNumber: 0 });
        seenMobileCatalog =
          (step0.messages[0].content as Array<{ text?: string }>)[0]?.text ??
          "";
        const desktopRes = (await cfg.tools.draft_video_script.execute({
          ...draft,
          beats: desktopBeats,
        })) as { audit: string[] };
        firstAudit = desktopRes.audit;
        await cfg.tools.draft_video_script.execute({
          ...draft,
          beats: mobileBeats,
        });
        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Uses portrait mobile site capture",
          review: "Clean",
        });
      });

      await expect(
        runShortVideoPieceHarness({
          ...input,
          assets: {
            "site-1.png": landscapePng,
            "mobile-site-1.png": portraitPng,
          },
          prepareVoiceover,
        }),
      ).resolves.toMatchObject({ manifest: { renders: 1 } });

      expect(seenMobileCatalog).toContain(
        "asset:mobile-site-1.png (32x64) [portrait mobile UI — full-bleed phone readable]",
      );
      expect(firstAudit.join("\n")).toContain(
        "Use portrait mobile capture mobile-site-1.png instead",
      );
      expect(prepareVoiceover).toHaveBeenCalledOnce();
    });

    it("shows a tall phone page to the writer at three scroll starts", async () => {
      const { input, draft } = await shortVideoFixture();
      // Paragraphs of text lines with room between them, down the whole page.
      const lines = Array.from({ length: 60 }, (_, i) => {
        const y = 30 + Math.floor(i / 4) * 160 + (i % 4) * 22;
        return `<rect x="30" y="${y}" width="320" height="14" fill="#111"/>`;
      }).join("");
      const tall = await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="390" height="2532"><rect width="100%" height="100%" fill="#fff"/>${lines}</svg>`,
        ),
      )
        .png()
        .toBuffer();
      let catalog = "";
      let pictures = 0;
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const content = cfg.prepareStep({ stepNumber: 0 }).messages[0]
          .content as Array<{ type: string; text?: string }>;
        catalog = content[0]?.text ?? "";
        pictures = content.filter((part) => part.type !== "text").length;
        await cfg.tools.draft_video_script.execute(draft);
        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Clean",
          review: "Clean",
        });
      });
      await runShortVideoPieceHarness({
        ...input,
        assets: { "mobile-site-1.png": tall },
      });
      expect(catalog).toContain(
        "asset:mobile-site-1.png (390x2532) [portrait phone page, several screens tall",
      );
      expect(catalog).toContain("scrollStartPct 0, 0.5, 0.95");
      // The Brand Assets sheet built from its three screens reached the writer.
      expect(pictures).toBeGreaterThan(0);
    });

    it("catches copy_clarity in draft_video_script before prepareVoiceover runs", async () => {
      const { input, draft } = await shortVideoFixture();
      const prepareVoiceover = vi.fn(async () => narration);
      const reviewScript = vi
        .fn()
        .mockResolvedValueOnce({
          ...videoVerdict,
          pass: false,
          findings: [
            {
              severity: "p0" as const,
              category: "copy_clarity",
              detail:
                "Opens with 'Valt found a wallet issue' without saying who Valt is.",
              fix: "Explain what Valt does in the first clause.",
            },
          ],
        })
        .mockResolvedValueOnce(videoVerdict);

      const seenTools: string[][] = [];
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        seenTools.push(cfg.prepareStep({ stepNumber: 0 }).activeTools);
        const first = (await cfg.tools.draft_video_script.execute({
          ...draft,
          voiceover: "Valt found a wallet issue before launch.",
        })) as { audit: string[] };
        expect(first.audit.join("\n")).toContain("copy_clarity");
        expect(prepareVoiceover).not.toHaveBeenCalled();

        seenTools.push(cfg.prepareStep({ stepNumber: 1 }).activeTools);
        await cfg.tools.draft_video_script.execute(draft);
        expect(prepareVoiceover).toHaveBeenCalledOnce();

        seenTools.push(cfg.prepareStep({ stepNumber: 2 }).activeTools);
        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Script clarified before TTS",
          review: "Clean",
        });
      });

      await expect(
        runShortVideoPieceHarness({
          ...input,
          prepareVoiceover,
          reviewScript,
        }),
      ).resolves.toMatchObject({ manifest: { renders: 1 } });

      expect(seenTools[0]).toEqual(["draft_video_script"]);
      expect(seenTools[1]).toEqual(["draft_video_script"]);
      expect(seenTools[2]).toEqual([
        "render_short_video",
        "draft_video_script",
      ]);
      expect(reviewScript).toHaveBeenCalledTimes(2);
    });

    it("unblocks rendering on the final script draft if only script-review p0s remain", async () => {
      const { input, draft } = await shortVideoFixture();
      const prepareVoiceover = vi.fn(async () => narration);
      const reviewScript = vi.fn(async () => ({
        ...videoVerdict,
        pass: false,
        findings: [
          {
            severity: "p0" as const,
            category: "copy_clarity",
            detail: "Still a borderline clarity note.",
            fix: "Tighten opener.",
          },
        ],
      }));

      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        for (let i = 1; i <= 5; i += 1) {
          await cfg.tools.draft_video_script.execute({
            ...draft,
            voiceover: `Attempt ${i} clearly explains the product workflow for founders.`,
          });
        }
        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Proceeded after draft budget",
          review: "Clean",
        });
      });

      await expect(
        runShortVideoPieceHarness({
          ...input,
          prepareVoiceover,
          reviewScript,
        }),
      ).resolves.toMatchObject({ manifest: { renders: 1 } });
      expect(reviewScript).toHaveBeenCalledTimes(4);
      expect(prepareVoiceover).toHaveBeenCalledOnce();
    });

    it("rejects desktop site_capture upfront even without mobile-site-* when alternatives exist", async () => {
      const landscapePng = await sharp({
        create: { width: 64, height: 32, channels: 3, background: "#223344" },
      })
        .png()
        .toBuffer();
      const { input, draft } = await shortVideoFixture();
      const prepareVoiceover = vi.fn(async () => narration);

      let firstAudit: string[] = [];
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const res = (await cfg.tools.draft_video_script.execute({
          ...draft,
          beats: [
            draft.beats[0]!,
            {
              kind: "site_capture" as const,
              durationSec: 4,
              siteAsset: "site-1.png",
            },
            draft.beats[2]!,
          ],
        })) as { audit: string[] };
        firstAudit = res.audit;
        expect(prepareVoiceover).not.toHaveBeenCalled();

        await cfg.tools.draft_video_script.execute(draft);
        expect(prepareVoiceover).toHaveBeenCalledOnce();
        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Swapped desktop site_capture for moving B-roll",
          review: "Clean",
        });
      });

      await expect(
        runShortVideoPieceHarness({
          ...input,
          assets: { "site-1.png": landscapePng },
          prepareVoiceover,
        }),
      ).resolves.toMatchObject({ manifest: { renders: 1 } });

      expect(firstAudit.join("\n")).toContain(
        "no portrait mobile capture is available",
      );
      expect(prepareVoiceover).toHaveBeenCalledOnce();
    });

    it("does not mislabel non-site landscape photos as landscape desktop screenshots", async () => {
      const portraitPng = await sharp({
        create: { width: 32, height: 64, channels: 3, background: "#112233" },
      })
        .png()
        .toBuffer();
      const landscapePng = await sharp({
        create: { width: 64, height: 32, channels: 3, background: "#334455" },
      })
        .png()
        .toBuffer();
      const { input, draft } = await shortVideoFixture();

      let auditLines: string[] = [];
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const res = (await cfg.tools.draft_video_script.execute({
          ...draft,
          beats: [
            draft.beats[0]!,
            {
              kind: "site_capture" as const,
              durationSec: 4,
              siteAsset: "photo-1.png",
            },
            draft.beats[2]!,
          ],
        })) as { audit: string[] };
        auditLines = res.audit;
        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Landscape photo is not mislabeled",
          review: "Clean",
        });
      });

      await expect(
        runShortVideoPieceHarness({
          ...input,
          assets: {
            "mobile-site-1.png": portraitPng,
            "photo-1.png": landscapePng,
          },
        }),
      ).resolves.toMatchObject({ manifest: { renders: 1 } });

      expect(auditLines.join("\n")).not.toContain(
        "landscape desktop screenshot",
      );
    });

    it("surfaces warn script-review findings without blocking TTS and reuses script cache on beat timing edits", async () => {
      const { input, draft } = await shortVideoFixture();
      const prepareVoiceover = vi.fn(async () => narration);
      const reviewScript = vi.fn(async () => ({
        ...videoVerdict,
        pass: true,
        findings: [
          {
            severity: "warn" as const,
            category: "copy_clarity",
            detail: "Lead with the outcome earlier.",
            fix: "Put the main benefit in the first clause.",
          },
        ],
      }));

      let firstAudit: string[] = [];
      let secondAudit: string[] = [];
      agentGenerateMock.mockImplementationOnce(async (cfg) => {
        const first = (await cfg.tools.draft_video_script.execute(draft)) as {
          audit: string[];
        };
        firstAudit = first.audit;
        expect(prepareVoiceover).toHaveBeenCalledOnce();

        const second = (await cfg.tools.draft_video_script.execute({
          ...draft,
          beats: [
            { ...draft.beats[0]!, durationSec: 5 },
            { ...draft.beats[1]!, durationSec: 3 },
            draft.beats[2]!,
          ],
        })) as { audit: string[] };
        secondAudit = second.audit;

        await cfg.tools.render_short_video.execute({});
        await cfg.tools.inspect_visual.execute({ render: "cut-1.mp4" });
        await cfg.tools.finalize_video.execute({
          rationale: "Rendered cleanly after script warn",
          review: "Clean",
        });
      });

      await expect(
        runShortVideoPieceHarness({
          ...input,
          prepareVoiceover,
          reviewScript,
        }),
      ).resolves.toMatchObject({ manifest: { renders: 1 } });

      expect(firstAudit.join("\n")).toContain(
        "[warn] [script review copy_clarity] Lead with the outcome earlier.",
      );
      expect(secondAudit.join("\n")).toContain(
        "[warn] [script review copy_clarity] Lead with the outcome earlier.",
      );
      expect(reviewScript).toHaveBeenCalledTimes(1);
      expect(prepareVoiceover).toHaveBeenCalledOnce();
    });
  });
});

it.each([
  { closing: "presenter", acceptedEnd: 14.9, tail: 0.1 },
  { closing: "presenter", acceptedEnd: 14.8, tail: 0.1 },
  { closing: "card", acceptedEnd: 14.7, tail: 0.3 },
] as const)(
  "fits narration ending at $acceptedEnd to a fixed 15s $closing ending",
  async ({ closing, acceptedEnd, tail }) => {
    const { input, draft } = await shortVideoFixture();
    const talking = { kind: "talking_character_clip" as const, durationSec: 4 };
    draft.beats.unshift(talking);
    if (closing === "presenter") draft.beats[3] = talking;
    const prepareVoiceover = vi.fn().mockResolvedValueOnce({
      ...narration,
      durationSeconds: 15 - tail + 0.01,
    });
    if (closing === "presenter")
      prepareVoiceover.mockResolvedValueOnce({
        ...narration,
        durationSeconds: 14.79,
      });
    prepareVoiceover.mockResolvedValueOnce({
      ...narration,
      durationSeconds: acceptedEnd,
    });
    agentGenerateMock.mockImplementationOnce(async ({ tools }) => {
      const { draft_video_script, render_short_video, inspect_visual } = tools;
      const late = await draft_video_script.execute({
        ...draft,
        voiceover: "Die Woche ist so gut wie geplant.",
      });
      expect(late.audit.join(" ")).toContain(`leave ${tail} seconds`);
      if (closing === "presenter") {
        const early = await draft_video_script.execute({
          ...draft,
          voiceover: "Unsere Woche steht.",
        });
        expect(early.audit.join(" ")).toContain("near 14.90s");
      }
      const clean = await draft_video_script.execute(draft);
      expect(clean.audit).toEqual([]);
      expect(clean.recommendedMinVideoSec).toBe(15);
      await render_short_video.execute({ review: "Check timing" });
      await inspect_visual.execute({ render: "cut-1.mp4" });
    });
    const result = await runShortVideoPieceHarness({
      ...input,
      closing,
      reference: {
        id: "presenter",
        cutTimes: [4, 8, 12],
        durationSec: 15,
        needsPresenter: true,
        productDemo: false,
        guide: "Start with the presenter",
        shots: draft.beats.map((beat) => ({
          direction: beat.kind,
        })),
      },
      talkingCharacterVideo: Buffer.from("presenter"),
      prepareVoiceover,
    });
    expect(result.script.beats.map((beat) => beat.durationSec)).toEqual([
      4, 4, 4, 3,
    ]);
    expect(renderShortVideoBeatsMock.mock.lastCall?.[0].beats).toEqual(
      result.script.beats,
    );
  },
);

it("rewrites a line crossing a reference cut before it orders a presenter clip", async () => {
  const { input, draft } = await shortVideoFixture();
  draft.beats[0] = { kind: "talking_character_clip", durationSec: 4 };
  const prepareVoiceover = vi
    .fn()
    .mockImplementation(async ({ voiceover }) => ({
      ...narration,
      wordTimings: [
        { word: "Montag.", start: 0.4, end: 3.2 },
        {
          word: "Planen",
          start: voiceover === draft.voiceover ? 4.2 : 3.6,
          end: 4.5,
        },
        { word: "wir.", start: 4.6, end: 9.9 },
      ],
    }));
  agentGenerateMock.mockImplementationOnce(async ({ tools }) => {
    const { draft_video_script, render_short_video, inspect_visual } = tools;
    const crossing = await draft_video_script.execute({
      ...draft,
      voiceover: "Montag. Planen wir die Woche zusammen.",
    });
    expect(crossing.audit.join(" ")).toContain("4s");
    const clean = await draft_video_script.execute(draft);
    expect(clean.audit).toEqual([]);
    await render_short_video.execute({ review: "Keep the presenter cut." });
    await inspect_visual.execute({ render: "cut-1.mp4" });
  });
  const result = await runShortVideoPieceHarness({
    ...input,
    reference: {
      id: "presenter",
      cutTimes: [4, 8],
      durationSec: 11,
      needsPresenter: true,
      productDemo: false,
      guide: "Open on the presenter",
      shots: draft.beats.map((beat) => ({ direction: beat.kind })),
    },
    talkingCharacterVideo: Buffer.from("presenter"),
    prepareVoiceover,
  });
  expect(prepareVoiceover).toHaveBeenCalledTimes(2);
  expect(renderShortVideoBeatsMock.mock.lastCall?.[0].beats).toEqual(
    result.script.beats,
  );
});

it.each([
  { pass: true, adapted: false },
  { pass: false, adapted: false },
  { pass: true, adapted: true },
  { pass: false, adapted: true },
])(
  "locks the target cuts, audits footage before speech and respects the verdict (pass $pass, adapted $adapted)",
  async ({ pass, adapted }) => {
    const { input, draft } = await shortVideoFixture();
    vi.spyOn(footage, "brandFootagePreviews").mockResolvedValueOnce([
      { name: "video-1.mp4", data: Buffer.from("real video"), durationSec: 8 },
    ]);
    const adaptation = {
      sourceDurationSec: 32,
      sourceAspectRatio: "16:9",
      sourceShotCount: 9,
    };
    const shots = ["open", "motion", "CTA"].map((direction) => ({
      frames: [Buffer.from("visual guidance")],
      direction,
    }));
    const reference = {
      id: "ref",
      durationSec: 11,
      cutTimes: [3.5, 8],
      guide: "Close on warm light",
      productDemo: true,
      needsPresenter: false,
      shots,
      mp4: Buffer.from("private reference"),
      ...(adapted ? { adaptation } : {}),
    };
    const prepareVoiceover = vi.fn().mockResolvedValue(narration);
    const reviewFinalVideo = vi.fn().mockResolvedValue({
      ...videoVerdict,
      pass,
      summary: "Reveal never happens",
      findings:
        !pass && adapted
          ? [
              {
                severity: "p0",
                category: "reference_mismatch",
                detail: "Reveal never happens",
                timestampSec: 8,
                fix: "Show the outcome in the last shot.",
              },
            ]
          : [],
    });
    agentGenerateMock.mockImplementationOnce(async (cfg) => {
      const parts = cfg.prepareStep({ stepNumber: 0 }).messages[0].content;
      expect(parts[0].text).toContain(reference.guide);
      expect(parts[0].text).toContain("video-1.mp4 (8s");
      expect(parts[0].text).not.toContain("Unloaded video");
      if (adapted)
        expect(cfg.instructions).toContain("Recompose each shot for 9:16");
      expect(
        parts.filter(
          (p: { mediaType?: string }) => p.mediaType === "image/jpeg",
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(parts)).not.toContain(
        JSON.stringify(shots[0]!.frames[0]),
      );
      const { draft_video_script, render_short_video, inspect_visual } =
        cfg.tools;
      const repeated = await draft_video_script.execute({
        ...draft,
        beats: [
          { ...draft.beats[0], clipStartSec: 4.6 },
          draft.beats[1],
          draft.beats[2],
        ],
      });
      expect(repeated.audit.join(" ")).toContain("repeats footage");
      expect(repeated.audit.join(" ")).toContain("ends at 8s");
      const noDemo = await draft_video_script.execute({
        ...draft,
        beats: draft.beats.map((b) =>
          b.kind === "website_video_clip"
            ? { ...b, kind: "ai_video_clip", videoPrompt: "Fake app" }
            : b,
        ),
      });
      expect(noDemo.audit.join(" ")).toContain("real product footage");
      expect(noDemo.audit.join(" ")).toContain("AI video unavailable");
      expect(prepareVoiceover).not.toHaveBeenCalled();
      draft.beats[1]!.clipStartSec = 3.5;
      const clean = await draft_video_script.execute(draft);
      expect(clean.audit).toEqual([]);
      expect(clean.recommendedMinVideoSec).toBe(reference.durationSec);
      expect(
        cfg.prepareStep({ stepNumber: 1 }).messages[0].content[0].text,
      ).toContain("locked target cuts");
      const cut = await render_short_video.execute({
        beats: draft.beats,
        review: "Keep the timing.",
      });
      expect(cut.error).toBeUndefined();
      await inspect_visual.execute({ render: "cut-1.mp4" });
    });
    const result = await runShortVideoPieceHarness({
      ...input,
      referenceShortVideos: true,
      reference,
      brand: {
        businessName: "Local",
        brandVideos: [
          {
            name: "video-1.mp4",
            title: "Unloaded video",
            fileId: "skipped",
            durationSec: 20,
            width: null,
            height: null,
            pageUrl: "",
          },
        ],
      },
      allowBroll: false,
      prepareVoiceover,
      reviewFinalVideo,
      maxUsd: 2.2,
    });
    if (pass) {
      expect(result.reviewFindings).toBeUndefined();
    } else {
      expect(result.reviewFindings).toEqual([
        expect.stringContaining("Reveal never happens"),
      ]);
      if (adapted) {
        expect(result.reviewFindings?.[0]).toContain("reference_mismatch");
        expect(result.reviewFindings?.[0]).toContain("Show the outcome");
      }
    }
    expect(result.manifest.reviewFindings).toEqual(result.reviewFindings);
    expect(result.script.beats.map((b) => b.durationSec)).toEqual([
      3.5, 4.5, 3,
    ]);
    expect(reviewFinalVideo.mock.calls[0]?.[0].reference).toEqual({
      guide: reference.guide,
      ...(adapted ? { adaptation, cutTimes: [3.5, 8], durationSec: 11 } : {}),
    });
    expect(result.manifest.reference).toEqual({
      id: "ref",
      cutTimes: [3.5, 8],
      durationSec: 11,
      ...(adapted ? { adaptation } : {}),
    });
    expect(JSON.stringify(result.manifest)).not.toContain('"type":"Buffer"');
  },
);
