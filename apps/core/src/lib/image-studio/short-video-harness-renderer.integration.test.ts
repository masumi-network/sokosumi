import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { runFfmpeg } from "@/lib/ffmpeg";
import { renderShortVideoBeats } from "./short-video-harness-renderer";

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
