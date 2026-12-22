import { writeFile } from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { captionFontsDir, runFfmpeg } from "@/lib/ffmpeg";
import { wordStarts } from "../soko-bot/voiceover";
import {
  auditShortVideoAudioSync,
  buildOverlayHtml,
  buildShortVideoAiMotionPrompt,
  buildShortVideoAssSubtitles,
  buildShortVideoMusicOnlyMuxArgs,
  buildShortVideoVoiceMusicMuxArgs,
  buildSubtitlePhraseCues,
  cutPresenterBeatsAtPhrases,
  fitEndingToSpeech,
  pickShortVideoLogoAsset,
  presenterCutsInsidePhrases,
  type RenderShortVideoBeatsInput,
  renderShortVideoBeats,
  shortVideoStudioScene,
  siteCardShotSize,
  solidBandHeight,
  speechEndSec,
  timeShortVideoBeats,
} from "./short-video-harness-renderer";

vi.mock("@/lib/ffmpeg", async (original) => ({
  ...(await original<typeof import("@/lib/ffmpeg")>()),
  runFfmpeg: vi.fn(),
  captionFontsDir: vi.fn(),
}));

describe("site capture card", () => {
  it("draws every capture at its own aspect ratio", () => {
    for (const capture of [
      { width: 1440, height: 640 },
      { width: 1440, height: 900 },
      { width: 1440, height: 1300 },
      { width: 600, height: 300 },
    ]) {
      const shot = siteCardShotSize(capture);
      expect(shot.width / shot.height).toBeCloseTo(
        capture.width / capture.height,
        1,
      );
      expect(shot.width).toBeLessThanOrEqual(capture.width);
      expect(shot.height).toBeLessThanOrEqual(560);
    }
  });

  it("spans a wide desktop capture across the card so its words stay readable", () => {
    expect(siteCardShotSize({ width: 1440, height: 640 })).toEqual({
      width: 1000,
      height: 444,
    });
    expect(siteCardShotSize({ width: 600, height: 300 })).toEqual({
      width: 600,
      height: 300,
    });
  });
});

describe("short-video reference shots", () => {
  const shot = {
    frames: [Buffer.from("entry"), Buffer.from("middle"), Buffer.from("exit")],
    clip: Buffer.from("silent extract"),
    direction: "Low camera, slow push through morning light",
  };

  it("uses only the middle frame for style on a supported editor", () => {
    const request = shortVideoStudioScene(
      {
        kind: "studio_scene",
        durationSec: 3,
        scenePrompt: "Local brand's ceramic cup",
      },
      shot,
      ["mai-image-2-7", "nano-banana-2-1"],
    );
    expect(request.model).toBe("nano-banana-2-1");
    expect(request.referenceImages).toMatchObject([
      { purpose: "style", bytes: shot.frames[1] },
    ]);
    expect(request.prompt).toContain("Local brand's ceramic cup");
    expect(request.prompt).toContain(shot.direction);
    expect(request.prompt).toContain("Never copy");
  });

  it("keeps the direction in text on an editor without style inputs", () => {
    const request = shortVideoStudioScene(
      { kind: "studio_scene", durationSec: 3, studioModel: "mai-image-2-7" },
      shot,
      ["mai-image-2-7", "nano-banana-2-1"],
    );
    expect(request.referenceImages).toBeUndefined();
    expect(request.prompt).toContain(shot.direction);
  });

  it("caches motion by both brief and reference, with a frame when motion is absent", () => {
    const first = buildShortVideoAiMotionPrompt("Zoom", null, shot);
    expect(first.reference).toEqual({
      data: shot.clip,
      mediaType: "video/mp4",
    });
    expect(first.motionPrompt).toContain(shot.direction);
    const same = buildShortVideoAiMotionPrompt("  zoom ", null, shot);
    expect(same.promptCacheKey).toBe(first.promptCacheKey);
    const other = buildShortVideoAiMotionPrompt("Zoom", null, {
      ...shot,
      clip: Buffer.from("other"),
    });
    expect(other.promptCacheKey).not.toBe(first.promptCacheKey);
    const still = buildShortVideoAiMotionPrompt("Zoom", null, {
      ...shot,
      clip: undefined,
    });
    expect(still.reference).toEqual({
      data: shot.frames[1],
      mediaType: "image/jpeg",
    });
    expect(buildShortVideoAiMotionPrompt("Zoom").reference).toBeUndefined();
  });
});

