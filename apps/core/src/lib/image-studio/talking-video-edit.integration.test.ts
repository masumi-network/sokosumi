import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";

import { runFfmpeg } from "@/lib/ffmpeg";
import { fitVideoPicture } from "./talking-video";
import {
  editShortVideo,
  planShortVideo,
  readingTimings,
  reviewPresenterFallback,
  type ShortVideoEditInput,
  talkingVideoEditArgs,
  talkingVideoSubtitles,
  videoMusicMix,
} from "./talking-video-edit";
import { VIDEO_LAYOUTS } from "./video-layout";
import * as voiceoverCards from "./voiceover-cards";

const { fonts, judge } = vi.hoisted(() => ({ fonts: vi.fn(), judge: vi.fn() }));
vi.mock("ai", () => ({ generateText: judge, Output: { object: vi.fn() } }));
vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: vi.fn(() => ({
    providerOptions: { gateway: { only: ["vertex"] } },
  })),
}));
vi.mock("@/lib/ffmpeg", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ffmpeg")>()),
  captionFontsDir: fonts,
}));

it.runIf(process.env.FFMPEG_PATH)(
  "reproduces the reviewed and repaired masters on retry with timed titles, a site and a ducked score",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "short-smoke-"));
    try {
      const fontDir = join(dir, "fonts");
      await mkdir(fontDir);
      fonts.mockResolvedValue(process.env.VIDEO_REVIEW_FONTS ?? fontDir);
      const words = readingTimings(
        "Missed the train? One tap. Catch the next one.",
      );
      const seconds = words.at(-1)!.end;
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          `sine=frequency=620:duration=${seconds}`,
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=220:duration=1",
          "-map",
          "0:a",
          "voice.mp3",
          "-map",
          "1:a",
          "bed.wav",
        ],
        { cwd: dir, timeoutMs: 10_000 },
      );
      const picture = await sharp(
        Buffer.from(
          '<svg width="1080" height="1920"><rect width="1080" height="1920" fill="#224450"/><circle cx="540" cy="860" r="210" fill="#45c3b4"/></svg>',
        ),
      )
        .jpeg()
        .toBuffer();
      const page = await sharp(
        Buffer.from(
          '<svg width="1080" height="3200"><rect width="1080" height="3200" fill="white"/><rect x="140" y="740" width="670" height="180" rx="50" fill="#12686a"/></svg>',
        ),
      )
        .jpeg()
        .toBuffer();
      const sheets: Buffer[] = [];
      const hashes: string[] = [];
      judge.mockImplementation(async ({ messages }) => {
        const content = messages[0].content;
        const { beats } = JSON.parse(content[0].text);
        sheets.push(Buffer.from(content[1].image));
        if (process.env.VIDEO_REVIEW_DIR)
          await writeFile(
            join(process.env.VIDEO_REVIEW_DIR, `sheet-${sheets.length}.jpg`),
            content[1].image,
          );
        expect(beats.map((beat: { shot: string }) => beat.shot)).toEqual([
          "picture",
          "page",
          "picture",
        ]);
        return {
          output: {
            frames: beats.flatMap((beat: { frames: string[] }) =>
              beat.frames.map((id) => ({
                id,
                issue:
                  sheets.length % 2 === 1 && id === "B2.1" ? "overlay" : "ok",
                reuse: 0,
              })),
            ),
          },
        };
      });
      const input: ShortVideoEditInput = {
        words,
        seconds,
        voice: await readFile(join(dir, "voice.mp3")),
        music: await readFile(join(dir, "bed.wav")),
        pictures: [{ bytes: picture }],
        page,
        hookLine: "A faster way home",
        format: "voiceover",
        withReview: async (master, review) => {
          const bytes =
            typeof master === "string" ? await readFile(master) : master;
          hashes.push(createHash("sha256").update(bytes).digest("hex"));
          return review();
        },
      };
      const result = await editShortVideo(input);
      expect(sheets).toHaveLength(2);
      const tiles = await Promise.all(
        sheets.map(async (sheet) => sharp(sheet).raw().toBuffer()),
      );
      expect(tiles[0]!.equals(tiles[1]!)).toBe(false);
      const retry = await editShortVideo(input);
      expect(hashes).toHaveLength(4);
      expect(hashes[0]).not.toBe(hashes[1]);
      expect(hashes.slice(2)).toEqual(hashes.slice(0, 2));
      expect(createHash("sha256").update(retry!.bytes).digest("hex")).toBe(
        hashes[1],
      );
      expect(Buffer.from(retry!.bytes).includes("x264 - core")).toBe(false);
      expect(result!.durationSeconds).toBeCloseTo(seconds);
      expect(Buffer.from(result!.bytes.subarray(4, 8)).toString("ascii")).toBe(
        "ftyp",
      );
      await writeFile(join(dir, "short.mp4"), result!.bytes);
      if (process.env.VIDEO_REVIEW_DIR)
        await writeFile(
          join(process.env.VIDEO_REVIEW_DIR, "short.mp4"),
          result!.bytes,
        );
      await runFfmpeg(
        [
          "-i",
          "short.mp4",
          "-vf",
          "fps=2,scale=108:192,format=gray",
          "-an",
          "-f",
          "rawvideo",
          "samples.gray",
        ],
        { cwd: dir, timeoutMs: 10_000 },
      );
      const frames = await readFile(join(dir, "samples.gray"));
      const pixel = (sample: number, x: number, y: number) =>
        frames[sample * 108 * 192 + y * 108 + x]!;
      // The circle travels up before the cut to the white page. On return, its radius grows.
      expect(pixel(0, 54, 63)).toBeLessThan(pixel(2, 54, 63));
      expect(pixel(4, 20, 50)).toBeGreaterThan(230);
      expect(pixel(4, 95, 50)).toBeLessThan(200);
      expect(pixel(6, 32, 86)).toBeLessThan(pixel(9, 32, 86));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "keeps the last syllable on the caption clock across fractional-frame cuts",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "sync-smoke-"));
    try {
      // Each of twelve 620 ms cuts lands between frames at 30 fps.
      const words = Array.from({ length: 12 }, (_, i) => ({
        text: "Cut.",
        start: i * 0.62,
        end: (i + 1) * 0.62,
      }));
      const plan = planShortVideo(words, 7.44, {
        format: "voiceover",
        pictures: 0,
        page: false,
        endCard: false,
      })!;
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=880:duration=0.08,adelay=7310,apad=whole_dur=7.44",
          "voice.wav",
        ],
        { cwd, timeoutMs: 10000 },
      );
      await writeFile(
        join(cwd, "titles.ass"),
        talkingVideoSubtitles(plan, null),
      );
      await mkdir(join(cwd, "fonts"));
      await runFfmpeg(
        talkingVideoEditArgs(
          plan,
          {
            subtitles: "titles.ass",
            fontsDir: "fonts",
            voice: "voice.wav",
            output: "sync.mp4",
          },
          { ...VIDEO_LAYOUTS["9:16"], frame: { width: 108, height: 192 } },
        ),
        { cwd, timeoutMs: 10000 },
      );
      await runFfmpeg(
        [
          "-i",
          "sync.mp4",
          "-vn",
          "-ac",
          "1",
          "-ar",
          "8000",
          "-f",
          "s16le",
          "sync.pcm",
        ],
        { cwd, timeoutMs: 10000 },
      );
      const samples = await readFile(join(cwd, "sync.pcm"));
      const first = samples.findIndex(
        (_, i) => i % 2 === 0 && Math.abs(samples.readInt16LE(i)) > 200,
      );
      expect(first / 16000).toBeCloseTo(7.31, 1);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
  30000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "ducks the music during speech and restores it before the fade",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "duck-smoke-"));
    try {
      const mix = videoMusicMix({
        voice: "0:a",
        music: "1:a",
        seconds: 4,
        hasVoice: true,
      });
      // Remove the key's DC step in the measurement so only the bed remains.
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "aevalsrc='if(between(t,1,2),0.25,0)':d=4",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:duration=0.5",
          "-filter_complex",
          [...mix, "[mix]highpass=f=100[scoreOnly]"].join(";"),
          "-map",
          "[scoreOnly]",
          "-ac",
          "1",
          "-ar",
          "8000",
          "-f",
          "s16le",
          "score.pcm",
        ],
        { cwd, timeoutMs: 10000 },
      );
      const samples = await readFile(join(cwd, "score.pcm"));
      const peak = (seconds: number) => {
        let largest = 0;
        for (let i = seconds * 8000; i < (seconds + 0.25) * 8000; i++)
          largest = Math.max(largest, Math.abs(samples.readInt16LE(2 * i)));
        return largest;
      };
      expect(peak(0.5)).toBeGreaterThan(500);
      expect(peak(1.5)).toBeLessThan(peak(0.5) / 2);
      expect(peak(3)).toBeGreaterThan(peak(0.5) * 0.9);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15000,
);

