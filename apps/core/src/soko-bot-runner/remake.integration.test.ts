import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { videoRemake } from "./remake";

it.runIf(process.env.FFMPEG_PATH)(
  "uses an uploaded clip to guide a new wide edit without sharing any frames or audio",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "cuso-test-"));
    try {
      const source = join(dir, "launch.mp4");
      const make = async (to: string, colors: string[]) =>
        promisify(execFile)("ffmpeg", [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          colors
            .map((c, i) => `color=${c}:s=192x108:r=30:d=0.5[v${i}]`)
            .join(";") + ";[v0][v1]concat=n=2:v=1:a=0",
          "-c:v",
          "libx264",
          "-threads",
          "1",
          to,
        ]);
      await make(source, ["white", "black"]);
      const folder = join(dir, "draft");
      const result = await videoRemake(["plan", source, folder]);
      expect(result).toMatchObject({
        width: 1280,
        height: 720,
        shots: 2,
        totalFrames: 30,
        cutFrames: [15],
      });
      const reference = JSON.parse(
        await readFile(join(folder, "reference.json"), "utf8"),
      );
      expect(reference.visuals).toMatchObject([
        { frame: 0, light: "bright" },
        { frame: 15, light: "dark" },
      ]);
      expect(reference.previewFrames).toEqual([7, 22]);
      const sheet = await readFile(join(folder, "reference.preview.jpg"));
      expect(sheet.subarray(0, 2)).toEqual(Buffer.from([255, 216]));
      const plan = join(folder, "edit.json");
      const edit = JSON.parse(await readFile(plan, "utf8"));
      await make(join(folder, "own.mp4"), ["black", "white"]);
      for (const [i, shot] of edit.shots.entries())
        Object.assign(shot, {
          action: "Show a new color",
          file: "own.mp4",
          sourceIn: i * 0.5,
        });
      await writeFile(plan, JSON.stringify(edit));
      expect(await videoRemake(["render", folder])).toMatchObject({
        shots: 2,
        frames: 30,
        review: [
          { shot: 1, reason: "light" },
          { shot: 2, reason: "light" },
        ],
      });
      expect(await readFile(join(folder, "final.preview.jpg"))).not.toEqual(
        sheet,
      );
      await expect(videoRemake(["plan", source, folder])).rejects.toThrow();
      expect(JSON.parse(await readFile(plan, "utf8"))).toEqual(edit);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  20000,
);
