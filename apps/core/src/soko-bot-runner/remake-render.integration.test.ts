import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderRemake } from "./remake-render";

const run = promisify(execFile);

describe.runIf(process.env.FFMPEG_PATH)("local remake edit", () => {
  let dir: string;
  let file: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "remake-test-"));
    file = join(dir, "split screen.mp4");
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=red:s=192x96:r=30:d=1,drawbox=x=96:w=96:h=96:color=blue:t=fill",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=400:duration=1",
      "-c:v",
      "libx264",
      "-threads",
      "1",
      file,
    ]);
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("cuts opposite portrait crops of a wide source on frame 7 and discards source audio", async () => {
    const output = join(dir, "silent.mp4");
    const shot = { file, sourceIn: 0, speed: 1, zoom: 1, y: 0.5 };
    await renderRemake({
      shots: [
        { ...shot, frame: 0, frames: 7, x: 0 },
        { ...shot, frame: 7, frames: 11, x: 1 },
      ],
      width: 54,
      height: 96,
      totalFrames: 18,
      output,
    });
    const streams = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_name,width,height,r_frame_rate,nb_frames",
      "-of",
      "json",
      output,
    ]);
    expect(JSON.parse(streams.stdout).streams).toEqual([
      {
        codec_name: "h264",
        width: 54,
        height: 96,
        r_frame_rate: "30/1",
        nb_frames: "18",
      },
    ]);
    const { stdout } = await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        output,
        "-vf",
        "scale=1:1,format=rgb24",
        "-f",
        "rawvideo",
        "pipe:1",
      ],
      { encoding: "buffer" },
    );
    expect(stdout[6 * 3]).toBeGreaterThan(230);
    expect(stdout[7 * 3 + 2]).toBeGreaterThan(230);
  });

  it("stops on the first short shot after seeking and retiming, preserving an existing output", async () => {
    const output = join(dir, "previous.mp4");
    await writeFile(output, "previous cut");
    const shot = { file, sourceIn: 0.8, speed: 2, zoom: 1, x: 0.5, y: 0.5 };
    await expect(
      renderRemake({
        shots: [
          { ...shot, frame: 0, frames: 5 },
          { ...shot, frame: 5, frames: 5, file: join(dir, "missing.mp4") },
        ],
        width: 54,
        height: 96,
        totalFrames: 10,
        output,
      }),
    ).rejects.toThrow(/Shot 1.*too short/);
    expect(await readFile(output, "utf8")).toBe("previous cut");
  });

  it.each([
    { totalFrames: 12, cut: 4, error: /frame count/ },
    { totalFrames: 10, cut: 6, error: /keyframe/ },
  ])(
    "rejects a film whose exported cuts or length disagree with the edit ($cut / $totalFrames)",
    async ({ totalFrames, cut, error }) => {
      const shot = { file, sourceIn: 0, speed: 1, zoom: 1, x: 0.5, y: 0.5 };
      await expect(
        renderRemake({
          shots: [
            { ...shot, frame: 0, frames: 4 },
            { ...shot, frame: cut, frames: 6 },
          ],
          width: 54,
          height: 96,
          totalFrames,
          output: join(dir, "invalid.mp4"),
        }),
      ).rejects.toThrow(error);
    },
  );

  it("uses only the supplied mix, trimming a longer soundtrack to the video", async () => {
    const audio = join(dir, "master.wav");
    const output = join(dir, "with audio.mp4");
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=880:duration=2",
      audio,
    ]);
    await renderRemake({
      shots: [
        {
          file,
          frame: 0,
          frames: 1,
          sourceIn: 0,
          speed: 1,
          zoom: 1,
          x: 0.5,
          y: 1,
        },
        {
          file,
          frame: 1,
          frames: 11,
          sourceIn: 0.4,
          speed: 0.8,
          zoom: 1.4,
          x: 0.5,
          y: 0,
        },
      ],
      width: 54,
      height: 96,
      totalFrames: 12,
      audio,
      output,
    });
    const { stdout } = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_name,duration",
      "-of",
      "json",
      output,
    ]);
    expect(JSON.parse(stdout).streams).toEqual([
      { codec_name: "h264", duration: "0.400000" },
      { codec_name: "aac", duration: "0.400000" },
    ]);
  });

  it("rejects an incomplete mix without padding or looping it", async () => {
    const audio = join(dir, "short.wav");
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=880:duration=0.1",
      audio,
    ]);
    await expect(
      renderRemake({
        shots: [
          {
            file,
            frame: 0,
            frames: 10,
            sourceIn: 0,
            speed: 1,
            zoom: 1,
            x: 0,
            y: 0,
          },
        ],
        width: 54,
        height: 96,
        totalFrames: 10,
        audio,
        output: join(dir, "short.mp4"),
      }),
    ).rejects.toThrow(/Audio is too short/);
  });
});