describe("short-video-harness-renderer talking beats", () => {
  it("rejects talking beats without a lip-sync clip instead of downgrading to a still presenter portrait", async () => {
    const png = await sharp({
      create: { width: 12, height: 20, channels: 3, background: "#504030" },
    })
      .png()
      .toBuffer();
    vi.mocked(captionFontsDir).mockResolvedValue("/fonts");
    const ffmpeg = vi
      .mocked(runFfmpeg)
      .mockReset()
      .mockImplementation(async (args) => {
        const output = args.at(-1)!;
        await writeFile(
          output,
          output.endsWith(".png") ? png : Buffer.from("clip"),
        );
      });
    const baseInput: RenderShortVideoBeatsInput = {
      beats: [
        {
          kind: "talking_character_clip",
          durationSec: 3,
          onScreenText: "Plan together",
        },
        { kind: "talking_character_clip", durationSec: 3 },
      ],
      renderer: {
        backend: "sandbox",
        render: vi.fn().mockResolvedValue({ png }),
        renderBatch: vi.fn(),
      },
      assets: { "char-mara-candid.png": png },
      wordTimings: [{ start: 0.5, end: 1.5, word: "Hello" }],
      talkingCharacterClips: new Map([[1, Buffer.from("second")]]),
    };

    await expect(renderShortVideoBeats(baseInput)).rejects.toThrow(
      /Beat 1 \(talking_character_clip\) has no lip-sync clip/,
    );

    const rendered = await renderShortVideoBeats({
      ...baseInput,
      talkingCharacterClips: new Map([
        [0, Buffer.from("first")],
        [1, Buffer.from("second")],
      ]),
    });
    expect(rendered.beats.map((b) => b.kind)).toEqual([
      "talking_character_clip",
      "talking_character_clip",
    ]);
    const commands = ffmpeg.mock.calls.map(([args]) => args.join(" "));
    expect(
      commands.some((command) => command.includes("ass=captions.ass")),
    ).toBe(true);
    expect(
      commands.some((command) => command.includes("stop_duration=1.0")),
    ).toBe(false);
    expect(
      commands.some((command) => command.includes("stop_duration=3.000")),
    ).toBe(true);
  });

  it("lays the subtitle panel over the brand's own product video, as over a phone page", async () => {
    const png = await sharp({
      create: { width: 12, height: 20, channels: 4, background: "#00000000" },
    })
      .png()
      .toBuffer();
    vi.mocked(captionFontsDir).mockResolvedValue("/fonts");
    const ffmpeg = vi
      .mocked(runFfmpeg)
      .mockReset()
      .mockImplementation(async (args) => {
        const output = args.at(-1)!;
        await writeFile(
          output,
          output.endsWith(".png") ? png : Buffer.from("clip"),
        );
      });
    const render = vi.fn().mockResolvedValue({ png });
    const input: RenderShortVideoBeatsInput = {
      beats: [
        {
          kind: "website_video_clip",
          durationSec: 3,
          videoAsset: "video-1.mp4",
        },
      ],
      renderer: { backend: "sandbox", render, renderBatch: vi.fn() },
      assets: {},
      videoAssets: { "video-1.mp4": Buffer.from("footage") },
      wordTimings: [{ start: 0.5, end: 1.5, word: "Hello" }],
    };

    await renderShortVideoBeats(input);
    const clip = ffmpeg.mock.calls
      .map(([args]) => args.join(" "))
      .find((command) => command.includes("src-1.mp4"));
    expect(clip).toContain("beat-1-video-panel.png");
    expect(
      render.mock.calls.some(([call]) => String(call.html).includes("71.3%")),
    ).toBe(true);

    ffmpeg.mockClear();
    await renderShortVideoBeats({ ...input, subtitles: false });
    const bare = ffmpeg.mock.calls
      .map(([args]) => args.join(" "))
      .find((command) => command.includes("src-1.mp4"));
    expect(bare).not.toContain("video-panel");
  });

  it("reports missing lip-sync clip error cleanly when no talking clip or portrait video is present", async () => {
    await expect(
      renderShortVideoBeats({
        beats: [{ kind: "talking_character_clip", durationSec: 3 }],
        renderer: { backend: "sandbox", render: vi.fn(), renderBatch: vi.fn() },
        assets: {},
      }),
    ).rejects.toThrow(/Beat 1 \(talking_character_clip\) has no lip-sync clip/);
  });

  it("rejects character_pose beats outright instead of rendering a frozen presenter still", async () => {
    const png = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 3,
        background: { r: 20, g: 30, b: 40 },
      },
    })
      .png()
      .toBuffer();

    await expect(
      renderShortVideoBeats({
        beats: [
          {
            kind: "character_pose",
            durationSec: 3,
            poseAsset: "char-mara-candid.png",
          },
        ],
        renderer: { backend: "sandbox", render: vi.fn(), renderBatch: vi.fn() },
        assets: { "char-mara-candid.png": png },
      }),
    ).rejects.toThrow(/Beat 1 \(character_pose\) is disabled in Reels/);
  });
});

