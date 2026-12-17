import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { runFfmpeg } from "@/lib/ffmpeg";
import {
  inspectTake,
  inspectVideoMaster,
  MAX_REVIEW_SAMPLES,
} from "./video-review";

vi.mock("@/lib/ffmpeg", async (original) => ({
  ...(await original<typeof import("@/lib/ffmpeg")>()),
  captionFontsDir: async () => process.env.VIDEO_REVIEW_FONTS ?? tmpdir(),
}));

it("refuses missing beats, gaps and over-budget sampling before decoding", async () => {
  const beat = { start: 0, end: 1, motion: true, samples: [0.5] };
  for (const beats of [
    [],
    [{ ...beat, samples: [] }],
    [{ ...beat, start: 0.1 }],
    [{ ...beat, samples: [1.2] }],
    [{ ...beat, samples: Array(MAX_REVIEW_SAMPLES + 1).fill(0.5) }],
  ]) {
    await expect(
      inspectVideoMaster("unused", 1, 30, "9:16", beats),
    ).rejects.toThrow("review samples");
  }
});

describe.runIf(process.env.FFMPEG_PATH)("rendered master review", () => {
  async function render(
    source: string,
    seconds: number,
    check: (file: string) => Promise<void>,
  ): Promise<void> {
    const cwd = await mkdtemp(join(tmpdir(), "master-review-"));
    try {
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          source,
          "-f",
          "lavfi",
          "-i",
          `sine=frequency=800:duration=${seconds}`,
          "-c:v",
          "libx264",
          "test.mp4",
        ],
        { cwd, timeoutMs: 10000 },
      );
      await check(join(cwd, "test.mp4"));
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  it("samples uneven cuts from the finished pixels including their overlays and labels", async () => {
    await render(
      "color=red:s=180x320:r=30:d=2,drawbox=color=blue:t=fill:enable='gte(n,12)',drawbox=x=30:y=160:w=120:h=60:color=white:t=fill:enable='gte(n,40)'",
      2,
      async (file) => {
        const beats = [
          { start: 0, end: 0.4, motion: false, samples: [0.39] },
          { start: 0.4, end: 2, motion: false, samples: [0.4, 1.8] },
        ];
        const result = await inspectVideoMaster(file, 2, 30, "9:16", beats);
        expect(result.defects).toEqual([]);
        expect(result.sheets).toHaveLength(1);
        const sheet = sharp(result.sheets[0]);
        const { width, height, format } = await sheet.metadata();
        expect(format).toBe("jpeg");
        const pixel = async (tile: number, y: number) => [
          ...(await sheet
            .clone()
            .extract({
              left: Math.floor(((tile + 0.5) * width) / 3),
              top: Math.floor(y * height),
              width: 1,
              height: 1,
            })
            .raw()
            .toBuffer()),
        ];
        const red = await pixel(0, 0.6);
        expect(red[0]).toBeGreaterThan(220);
        expect(red[2]).toBeLessThan(40);
        const blue = await pixel(1, 0.6);
        expect(blue[0]).toBeLessThan(40);
        expect(blue[2]).toBeGreaterThan(220);
        expect(Math.min(...(await pixel(2, 0.6)))).toBeGreaterThan(220);
        for (let tile = 0; tile < 3; tile++) {
          const label = await sheet
            .clone()
            .extract({
              left: (tile * width) / 3,
              top: 0,
              width: width / 3,
              height: 24,
            })
            .greyscale()
            .raw()
            .toBuffer();
          expect(Math.min(...label)).toBeLessThan(50);
          expect(Math.max(...label)).toBeGreaterThan(200);
        }
        await expect(
          inspectVideoMaster(file, 2, 30, "16:9", beats),
        ).rejects.toThrow("aspect");
      },
    );
  });

  it("checks unsampled frames, flags frozen footage behind changing captions and permits a held card", async () => {
    await render(
      "testsrc2=s=180x320:r=30:d=1,tpad=stop_mode=clone:stop_duration=3,drawbox=color=black:t=fill:enable='eq(n,7)',drawbox=x=30:y=170:w=120:h=32:color=white:t=fill:enable='lt(mod(n,10),5)'",
      4,
      async (file) => {
        const result = await inspectVideoMaster(file, 4, 30, "9:16", [
          { start: 0, end: 1, motion: true, samples: [0.5] },
          { start: 1, end: 2.5, motion: true, samples: [1.5] },
          { start: 2.5, end: 4, motion: false, samples: [3] },
        ]);
        expect(result.defects).toEqual([
          { beat: 1, reason: "blank frames" },
          { beat: 2, reason: "frozen action" },
        ]);
      },
    );
  });

  it("flags a solid-colour crop underneath changing captions but allows a held graphic", async () => {
    await render(
      "color=green:s=180x320:r=30:d=2,drawbox=x=20:y=181:w=110:h=22:color=white:t=fill:enable='lt(mod(n,10),5)'",
      2,
      async (file) => {
        const result = await inspectVideoMaster(file, 2, 30, "9:16", [
          {
            start: 0,
            end: 1,
            motion: false,
            checkPicture: true,
            samples: [0.5],
          },
          { start: 1, end: 2, motion: false, samples: [1.5] },
        ]);
        expect(result.defects).toEqual([
          { beat: 1, reason: "empty picture behind text" },
        ]);
      },
    );
  });

  it("rejects an empty inset with a contrasting margin and accepts visible subject detail", async () => {
    await render(
      "color=blue:s=180x320:r=30:d=2,drawbox=x=0:y=0:w=60:h=320:color=white:t=fill,drawbox=x=80:y=100:w=44:h=40:color=white:t=fill:enable='gte(n,30)'",
      2,
      async (file) => {
        const result = await inspectVideoMaster(file, 2, 30, "9:16", [
          {
            start: 0,
            end: 1,
            motion: false,
            checkPicture: true,
            samples: [0.5],
          },
          {
            start: 1,
            end: 2,
            motion: false,
            checkPicture: true,
            samples: [1.5],
          },
        ]);
        expect(result.defects).toEqual([
          { beat: 1, reason: "empty picture behind text" },
        ]);
      },
    );
  });

  it("paginates long edits without dropping the last frame or rejecting moving shots", async () => {
    await render("testsrc2=s=320x180:r=30:d=2", 2, async (file) => {
      const result = await inspectVideoMaster(file, 2, 30, "16:9", [
        {
          start: 0,
          end: 2,
          motion: true,
          samples: Array.from({ length: 13 }, (_, i) => i * 0.16),
        },
      ]);
      expect(result.sheets).toHaveLength(2);
      expect(result.defects).toEqual([]);
    });
  });

  it("accepts 4.75s moving takes (114+ frames) and still rejects 4.70s takes as short", async () => {
    await render("testsrc2=s=180x320:r=24:d=4.75", 4.75, async (file) => {
      const result = await inspectTake(await readFile(file), "9:16");
      expect("defect" in result).toBe(false);
    });
    await render("testsrc2=s=180x320:r=24:d=4.70", 4.7, async (file) => {
      const result = await inspectTake(await readFile(file), "9:16");
      expect(result).toEqual({ defect: "short take" });
    });
  });

  it("accepts subtle smooth live-action drift while still rejecting frozen takes", async () => {
    // Slow vertical pan of a subject bar (scroll=v=0.06 = ~0.09px/frame at 64x36):
    // sub-threshold frame-to-frame delta, clear cumulative movement over 0.5-1s.
    await render(
      "color=gray:s=180x320:r=24:d=5,drawbox=x=20:y=60:w=140:h=70:color=white:t=fill,scroll=v=0.06",
      5,
      async (file) => {
        const result = await inspectTake(await readFile(file), "9:16");
        expect("defect" in result).toBe(false);
      },
    );
    await render(
      "color=gray:s=180x320:r=24:d=5,drawbox=x=20:y=100:w=140:h=70:color=white:t=fill",
      5,
      async (file) => {
        const result = await inspectTake(await readFile(file), "9:16");
        expect(result).toEqual({ defect: "frozen action" });
      },
    );
  });
});
