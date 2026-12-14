import { writeFile } from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { probeSiteVideo, sniffSiteVideoType } from "./site-video";

const ffmpeg = vi.hoisted(() => ({
  run: vi.fn<(args: string[], options: { cwd: string }) => Promise<void>>(),
}));
vi.mock("@/lib/ffmpeg", () => ({ runFfmpeg: ffmpeg.run }));

const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat(
    parts.map((part) =>
      typeof part === "string"
        ? Buffer.from(part, "latin1")
        : Buffer.from(part),
    ),
  );

describe("sniffSiteVideoType", () => {
  it("names an ISO media file by its brand and a WebM by its EBML header", () => {
    expect(sniffSiteVideoType(bytes([0, 0, 0, 32], "ftypisom", "rest"))).toBe(
      "video/mp4",
    );
    expect(sniffSiteVideoType(bytes([0, 0, 0, 20], "ftypqt  ", "rest"))).toBe(
      "video/quicktime",
    );
    expect(
      sniffSiteVideoType(bytes([0x1a, 0x45, 0xdf, 0xa3], "webm-body")),
    ).toBe("video/webm");
  });

  it("knows nothing else as a video, whatever it is called", () => {
    expect(sniffSiteVideoType(bytes("<!doctype html><html>"))).toBeNull();
    expect(
      sniffSiteVideoType(bytes([0xff, 0xd8, 0xff, 0xe0], "JFIF")),
    ).toBeNull();
    expect(sniffSiteVideoType(bytes("ftyp"))).toBeNull();
    expect(sniffSiteVideoType(new Uint8Array())).toBeNull();
  });
});

describe("probeSiteVideo", () => {
  beforeEach(async () => {
    const still = await sharp({
      create: { width: 640, height: 360, channels: 3, background: "#036" },
    })
      .jpeg()
      .toBuffer();
    ffmpeg.run.mockReset();
    // Stands in for ffmpeg: writes the file each step asks for.
    ffmpeg.run.mockImplementation(async (args, { cwd }) => {
      const output = args.at(-1) ?? "";
      if (output === "count.gray")
        await writeFile(path.join(cwd, output), Buffer.alloc(4 * 2 * 10));
      if (output.endsWith(".jpg"))
        await writeFile(path.join(cwd, output), still);
    });
  });

  const inputs = () =>
    ffmpeg.run.mock.calls.map(([args]) => {
      const at = args.indexOf("-i");
      return args.slice(at - 4, at + 2);
    });

  it("names the demuxer before every input, so the bytes never choose one", async () => {
    const probe = await probeSiteVideo(Buffer.from("mp4"), "mp4");

    expect(probe).toMatchObject({
      width: 640,
      height: 360,
      durationSeconds: 10,
      hasAudio: true,
    });
    const iso = ["-t", "180", "-f", "mov,mp4,m4a,3gp,3g2,mj2", "-i"];
    expect(inputs()).toEqual(Array(4).fill([...iso, "source.mp4"]));

    ffmpeg.run.mockClear();
    await probeSiteVideo(Buffer.from("mov"), "mov");
    expect(inputs()).toEqual(Array(4).fill([...iso, "source.mov"]));

    ffmpeg.run.mockClear();
    await probeSiteVideo(Buffer.from("webm"), "webm");
    expect(inputs()).toEqual(
      Array(4).fill(["-t", "180", "-f", "matroska,webm", "-i", "source.webm"]),
    );
  });

  it("reads files only, and stops at the first error", async () => {
    await probeSiteVideo(Buffer.from("mp4"), "mp4");

    for (const [args] of ffmpeg.run.mock.calls) {
      const at = args.indexOf("-xerror");
      expect(args.slice(at, at + 3)).toEqual([
        "-xerror",
        "-protocol_whitelist",
        "file",
      ]);
      expect(at).toBeLessThan(args.indexOf("-i"));
    }
  });
});