describe("short-video-harness-renderer logo selection", () => {
  it("prefers logo-light.png when present, falling back to logo-dark.png and logo.png", () => {
    expect(
      pickShortVideoLogoAsset({
        "logo-light.png": Buffer.from("a"),
        "logo-dark.png": Buffer.from("b"),
      }),
    ).toBe("logo-light.png");
    expect(
      pickShortVideoLogoAsset({
        "logo-dark.png": Buffer.from("b"),
        "logo.png": Buffer.from("c"),
      }),
    ).toBe("logo-dark.png");
    expect(pickShortVideoLogoAsset({ "logo.png": Buffer.from("c") })).toBe(
      "logo.png",
    );
    expect(pickShortVideoLogoAsset({})).toBeNull();
  });

  it("wraps dark-ink logos in a light pill while rendering light-ink logos directly", () => {
    const darkLogoHtml = buildOverlayHtml({
      headline: "See what ships",
      accent: "#11f250",
      logoAsset: "logo-dark.png",
      isFirstBeat: true,
    });
    expect(darkLogoHtml).toContain(
      '<div class="logo-pill"><img class="logo" src="asset:logo-dark.png"',
    );

    const lightLogoHtml = buildOverlayHtml({
      headline: "See what ships",
      accent: "#ff51ff",
      logoAsset: "logo-light.png",
      isFirstBeat: true,
    });
    expect(lightLogoHtml).toContain(
      '<img class="logo" src="asset:logo-light.png"',
    );
    expect(lightLogoHtml).not.toContain('<div class="logo-pill">');
  });

  it("supports top-positioned face-safe hook captions for talking-head beats", () => {
    const topHtml = buildOverlayHtml({
      headline: "Stop paying $10k/mo",
      accent: "#ff51ff",
      logoAsset: "logo-light.png",
      isFirstBeat: true,
      captionPosition: "top",
    });
    expect(topHtml).toContain("top: 322px;");
    expect(topHtml).not.toContain("bottom: 700px;");
  });

  it("puts words on a phone page on a solid panel and keeps the subtitle panel", () => {
    const onPage = buildOverlayHtml({
      headline: "Open Studio at nmkr.io",
      accent: "#11f250",
      logoAsset: "logo-dark.png",
      isFirstBeat: false,
      captionPosition: "top",
      onPhonePage: { subtitlePanel: true },
    });
    expect(onPage).toContain(
      "background: color-mix(in srgb, #11f250 14%, #0b0d12);",
    );
    expect(onPage).toContain("#11f250 71%");
    expect(onPage).not.toContain("rgba(7, 9, 13, 0.72) 0%");

    const noSubtitles = buildOverlayHtml({
      headline: "Open Studio at nmkr.io",
      accent: "#11f250",
      logoAsset: null,
      isFirstBeat: false,
      onPhonePage: { subtitlePanel: false },
    });
    expect(noSubtitles).toContain("background: transparent;");
    expect(noSubtitles).not.toContain("#11f250 71%");
    expect(onPage).toContain("top: 0; left: 0; width: 1080px;");
    expect(onPage).not.toContain("border-radius: 28px");
  });

  it("cuts away from a presenter before the next phrase starts", () => {
    const words = [
      { word: "Claims", start: 0.1, end: 0.6 },
      { word: "aren't", start: 0.62, end: 1.0 },
      { word: "event", start: 1.02, end: 1.4 },
      { word: "signups.", start: 1.42, end: 2.05 },
      { word: "Set", start: 2.2, end: 2.4 },
      { word: "up", start: 2.42, end: 2.6 },
      { word: "the", start: 2.62, end: 2.7 },
      { word: "drop", start: 2.72, end: 3.2 },
    ];
    const beats = cutPresenterBeatsAtPhrases(
      [
        { kind: "talking_character_clip", durationSec: 3.1 },
        { kind: "site_capture", durationSec: 3 },
        { kind: "html_card", durationSec: 2.5 },
      ],
      words,
    );
    expect(beats.map((beat) => beat.durationSec)).toEqual([2.16, 3.94, 2.5]);

    const presenterNext = cutPresenterBeatsAtPhrases(
      [
        { kind: "talking_character_clip", durationSec: 3.1 },
        { kind: "talking_character_clip", durationSec: 3 },
      ],
      words,
    );
    // The second presenter would start inside "drop", so it starts at "Set".
    expect(presenterNext.map((beat) => beat.durationSec)).toEqual([2.16, 3.94]);
  });

  it("keeps the next line out of a presenter's beat, or says where the cut must go", () => {
    // torre-vision.com, 2026-12-21: the presenter closed her mouth after
    // "No brief." while "The" played, because the shot after her was too long
    // to take the earlier cut.
    const words = [
      { word: "No", start: 0.2, end: 1.4 },
      { word: "brief.", start: 1.5, end: 2.2 },
      { word: "The", start: 2.34, end: 2.6 },
      { word: "plan.", start: 2.62, end: 3.3 },
      { word: "Then", start: 3.5, end: 9 },
    ];
    const timed = cutPresenterBeatsAtPhrases(
      [
        { kind: "talking_character_clip", durationSec: 2.84 },
        { kind: "site_capture", durationSec: 4.5 },
        { kind: "html_card", durationSec: 3 },
      ],
      words,
    );
    expect(timed.map((beat) => beat.durationSec)).toEqual([3.46, 3.88, 3]);
    expect(presenterCutsInsidePhrases(timed, words)).toEqual([]);

    // Without the cut after "plan." no cut fits, and the render is refused.
    const runOn = words
      .with(3, { word: "plan", start: 2.62, end: 3.3 })
      .with(4, { word: "Then", start: 3.32, end: 9 });
    const stuck = cutPresenterBeatsAtPhrases(
      [
        { kind: "talking_character_clip", durationSec: 2.84 },
        { kind: "site_capture", durationSec: 4.5 },
        { kind: "html_card", durationSec: 3 },
      ],
      runOn,
    );
    expect(stuck.map((beat) => beat.durationSec)).toEqual([2.84, 4.5, 3]);
    expect(presenterCutsInsidePhrases(stuck, runOn)).toEqual([
      { beat: 1, atSec: 2.84, cutsSec: [2.3] },
    ]);
  });

  it("brings a presenter on at a phrase, not in the middle of one", () => {
    const words = [
      { word: "Plan", start: 0.1, end: 3.9 },
      { word: "every", start: 4, end: 7.6 },
      { word: "role.", start: 7.65, end: 8.1 },
      { word: "Try", start: 8.3, end: 8.5 },
      { word: "this", start: 8.52, end: 11 },
    ];
    const scripted = [
      { kind: "site_capture", durationSec: 4 },
      { kind: "site_capture", durationSec: 3.8 },
      { kind: "talking_character_clip", durationSec: 3 },
      { kind: "html_card", durationSec: 2.5 },
    ];
    const timed = cutPresenterBeatsAtPhrases(scripted, words);
    expect(timed.map((beat) => beat.durationSec)).toEqual([4, 4.26, 2.54, 2.5]);
    expect(cutPresenterBeatsAtPhrases(timed, words)).toEqual(timed);
  });

  it("cuts away after a presenter's sentence even when it is under two seconds", () => {
    const words = [
      { word: "Stop", start: 0.1, end: 0.9 },
      { word: "guessing.", start: 0.95, end: 1.6 },
      { word: "Your", start: 1.74, end: 1.9 },
      { word: "calendar", start: 1.92, end: 4 },
    ];
    const cut = (said: typeof words) =>
      cutPresenterBeatsAtPhrases(
        [
          { kind: "talking_character_clip", durationSec: 2.4 },
          { kind: "site_capture", durationSec: 3 },
        ],
        said,
      ).map((beat) => beat.durationSec);
    expect(cut(words)).toEqual([1.7, 3.7]);
    // Timings can overlap; the cut still settles.
    expect(
      cut(words.with(1, { word: "guessing.", start: 0.95, end: 1.9 })),
    ).toEqual([1.7, 3.7]);
    // A comma that early is no reason to leave the presenter.
    expect(
      cut(words.with(1, { word: "guessing,", start: 0.95, end: 1.6 })),
    ).toEqual([2.4, 3]);
  });

  it("times a film the same way twice, at lengths every beat may have", () => {
    const words = Array.from({ length: 48 }, (_, i) => ({
      word: i % 7 === 6 ? "end." : i % 5 === 4 ? "pause," : "word",
      start: i * 0.33 + 0.1,
      end: i * 0.33 + 0.38,
    }));
    const presenter = "talking_character_clip";
    for (const kinds of [
      [presenter, "site_capture", presenter, "studio_scene", "html_card"],
      ["studio_scene", presenter, presenter, "site_capture", presenter],
    ]) {
      for (const lengths of [
        [2, 2, 2, 2, 2],
        [3.1, 4.4, 2.7, 3.3, 2.5],
        [4.5, 4.5, 4.5, 4.5, 4.5],
        [2.3, 4.1, 3.6, 2.2, 4],
      ]) {
        const timed = timeShortVideoBeats(
          kinds.map((kind, i) => ({ kind, durationSec: lengths[i]! })),
          words,
          16.1,
        );
        expect(timeShortVideoBeats(timed, words, 16.1)).toEqual(timed);
        for (const { kind, durationSec } of timed) {
          expect(durationSec).toBeLessThanOrEqual(5);
          expect(durationSec).toBeGreaterThanOrEqual(
            kind === presenter ? 1.2 : 2,
          );
        }
      }
    }
  });

  it("ends a presenter just after the voiceover and never cuts the speech off", () => {
    const presenterLast = [
      { kind: "studio_scene", durationSec: 4.5 },
      { kind: "site_capture", durationSec: 4.5 },
      { kind: "html_card", durationSec: 4.55 },
      { kind: "talking_character_clip", durationSec: 2.95 },
    ];
    const overshoot = fitEndingToSpeech(presenterLast, 16);
    expect(overshoot.at(-1)!.durationSec).toBeCloseTo(2.55, 2);
    const shortCut = fitEndingToSpeech(
      presenterLast.map((beat, i) =>
        i === 3 ? { ...beat, durationSec: 2.05 } : beat,
      ),
      16,
    );
    expect(shortCut.at(-1)!.durationSec).toBeCloseTo(2.55, 2);
    for (const beats of [overshoot, shortCut]) {
      expect(
        auditShortVideoAudioSync({ beats, voiceoverDurationSec: 16 }).findings,
      ).toEqual([]);
    }

    const presenterThenCard = fitEndingToSpeech(
      [
        { kind: "talking_character_clip", durationSec: 4 },
        { kind: "talking_character_clip", durationSec: 4 },
        { kind: "html_card", durationSec: 2 },
      ],
      7,
    );
    expect(presenterThenCard.map((beat) => beat.durationSec)).toEqual([
      4, 3.1, 2.9,
    ]);

    expect(fitEndingToSpeech(presenterLast, null)).toEqual(presenterLast);
    expect(speechEndSec([{ end: 15.8 }], 16.2)).toBe(16.2);
    expect(speechEndSec([], null)).toBeNull();
  });

  it("never shows two subtitle cues at once, even across a chunk boundary", () => {
    const words = [
      { word: "the", start: 10.0, end: 10.1 },
      { word: "edition,", start: 10.12, end: 10.5 },
      { word: "payment", start: 10.52, end: 10.95 },
      { word: "tokens", start: 10.97, end: 11.3 },
      { word: "and", start: 11.31, end: 11.36 },
      { word: "network", start: 11.37, end: 11.8 },
    ];
    const times = buildShortVideoAssSubtitles({ words, accent: "#11f250" })
      .split("\n")
      .filter((line) => line.startsWith("Dialogue:"))
      .map((line) => {
        const [, start, end] = line.split(",");
        const sec = (t: string) => {
          const [h, m, s] = t.split(":").map(Number);
          return h! * 3600 + m! * 60 + s!;
        };
        return { start: sec(start!), end: sec(end!) };
      });
    expect(times).toHaveLength(6);
    for (let i = 1; i < times.length; i++)
      expect(times[i - 1]!.end).toBeLessThanOrEqual(times[i]!.start);

    const cues = buildSubtitlePhraseCues({ words });
    expect(cues).toHaveLength(2);
    expect(cues[0]!.end).toBeLessThanOrEqual(cues[1]!.start);
  });

  it("measures how far a full-width opaque band reaches down an overlay", async () => {
    const band = await sharp({
      create: {
        width: 1080,
        height: 1920,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: {
            create: {
              width: 1080,
              height: 430,
              channels: 4,
              background: { r: 20, g: 30, b: 20, alpha: 1 },
            },
          },
          top: 0,
          left: 0,
        },
      ])
      .png()
      .toBuffer();
    expect(await solidBandHeight(band)).toBe(430);

    const empty = await sharp({
      create: {
        width: 1080,
        height: 1920,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    expect(await solidBandHeight(empty)).toBe(0);
  });

  it("builds synced word-by-word ASS subtitles with accent highlight and skips excluded CTA ranges", () => {
    const words = wordStarts([
      { text: "M", start: 0.0, end: 0.1 },
      { text: "a", start: 0.1, end: 0.2 },
      { text: "r", start: 0.2, end: 0.3 },
      { text: "k", start: 0.3, end: 0.4 },
      { text: " ", start: 0.4, end: 0.45 },
      { text: "l", start: 0.45, end: 0.55 },
      { text: "i", start: 0.55, end: 0.65 },
      { text: "v", start: 0.65, end: 0.75 },
      { text: "e", start: 0.75, end: 0.85 },
      { text: " ", start: 0.85, end: 0.9 },
      { text: "c", start: 13.5, end: 13.7 },
      { text: "t", start: 13.7, end: 13.9 },
      { text: "a", start: 13.9, end: 14.1 },
    ]);
    expect(words).toEqual([
      { word: "Mark", start: 0, end: 0.4 },
      { word: "live", start: 0.45, end: 0.85 },
      { word: "cta", start: 13.5, end: 14.1 },
    ]);

    const ass = buildShortVideoAssSubtitles({
      words,
      accent: "#ff51ff",
      excludedRanges: [{ start: 13.0, end: 16.0 }],
    });
    expect(ass).toContain("&H00FF51FF&");
    expect(ass).toContain(",380,1");
    expect(ass).toContain("Mark");
    expect(ass).toContain("live");
    expect(ass).not.toContain("cta");

    const cues = buildSubtitlePhraseCues({
      words,
      excludedRanges: [{ start: 13.0, end: 16.0 }],
    });
    expect(cues).toHaveLength(1);
    expect(cues[0]?.words).toEqual(["Mark", "live"]);
  });

  it("audits audio sync and flags silent talking-head overshoot and truncated voiceover", () => {
    const overshoot = auditShortVideoAudioSync({
      beats: [
        { kind: "talking_character_clip", durationSec: 4 },
        { kind: "ai_video_clip", durationSec: 6 },
        { kind: "talking_character_clip", durationSec: 4 },
        { kind: "html_card", durationSec: 2.5 },
      ],
      voiceoverDurationSec: 12.12,
      wordTimings: [
        { word: "Intro", start: 0.2, end: 1.0 },
        { word: "Calendar", start: 11.4, end: 12.1 },
      ],
    });
    expect(
      overshoot.findings.some(
        (f) => f.code === "talking_beat_overshoots_speech",
      ),
    ).toBe(true);

    const truncated = auditShortVideoAudioSync({
      beats: [
        { kind: "talking_character_clip", durationSec: 3 },
        { kind: "site_capture", durationSec: 4 },
        { kind: "html_card", durationSec: 3 },
      ],
      voiceoverDurationSec: 12.5,
      wordTimings: [{ word: "Start", start: 0.1, end: 0.8 }],
    });
    expect(
      truncated.findings.some((f) => f.code === "voiceover_truncated"),
    ).toBe(true);

    const clean = auditShortVideoAudioSync({
      beats: [
        { kind: "talking_character_clip", durationSec: 3 },
        { kind: "ai_video_clip", durationSec: 4 },
        { kind: "talking_character_clip", durationSec: 4 },
        { kind: "html_card", durationSec: 3 },
      ],
      voiceoverDurationSec: 11.1,
      wordTimings: [
        { word: "Start", start: 0.2, end: 0.9 },
        { word: "Done", start: 10.2, end: 11.0 },
      ],
    });
    expect(clean.findings).toHaveLength(0);
  });

  it("builds FFmpeg 6-safe voice+music and music-only mux args without -stream_loop -1", () => {
    const voiceMusic = buildShortVideoVoiceMusicMuxArgs({
      muxVideoPath: "v.mp4",
      voicePath: "voice.audio",
      musicPath: "music.audio",
      totalDuration: 14.5,
      finalPath: "out.mp4",
    });
    expect(voiceMusic).not.toContain("-stream_loop");
    const filterIdx = voiceMusic.indexOf("-filter_complex");
    expect(filterIdx).toBeGreaterThan(-1);
    const graph = voiceMusic[filterIdx + 1] ?? "";
    expect(graph).toContain("channel_layouts=stereo");
    expect(graph).toContain("apad=whole_dur=14.500");
    expect(graph).toContain("aloop=loop=-1:");
    expect(graph).toContain("sidechaincompress=");
    expect(graph).toContain("afade=t=out:");
    expect(graph).toContain("amix=inputs=2:duration=first");
    expect(graph).toContain("loudnorm=I=-14:TP=-1.5:LRA=11");

    const musicOnly = buildShortVideoMusicOnlyMuxArgs({
      muxVideoPath: "v.mp4",
      musicPath: "music.audio",
      totalDuration: 12,
      finalPath: "out.mp4",
    });
    expect(musicOnly).not.toContain("-stream_loop");
    const afIdx = musicOnly.indexOf("-af");
    expect(afIdx).toBeGreaterThan(-1);
    const af = musicOnly[afIdx + 1] ?? "";
    expect(af).toContain("channel_layouts=stereo");
    expect(af).toContain("aloop=loop=-1:");
    expect(af).toContain("afade=t=out:");
  });

  it("strips dangling trailing comma on the final visible subtitle word before an excluded CTA card", () => {
    const ass = buildShortVideoAssSubtitles({
      words: [
        { word: "Minting", start: 0.1, end: 0.5 },
        { word: "is", start: 0.5, end: 0.7 },
        { word: "handled,", start: 0.7, end: 1.1 },
        { word: "cta", start: 13.5, end: 14.0 },
      ],
      accent: "#11f250",
      excludedRanges: [{ start: 13.0, end: 16.0 }],
    });
    expect(ass).toContain("handled");
    expect(ass).not.toContain("handled,");
  });
});
