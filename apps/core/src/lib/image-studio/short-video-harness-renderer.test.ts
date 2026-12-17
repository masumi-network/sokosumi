import { writeFile } from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { captionFontsDir, runFfmpeg } from "@/lib/ffmpeg";
import { wordStarts } from "../soko-bot/voiceover";
import {
  auditShortVideoAudioSync,
  buildOverlayHtml,
  buildShortVideoAssSubtitles,
  buildShortVideoMusicOnlyMuxArgs,
  buildShortVideoVoiceMusicMuxArgs,
  buildSubtitlePhraseCues,
  pickShortVideoLogoAsset,
  type RenderShortVideoBeatsInput,
  renderShortVideoBeats,
} from "./short-video-harness-renderer";

vi.mock("@/lib/ffmpeg", async (original) => ({
  ...(await original<typeof import("@/lib/ffmpeg")>()),
  runFfmpeg: vi.fn(),
  captionFontsDir: vi.fn(),
}));

describe("short-video-harness-renderer talking beats", () => {
  it.each(["portrait", "registered pose"])(
    "uses a moving %s with overlays and subtitles only until the missing lip-sync clip arrives",
    async (source) => {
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
      const input: RenderShortVideoBeatsInput = {
        beats: [
          {
            kind: "talking_character_clip",
            durationSec: 3,
            onScreenText: "Plan together",
          },
          { kind: "talking_character_clip", durationSec: 3 },
        ],
        renderer: {
          backend: "browser",
          render: vi.fn().mockResolvedValue({ png }),
          renderBatch: vi.fn(),
        },
        assets:
          source === "registered pose" ? { "char-mara-candid.png": png } : {},
        portraitPng: source === "portrait" ? png : undefined,
        wordTimings: [{ start: 0.5, end: 1.5, word: "Hello" }],
        talkingCharacterClips: new Map([[1, Buffer.from("second")]]),
      };
      const fallback = await renderShortVideoBeats(input);
      expect(fallback.beats.map((b) => b.kind)).toEqual([
        "character_pose",
        "talking_character_clip",
      ]);
      const commands = ffmpeg.mock.calls.map(([args]) => args.join(" "));
      expect(
        commands.some(
          (command) =>
            command.includes("zoompan=") && command.includes("overlay="),
        ),
      ).toBe(true);
      expect(
        commands.some((command) => command.includes("ass=captions.ass")),
      ).toBe(true);

      const retried = await renderShortVideoBeats({
        ...input,
        previousBeats: new Map(fallback.beats.map((beat) => [beat.hash, beat])),
        talkingCharacterClips: new Map([
          [0, Buffer.from("first")],
          [1, Buffer.from("second")],
        ]),
      });
      expect(retried.beats[0]?.kind).toBe("talking_character_clip");
      expect(retried.beats[0]?.hash).not.toBe(fallback.beats[0]?.hash);
      expect(retried.beats[1]?.hash).toBe(fallback.beats[1]?.hash);
    },
  );

  it("reports the missing portrait if a talking beat has no usable media", async () => {
    await expect(
      renderShortVideoBeats({
        beats: [{ kind: "talking_character_clip", durationSec: 3 }],
        renderer: { backend: "browser", render: vi.fn(), renderBatch: vi.fn() },
        assets: {},
      }),
    ).rejects.toThrow(/Beat 1.*portrait/);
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
