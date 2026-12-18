import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { runFfmpeg } from "@/lib/ffmpeg";
import { withBrowser } from "@/lib/site-capture";
import {
  LAUNCH_HEIGHT,
  LAUNCH_WIDTH,
  type LaunchScene,
  launchPartsNeeded,
  launchSceneProblems,
} from "./launch-film";
import {
  assembleLaunchFilm,
  launchPreviewSheet,
  renderLaunchPart,
} from "./launch-film-render";

const fonts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ffmpeg", async (original) => ({
  ...(await original<typeof import("@/lib/ffmpeg")>()),
  captionFontsDir: fonts,
}));

async function frameAt(mp4: Uint8Array, seconds: number): Promise<Buffer> {
  const cwd = await mkdtemp(join(tmpdir(), "launch-frame-"));
  try {
    await writeFile(join(cwd, "film.mp4"), mp4);
    await runFfmpeg(
      ["-ss", String(seconds), "-i", "film.mp4", "-frames:v", "1", "frame.png"],
      { cwd, timeoutMs: 20_000 },
    );
    return await sharp(join(cwd, "frame.png")).raw().toBuffer();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** The mean of one colour channel over a region of a raw RGB frame. */
function mean(
  raw: Buffer,
  channel: number,
  region: { left: number; top: number; size: number },
): number {
  let sum = 0;
  for (let y = region.top; y < region.top + region.size; y += 1)
    for (let x = region.left; x < region.left + region.size; x += 1)
      sum += raw[(y * LAUNCH_WIDTH + x) * 3 + channel]!;
  return sum / region.size ** 2;
}

it.runIf(process.env.FFMPEG_PATH && process.env.CHROMIUM_EXECUTABLE_PATH)(
  "renders a three-scene launch film with real Chrome and ffmpeg, offline",
  { timeout: 180_000 },
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "launch-it-"));
    let remoteHits = 0;
    const remote = createServer((_, response) => {
      remoteHits += 1;
      response.end("x");
    });
    await new Promise<void>((resolve) => remote.listen(0, resolve));
    const port = (remote.address() as AddressInfo).port;
    try {
      await copyFile(
        "assets/fonts/Inter-Bold.ttf",
        join(cwd, "Montserrat-Black.ttf"),
      );
      fonts.mockResolvedValue(cwd);
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "color=c=blue:size=640x360:duration=5:rate=24",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:duration=2",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=190:duration=2",
          "-map",
          "0:v",
          "-c:v",
          "libx264",
          "take.mp4",
          "-map",
          "1:a",
          "voice.mp3",
          "-map",
          "2:a",
          "music.wav",
        ],
        { cwd, timeoutMs: 20_000 },
      );
      const logo = await sharp({
        create: { width: 200, height: 200, channels: 4, background: "#00ff00" },
      })
        .png()
        .toBuffer();
      const scenes: LaunchScene[] = [
        {
          id: "slide",
          kind: "html",
          durationSec: 1,
          // A CSS animation moves a white box left to right over the second;
          // a remote image and a fetch must both be refused.
          html: `<style>body{background:#000}@keyframes go{from{left:0}to{left:1720px}}#box{position:absolute;top:440px;width:200px;height:200px;background:#fff;animation:go 1s linear both}</style><div id="box"></div><img src="http://127.0.0.1:${port}/pixel.png"><script>fetch("http://127.0.0.1:${port}/beacon").catch(() => {})</script>`,
        },
        {
          id: "shot",
          kind: "footage",
          durationSec: 1,
          take: "hero",
          takeStartSec: 1,
          // A red block drawn by __seek over the blue shot.
          html: `<canvas id="c" width="1920" height="1080"></canvas><script>window.__seek = (seconds) => { const c = document.getElementById("c").getContext("2d"); c.clearRect(0, 0, 1920, 1080); c.fillStyle = "#ff0000"; c.fillRect(0, 0, 400, 400); };</script>`,
        },
        {
          id: "card",
          kind: "html",
          durationSec: 1,
          html: `<style>body{background:#000}</style><img src="./logo.png" style="position:absolute;left:860px;top:440px">`,
        },
      ];
      expect(launchSceneProblems(scenes, 3)).toEqual([]);
      const assets = { "logo.png": logo };
      const takes = { hero: await readFile(join(cwd, "take.mp4")) };
      const parts = new Map<string, Uint8Array>();
      const sheet = await withBrowser(async (browser) => {
        for (const part of launchPartsNeeded(scenes))
          parts.set(
            part.name,
            await renderLaunchPart(browser, part.scene, part.frames, assets),
          );
        return await launchPreviewSheet(browser, scenes, assets, takes);
      });
      expect(parts.size).toBe(3);
      expect((await sharp(sheet).metadata()).width).toBe(1920);
      expect(remoteHits).toBe(0);

      const film = await assembleLaunchFilm({
        scenes,
        seconds: 3,
        parts,
        takes,
        voice: await readFile(join(cwd, "voice.mp3")),
        music: await readFile(join(cwd, "music.wav")),
      });
      const meta = await sharp(await frameAt(film, 0.1), {
        raw: { width: LAUNCH_WIDTH, height: LAUNCH_HEIGHT, channels: 3 },
      }).metadata();
      expect([meta.width, meta.height]).toEqual([LAUNCH_WIDTH, LAUNCH_HEIGHT]);

      const left = { left: 60, top: 500, size: 60 };
      const right = { left: 1790, top: 500, size: 60 };
      // The animation was seeked frame by frame: the box starts left and ends right.
      const early = await frameAt(film, 0);
      const late = await frameAt(film, 0.95);
      expect(mean(early, 0, left)).toBeGreaterThan(200);
      expect(mean(early, 0, right)).toBeLessThan(40);
      expect(mean(late, 0, right)).toBeGreaterThan(200);
      // The overlay sits on the shot: red block top left, the blue shot elsewhere.
      const shot = await frameAt(film, 1.5);
      expect(mean(shot, 0, { left: 100, top: 100, size: 60 })).toBeGreaterThan(
        180,
      );
      expect(mean(shot, 2, right)).toBeGreaterThan(150);
      expect(mean(shot, 0, right)).toBeLessThan(60);
      // The closing card loaded the film's own asset.
      const card = await frameAt(film, 2.5);
      expect(mean(card, 1, { left: 930, top: 510, size: 60 })).toBeGreaterThan(
        180,
      );

      // The designed sound cuts a film of the same length, and a sound that
      // cannot be mixed leaves the plain mix instead of failing the film.
      const spans = {
        hook: { start: 0, end: 0.3 },
        buildUp: { start: 0.3, end: 0.6 },
        pivot: { start: 1, end: 1.2 },
        problem: { start: 1.3, end: 1.6 },
        convergence: { start: 2, end: 2.2 },
        reveal: { start: 2.3, end: 2.6 },
      };
      const cut = async (sound: typeof spans) => {
        const onPlan = vi.fn();
        const onFallback = vi.fn();
        const bytes = await assembleLaunchFilm({
          scenes,
          seconds: 3,
          parts,
          takes,
          voice: await readFile(join(cwd, "voice.mp3")),
          music: await readFile(join(cwd, "music.wav")),
          sound: { spans: sound, onPlan, onFallback },
        });
        return { bytes, onPlan, onFallback };
      };
      const designed = await cut(spans);
      expect(designed.onFallback).not.toHaveBeenCalled();
      expect(designed.onPlan.mock.calls[0]?.[0].sounds).toContainEqual({
        kind: "impact",
        at: 2,
      });
      expect(designed.bytes.byteLength).toBeGreaterThan(10_000);
      const broken = await cut({
        ...spans,
        pivot: { start: Number.NaN, end: Number.NaN },
      });
      expect(broken.onPlan).not.toHaveBeenCalled();
      expect(broken.onFallback).toHaveBeenCalledOnce();
      expect(broken.bytes.byteLength).toBeGreaterThan(10_000);
    } finally {
      remote.close();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
