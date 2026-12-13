import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runFfmpeg } from "@/lib/ffmpeg";
import { planShortVideo, talkingVideoSubtitles } from "./talking-video-edit";

it.runIf(process.env.FFMPEG_PATH)(
  "wraps an unbroken caption at a readable size and keeps the rendered boxes off the rail and controls",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "video-layout-"));
    try {
      const plan = planShortVideo(
        [{ text: "W".repeat(36), start: 0, end: 1 }],
        1,
        { format: "voiceover", pictures: 1, page: false, endCard: false },
      )!;
      await writeFile(
        join(cwd, "titles.ass"),
        talkingVideoSubtitles(plan, "WHERE WOULD YOU MOVE TOMORROW?"),
      );
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "color=gray:s=1080x1920",
          "-vf",
          `ass=titles.ass:fontsdir=${process.env.VIDEO_REVIEW_FONTS ?? "."},format=gray`,
          "-frames:v",
          "1",
          "-f",
          "rawvideo",
          "frame.gray",
        ],
        { cwd, timeoutMs: 10_000 },
      );
      const frame = await readFile(join(cwd, "frame.gray"));
      let outside = 0;
      let hookRows = 0;
      let captionRows = 0;
      for (let y = 0; y < 1920; y++) {
        let painted = false;
        for (let x = 0; x < 1080; x++) {
          if (Math.abs(frame[y * 1080 + x]! - frame[0]!) < 16) continue;
          painted = true;
          if (x < 120 || x >= 900 || y < 240 || y >= 1260) outside++;
        }
        if (painted && y < 750) hookRows++;
        if (painted && y >= 750) captionRows++;
      }
      expect(outside).toBe(0);
      expect(hookRows).toBeGreaterThan(60);
      expect(captionRows).toBeGreaterThan(80);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);
