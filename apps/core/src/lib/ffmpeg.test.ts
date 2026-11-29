import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CAN_RUN_FFMPEG, HAS_FFPROBE, probeVideo } from "@/test/ffprobe";
import { encodeFrames } from "./ffmpeg";

async function* solidFrames(count: number): AsyncGenerator<Uint8Array> {
  for (let index = 0; index < count; index++)
    yield await sharp({
      create: {
        width: 64,
        height: 48,
        channels: 3,
        background: { r: index * 20, g: 80, b: 160 },
      },
    })
      .png()
      .toBuffer();
}

describe.runIf(CAN_RUN_FFMPEG)("encoding PNG frames to an mp4", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "encode-frames-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("makes an H.264 yuv420p mp4 with every frame", async () => {
    const out = path.join(dir, "out.mp4");
    await encodeFrames(solidFrames(12), { fps: 30, out, timeoutMs: 30_000 });
    const bytes = await readFile(out);
    expect(bytes.subarray(4, 8).toString("ascii")).toBe("ftyp");
    if (HAS_FFPROBE)
      expect(await probeVideo(out)).toEqual({
        codec_name: "h264",
        width: 64,
        height: 48,
        pix_fmt: "yuv420p",
        nb_read_frames: "12",
      });
  }, 30_000);

  it("stops ffmpeg and rejects with the frame source's error", async () => {
    async function* failing(): AsyncGenerator<Uint8Array> {
      yield* solidFrames(2);
      throw new Error("frame source broke");
    }
    await expect(
      encodeFrames(failing(), {
        fps: 30,
        out: path.join(dir, "out.mp4"),
        timeoutMs: 30_000,
      }),
    ).rejects.toThrow("frame source broke");
  }, 30_000);
});
