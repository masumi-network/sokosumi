import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { runFfmpeg } from "@/lib/ffmpeg";
import { briefSchema, type Story } from "./commercial-board";
import { renderCommercial } from "./commercial-edit";
import { inspectTake, verifyVideoMaster } from "./video-review";

const fonts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ffmpeg", async (original) => ({
  ...(await original<typeof import("@/lib/ffmpeg")>()),
  captionFontsDir: fonts,
}));

it.runIf(process.env.FFMPEG_PATH).each(["9:16", "16:9"] as const)(
  "renders a private timing cut and a checked %s commercial using synthetic media",
  async (aspectRatio) => {
    const cwd = await mkdtemp(join(tmpdir(), "ad-dry-run-"));
    try {
      await mkdir(join(cwd, "fonts"));
      fonts.mockResolvedValue(
        process.env.VIDEO_REVIEW_FONTS ?? join(cwd, "fonts"),
      );
      const vertical = aspectRatio === "9:16";
      const size = vertical ? "360x640" : "640x360";
      const seconds = vertical ? 15 : 30;
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=" + size + ":duration=5:rate=24",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=640:duration=4",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=190:duration=2",
          "-map",
          "0:v",
          "-c:v",
          "libx264",
          "clip.mp4",
          "-map",
          "1:a",
          "voice.mp3",
          "-map",
          "2:a",
          "score.wav",
        ],
        { cwd, timeoutMs: 10000 },
      );
      const file = (name: string) => readFile(join(cwd, name));
      const clip = await file("clip.mp4");
      const result = await inspectTake(clip, aspectRatio);
      expect(result).toHaveProperty("reference");
      expect(result.moving).toBeGreaterThan(60);
      const brief = briefSchema.parse({
        prompt: "Restore family recordings",
        aspectRatio,
        durationSeconds: seconds,
      });
      const story: Story = {
        person: "a mother",
        unfinishedJob: "an old recording",
        obstacle: "hiss",
        result: "a laugh",
        motif: "tape",
        proof: "Restore family recordings",
        continuity: "warm studio",
        hook: "Can you hear her?",
        narration: "Hear her laugh again.",
        languageCode: "en",
        cta: "Restore your tape",
        music: "piano",
        actions: {
          hero: "She listens",
          obstacle: "Tape turns",
          detail: "The reel sticks",
          payoff: "She laughs back",
        },
      };
      const logo = await sharp({
        create: { width: 220, height: 120, channels: 3, background: "#ffab11" },
      })
        .png()
        .toBuffer();
      const page = await sharp({
        create: {
          width: 1920,
          height: 2160,
          channels: 3,
          background: "#2d3045",
        },
      })
        .composite([
          { input: logo, top: 88, left: 150 },
          {
            input:
              Buffer.from(`<svg width="1600" height="900" xmlns="http://www.w3.org/2000/svg">
            <g font-family="sans-serif" font-size="84" fill="white">
              <text x="10" y="270">Hear the original recording</text>
              <text x="10" y="660">Reduce tape hiss</text>
            </g>
            <rect x="10" y="752" width="1540" height="14" rx="7" fill="white"/>
            <circle cx="1060" cy="759" r="40" fill="#ffab11"/>
          </svg>`),
            top: 96,
            left: 140,
          },
        ])
        .jpeg()
        .toBuffer();
      const sources = {
        brief,
        story,
        brand: "Reel",
        colors: ["#242230"],
        pictures: vertical ? [logo] : [],
        page: vertical ? null : page,
        card: { text: "reel.example", logo, dark: true },
      };
      const preview = await renderCommercial(sources);
      expect(preview.byteLength).toBeGreaterThan(1000);
      const finished = await renderCommercial(sources, {
        music: await file("score.wav"),
        voice: await file("voice.mp3"),
        footage: { hero: clip, obstacle: clip, detail: clip, payoff: clip },
        words: [
          { text: "Hear", start: 0.1, end: 0.7 },
          { text: "her", start: 0.7, end: 1.2 },
          { text: "laugh", start: 1.2, end: 1.8 },
          { text: "again.", start: 1.8, end: 2.6 },
        ],
      });
      await writeFile(join(cwd, "test.mp4"), finished);
      if (!vertical) {
        await runFfmpeg(
          ["-ss", "13", "-i", "test.mp4", "-frames:v", "1", "demo.png"],
          { cwd, timeoutMs: 10000 },
        );
        const pixel = await sharp(await file("demo.png"))
          .extract({ left: 300, top: 540, width: 1, height: 1 })
          .raw()
          .toBuffer();
        expect(pixel[2]).toBeGreaterThan(55);
      }
      await expect(
        verifyVideoMaster(join(cwd, "test.mp4"), seconds + 1, 24),
      ).rejects.toThrow("out of sync");
      if (process.env.VIDEO_REVIEW_DIR) {
        await writeFile(
          join(process.env.VIDEO_REVIEW_DIR, seconds + "-preview.mp4"),
          preview,
        );
        await writeFile(
          join(process.env.VIDEO_REVIEW_DIR, seconds + "-master.mp4"),
          finished,
        );
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
  90000,
);

it.runIf(process.env.FFMPEG_PATH)(
  "rejects frozen and short takes",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "ad-reject-"));
    try {
      for (const [source, defect] of [
        ["color=c=gray:size=320x180:rate=24:d=2", "short take"],
        ["color=c=gray:size=320x180:rate=24:d=5", "frozen action"],
        ["color=c=black:size=320x180:rate=24:d=5", "blank frames"],
        [
          "testsrc2=size=320x180:rate=24:duration=2,tpad=stop_mode=clone:stop_duration=3",
          "frozen action",
        ],
        ["testsrc2=size=180x320:rate=24:duration=5", "wrong aspect ratio"],
      ] as const) {
        await runFfmpeg(["-f", "lavfi", "-i", source, "static.mp4"], {
          cwd,
          timeoutMs: 10000,
        });
        expect(
          await inspectTake(await readFile(join(cwd, "static.mp4")), "16:9"),
        ).toEqual({ defect });
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