it.runIf(process.env.FFMPEG_PATH).each([
  { size: "180x320", vertical: true },
  { size: "768x1344", vertical: true },
  { size: "832x1472", vertical: true },
  { size: "320x180", vertical: false },
])(
  "checks the source shape and reviews a $size 24 fps presenter on the original timeline",
  async ({ size, vertical }) => {
    const cwd = await mkdtemp(join(tmpdir(), "presenter-fallback-"));
    try {
      fonts.mockResolvedValue(process.env.VIDEO_REVIEW_FONTS ?? cwd);
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          `testsrc2=size=${size}:rate=24:duration=3`,
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=620:duration=3",
          "-c:v",
          "libx264",
          "clip.mp4",
        ],
        { cwd, timeoutMs: 10000 },
      );
      const reserve = vi.fn(async (_clip, judge) => judge());
      const clip = await readFile(join(cwd, "clip.mp4"));
      const review = () =>
        reviewPresenterFallback(
          clip,
          { durationSeconds: 3, words: [] },
          "Ready. Go!",
          reserve,
          true,
        );
      if (!vertical) {
        await expect(review()).rejects.toThrow("wrong aspect ratio");
        expect(reserve).not.toHaveBeenCalled();
        return;
      }
      judge.mockImplementationOnce(async ({ messages }) => {
        const { beats } = JSON.parse(messages[0].content[0].text);
        expect(beats[0].start).toBe(0);
        expect(beats[0].captions).toBe("provider");
        expect(beats.at(-1).end).toBe(3);
        expect(beats.at(-1).line).toContain("Go!");
        return {
          output: {
            frames: beats.flatMap((beat: { frames: string[] }) =>
              beat.frames.map((id) => ({ id, issue: "ok", reuse: 0 })),
            ),
          },
        };
      });
      await review();
      expect(reserve).toHaveBeenCalledOnce();
      expect(reserve.mock.calls[0]![0]).toBe(clip);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
  20000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "scrolls tall proof continuously across cuts within the phone-safe window",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "voiceover-proof-"));
    try {
      const raw = await sharp({
        create: {
          width: 800,
          height: 1200,
          channels: 3,
          background: "#0044ff",
        },
      })
        .composite([
          {
            input: {
              create: {
                width: 800,
                height: 600,
                channels: 3,
                background: "#ff2200",
              },
            },
            top: 0,
            left: 0,
          },
        ])
        .png()
        .toBuffer();
      const { bytes, viewport } = await fitVideoPicture(raw, "9:16", {
        opening: true,
      });
      const plan = planShortVideo(
        [
          { text: "From", start: 0, end: 1.5 },
          { text: "here.", start: 1.5, end: 3 },
          { text: "Next.", start: 3, end: 4 },
        ],
        4,
        { format: "voiceover", pictures: 2, page: false, endCard: false },
      )!;
      expect(plan.cuts[1]?.picture).toBe(0);
      await writeFile(join(cwd, "proof.jpg"), bytes);
      await writeFile(
        join(cwd, "titles.ass"),
        talkingVideoSubtitles(plan, "A better route"),
      );
      await runFfmpeg(
        talkingVideoEditArgs(plan, {
          pictures: ["proof.jpg", "proof.jpg"],
          viewports: [viewport, viewport],
          subtitles: "titles.ass",
          fontsDir: process.env.VIDEO_REVIEW_FONTS ?? ".",
          output: "proof.mp4",
        }),
        { cwd, timeoutMs: 15000 },
      );
      await runFfmpeg(
        [
          "-i",
          "proof.mp4",
          "-vf",
          "fps=4,scale=108:192,format=rgb24",
          "-an",
          "-f",
          "rawvideo",
          "samples.rgb",
        ],
        { cwd, timeoutMs: 10000 },
      );
      const frames = await readFile(join(cwd, "samples.rgb"));
      const red = (frame: number, x: number, y: number) =>
        frames[((frame * 192 + y) * 108 + x) * 3]!;
      expect(red(0, 51, 72)).toBeGreaterThan(200);
      expect(red(6, 51, 80)).toBeLessThan(80);
      expect(red(11, 51, 72)).toBeLessThan(80);
      for (let t = 0; t < 12; t++) {
        expect(red(t, 94, 55)).toBeLessThan(100);
        expect(red(t, 51, 132)).toBeLessThan(100);
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
  30000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "reviews both sides of a spoken number and redraws just its failed card without borrowing another shot",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "voiceover-smoke-"));
    const draw = vi.spyOn(voiceoverCards, "renderVoiceoverCards");
    try {
      fonts.mockResolvedValue(process.env.VIDEO_REVIEW_FONTS ?? dir);
      const words = readingTimings(
        "Seats sell out. Reserve 20 seats. Ask your guests.",
        5,
      );
      await runFfmpeg(
        ["-f", "lavfi", "-i", "sine=frequency=420:duration=5", "voice.mp3"],
        { cwd: dir, timeoutMs: 10_000 },
      );
      const beats = words
        .filter((w) => w.text.endsWith("."))
        .map((_, index) => ({
          title: ["Seats sell out.", "20", "Ask your guests."][index]!,
          kind: (["hook", "stat", "step"] as const)[index]!,
          source: 0,
          focus: 50,
          detail: index === 1 ? "seats" : "",
          kicker: "",
        }));
      draw.mockImplementation(async (cards) =>
        Promise.all(
          cards.map((card) =>
            sharp(
              Buffer.from(
                '<svg width="1080" height="1920"><rect width="1080" height="1920" fill="#142034"/><circle cx="540" cy="710" r="' +
                  (card.kind === "stat" ? 330 : 180) +
                  '" fill="#40a4d1"/></svg>',
              ),
            )
              .png()
              .toBuffer(),
          ),
        ),
      );
      const seen: string[][][] = [];
      judge.mockImplementation(async ({ messages }) => {
        const manifest = JSON.parse(messages[0].content[0].text);
        if (!seen.length) {
          const reveal = manifest.beats[1].cardText;
          expect(reveal[0]).toBe("seats");
          expect(reveal.at(-1)).toBe("20 / seats");
        }
        seen.push(
          manifest.beats.map((beat: { overlays: string[] }) => beat.overlays),
        );
        return {
          output: {
            frames: manifest.beats.flatMap((beat: { frames: string[] }) =>
              beat.frames.map((id) => ({
                id,
                issue: seen.length === 1 && id === "B2.1" ? "mismatch" : "ok",
                reuse: 1,
              })),
            ),
          },
        };
      });
      const edited = await editShortVideo({
        format: "voiceover",
        words,
        seconds: 5,
        hookLine: "A competing headline",
        pictures: [],
        voice: await readFile(join(dir, "voice.mp3")),
        storyboard: {
          brandName: "Box Office",
          colors: ["#009e95"],
          story: { beats, cta: "Save your seat" },
        },
      });
      expect(edited?.bytes.length).toBeGreaterThan(1000);
      expect(seen).toHaveLength(2);
      expect(seen[0]?.[0]).toEqual(["Seats sell out."]);
      expect(seen[0]?.[1]).toEqual(["seats", "20 / seats"]);
      expect(seen[1]?.[1]).toEqual(["Reserve 20 seats."]);
      expect(seen[1]?.[2]).toEqual(seen[0]?.[2]);
      expect(
        draw.mock.calls.map(([cards]) => cards.map((c) => c.kind)),
      ).toEqual([["hook", "stat", "stat", "step", "end"], ["point"]]);
    } finally {
      draw.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  },
  90_000,
);
