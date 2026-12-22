import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { probeVideo } from "@/lib/cmo-video-format/probe";
import { readFfmpegLog, runFfmpeg } from "@/lib/ffmpeg";
import { withJobTempDir } from "@/lib/temp-space";
import {
  type RenderShortVideoBeatsInput,
  renderShortVideoBeats,
} from "./short-video-harness-renderer";

async function solidClip(dir: string, color: string, seconds: number) {
  const file = join(dir, `${color}.mp4`);
  await runFfmpeg(
    [
      "-f",
      "lavfi",
      "-i",
      `color=${color}:size=108x192:rate=25:duration=${seconds}`,
      "-pix_fmt",
      "yuv420p",
      file,
    ],
    { cwd: dir, timeoutMs: 30_000 },
  );
  return readFile(file);
}

it.runIf(process.env.FFMPEG_PATH)(
  "keeps later beats on time when a lip-sync clip is shorter than its beat, and shows a clip ordered again",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "short-video-"));
    try {
      const [red, green, blue] = await Promise.all([
        solidClip(dir, "red", 1),
        solidClip(dir, "green", 4),
        solidClip(dir, "blue", 4),
      ]);
      const previousBeats = new Map();
      const film = async (clip: Buffer) => {
        const { mp4 } = await renderShortVideoBeats({
          beats: [
            { kind: "talking_character_clip", durationSec: 2.5 },
            {
              kind: "website_video_clip",
              durationSec: 2,
              videoAsset: "video-1.mp4",
            },
          ],
          renderer: {
            backend: "sandbox",
            render: vi.fn(),
            renderBatch: vi.fn(),
          },
          assets: {},
          videoAssets: { "video-1.mp4": blue! },
          talkingCharacterClips: new Map([[0, clip]]),
          subtitles: false,
          previousBeats,
          onBeatRendered: (beat) => previousBeats.set(beat.hash, beat),
        });
        await writeFile(join(dir, "film.mp4"), mp4);
        return async (second: number) => {
          await runFfmpeg(
            [
              "-ss",
              String(second),
              "-i",
              "film.mp4",
              "-frames:v",
              "1",
              "frame.png",
            ],
            { cwd: dir, timeoutMs: 30_000 },
          );
          // As bytes: sharp caches a path it has read before.
          const frame = await readFile(join(dir, "frame.png"));
          const { dominant } = await sharp(frame).stats();
          const { r, g, b } = dominant;
          return r > g && r > b ? "red" : g > b ? "green" : "blue";
        };
      };

      const short = await film(red!);
      expect(await short(0.5)).toBe("red");
      expect(await short(2.3)).toBe("red");
      expect(await short(2.7)).toBe("blue");

      const again = await film(green!);
      expect(await again(0.5)).toBe("green");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  120_000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "refuses a brand excerpt that would loop inside a reference shot",
  async () => {
    await withJobTempDir("short-excerpt", async (cwd) => {
      const clip = await solidClip(cwd, "red", 3);
      await expect(
        renderShortVideoBeats({
          beats: [
            {
              kind: "website_video_clip",
              videoAsset: "video-1.mp4",
              clipStartSec: 2,
              durationSec: 2,
            },
          ],
          videoAssets: { "video-1.mp4": clip },
          referenceShots: [{ frames: [], direction: "pan" }],
          renderer: {
            backend: "sandbox",
            render: vi.fn(),
            renderBatch: vi.fn(),
          },
          assets: {},
          subtitles: false,
        }),
      ).rejects.toThrow("too short");
    });
  },
  30000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "cuts only the new artwork and generated footage at the reference time",
  async () => {
    await withJobTempDir("reference-edit", async (cwd) => {
      const options = { cwd, timeoutMs: 10_000 };
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "color=white:s=180x320:r=24:d=3",
          "-c:v",
          "libx264",
          "new.mp4",
        ],
        options,
      );
      const mp4 = await readFile(join(cwd, "new.mp4"));
      const png = await sharp({
        create: { width: 180, height: 320, channels: 3, background: "black" },
      })
        .png()
        .toBuffer();
      const frame = Buffer.from("style only");
      const clip = Buffer.from("motion only");
      const generateStudioScene = vi
        .fn()
        .mockResolvedValue({ png, costUsd: 0.08, model: "nano-banana-2-1" });
      const generateAiVideoClip = vi
        .fn()
        .mockResolvedValue({ mp4, costUsd: 0.7, modelId: "guided" });
      const input: RenderShortVideoBeatsInput = {
        beats: [
          { kind: "studio_scene", durationSec: 2.5, scenePrompt: "Cup" },
          { kind: "ai_video_clip", durationSec: 3, videoPrompt: "Pouring" },
        ],
        referenceShots: [
          { frames: [frame], direction: "Overhead" },
          { frames: [], clip, direction: "Slow push" },
        ],
        renderer: { backend: "sandbox", render: vi.fn(), renderBatch: vi.fn() },
        assets: {},
        studioModels: ["nano-banana-2-1"],
        voiceoverDurationSec: 5.4,
        generateStudioScene,
        generateAiVideoClip,
      };
      const cut = await renderShortVideoBeats(input);
      expect(
        generateStudioScene.mock.calls[0]![0].referenceImages[0].bytes,
      ).toBe(frame);
      expect(generateAiVideoClip.mock.calls[0]![0].reference.data).toBe(clip);
      expect(input.renderer.render).not.toHaveBeenCalled();
      await writeFile(join(cwd, "cut.mp4"), cut.mp4);
      expect(await probeVideo("cut.mp4", cwd)).toEqual({
        width: 1080,
        height: 1920,
        durationSec: 5.5,
        cutTimes: [2.5],
      });
    });
  },
  30_000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "takes the selected part of a product video even with a title overlay",
  async () => {
    await withJobTempDir("brand-offset", async (cwd) => {
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "color=black:s=180x320:r=24:d=2",
          "-f",
          "lavfi",
          "-i",
          "color=white:s=180x320:r=24:d=3",
          "-filter_complex",
          "[0:v][1:v]concat=n=2:v=1:a=0",
          "-c:v",
          "libx264",
          "brand.mp4",
        ],
        { cwd, timeoutMs: 20000 },
      );
      const overlay = await sharp({
        create: {
          width: 180,
          height: 320,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .png()
        .toBuffer();
      const cut = await renderShortVideoBeats({
        beats: [
          {
            kind: "website_video_clip",
            videoAsset: "brand.mp4",
            durationSec: 2,
            clipStartSec: 2,
            onScreenText: "Product",
          },
        ],
        videoAssets: { "brand.mp4": await readFile(join(cwd, "brand.mp4")) },
        assets: {},
        subtitles: false,
        renderer: {
          backend: "sandbox",
          render: vi.fn().mockResolvedValue({ png: overlay }),
          renderBatch: vi.fn(),
        },
      });
      const image = await sharp(cut.posterPng).stats();
      expect(image.channels[0]!.mean).toBeGreaterThan(240);
    });
  },
  60000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "places adapted cuts on the closest frames and keeps all 360 frames in a silent 15s edit",
  async () => {
    await withJobTempDir("flexible-cuts", async (cwd) => {
      const options = { cwd, timeoutMs: 30000 };
      const videoAssets: Record<string, Buffer> = {};
      for (const color of ["black", "white"]) {
        await runFfmpeg(
          [
            "-f",
            "lavfi",
            "-i",
            "color=" + color + ":s=180x320:r=24:d=8",
            "-c:v",
            "libx264",
            color + ".mp4",
          ],
          options,
        );
        videoAssets[color + ".mp4"] = await readFile(join(cwd, color + ".mp4"));
      }
      const durations = [4.36, 3.78, 3.42, 3.44];
      const cut = await renderShortVideoBeats({
        beats: durations.map((durationSec, i) => ({
          kind: "website_video_clip",
          videoAsset: i % 2 ? "white.mp4" : "black.mp4",
          durationSec,
          clipStartSec: [0, 0, 4.36, 4.4][i],
        })),
        referenceShots: durations.map(() => ({ frames: [], direction: "cut" })),
        assets: {},
        videoAssets,
        subtitles: false,
        renderer: { backend: "sandbox", render: vi.fn(), renderBatch: vi.fn() },
      });
      await writeFile(join(cwd, "edit.mp4"), cut.mp4);
      const log = await readFfmpegLog(
        ["-i", "edit.mp4", "-map", "0:v:0", "-c", "copy", "-f", "null", "-"],
        options,
      );
      expect(log).toMatch(/frame=\s*360\s/);
      expect((await probeVideo("edit.mp4", cwd)).cutTimes).toEqual([
        4.38, 8.13, 11.54,
      ]);
    });
  },
  90000,
);
