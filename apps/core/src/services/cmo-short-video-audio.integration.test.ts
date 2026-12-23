import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runFfmpeg } from "@/lib/ffmpeg";
import { pictureSeconds, stillSeconds } from "./cmo-short-video-audio.service";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@/lib/evlog", () => ({ emitCoreWarning: warn }));

it.runIf(process.env.FFMPEG_PATH)(
  "measures a clip's picture, not its longer sound, and reports a clip it cannot read",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "clip-seconds-"));
    try {
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "color=red:size=108x192:rate=25:duration=2",
          "-f",
          "lavfi",
          "-i",
          "sine=duration=3.5",
          "-pix_fmt",
          "yuv420p",
          "clip.mp4",
        ],
        { cwd: dir, timeoutMs: 30_000 },
      );
      expect(await pictureSeconds(await readFile(join(dir, "clip.mp4")))).toBe(
        2,
      );
      expect(warn).not.toHaveBeenCalled();
      expect(await pictureSeconds(Buffer.from("not a video"))).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        { operation: "cmo_short_video_audio.heygen_clip_unmeasured" },
        expect.anything(),
        expect.anything(),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "measures how long a clip's picture stands still",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "clip-still-"));
    const clip = async (source: string, name: string) => {
      await runFfmpeg(
        ["-f", "lavfi", "-i", source, "-pix_fmt", "yuv420p", name],
        { cwd: dir, timeoutMs: 30_000 },
      );
      return readFile(join(dir, name));
    };
    try {
      const still = await clip(
        "color=red:size=108x192:rate=25:duration=3",
        "still.mp4",
      );
      const moving = await clip(
        "testsrc2=size=108x192:rate=25:duration=3",
        "moving.mp4",
      );
      expect(await stillSeconds(still, 3)).toBeGreaterThanOrEqual(2.9);
      expect(await stillSeconds(moving, 3)).toBe(0);
      expect(await stillSeconds(Buffer.from("not a video"), null)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  60_000,
);
