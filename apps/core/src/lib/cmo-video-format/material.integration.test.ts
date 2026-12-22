import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";

import { readFfmpegLog, runFfmpeg } from "@/lib/ffmpeg";
import { withJobTempDir } from "@/lib/temp-space";
import { referenceTimings } from "./direction";
import { storeExamples } from "./examples";
import { brandFootagePreviews } from "./footage";
import { collectExamples, loadReferenceMaterial } from "./material";
import { parseProbeLog, probeVideo } from "./probe";

const download = vi.hoisted(() => vi.fn());
const studio = vi.hoisted(() => ({
  studioPut: vi.fn(),
  studioDelete: vi.fn(),
  readStudioBlobToken: vi.fn(),
  readStoredAssetBytes: vi.fn(),
}));
vi.mock("@/lib/image-studio/blob-store", () => studio);
vi.mock("@/services/image-studio-assets.service", () => studio);
vi.mock("./source", async (original) => ({
  ...(await original<typeof import("./source")>()),
  downloadReferenceVideo: download,
}));

it.runIf(process.env.FFMPEG_PATH)(
  "extracts only each shot's own frames and a muted 24 fps clip, including a two-frame flash",
  async () => {
    await withJobTempDir("format-test", async (cwd) => {
      const options = { cwd, timeoutMs: 10_000 };
      await runFfmpeg(
        [
          "-f",
          "lavfi",
          "-i",
          "color=black:s=180x320:r=30:d=0.06",
          "-f",
          "lavfi",
          "-i",
          "color=white:s=180x320:r=30:d=2.5",
          "-f",
          "lavfi",
          "-i",
          "color=gray:s=180x320:r=30:d=4.5",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=300:duration=7",
          "-filter_complex",
          "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
          "-map",
          "[v]",
          "-map",
          "3:a",
          "-c:v",
          "libx264",
          "-c:a",
          "aac",
          "video.mp4",
        ],
        options,
      );
      const file = join(cwd, "video.mp4");
      const mp4 = await readFile(file);
      download.mockResolvedValue(mp4);
      const { durationSec, cutTimes } = await probeVideo(file, cwd);
      expect(cutTimes).toEqual([0.07, 2.57]);
      const previews = await brandFootagePreviews(
        { "video-1.mp4": mp4 },
        AbortSignal.timeout(10_000),
      );
      expect(previews[0]).toMatchObject({ name: "video-1.mp4", durationSec });
      const input = {
        sourceUrl: "https://x.com/a/status/1",
        durationSec,
        cutTimes,
        card: { durationSec: 7.1 },
        signal: AbortSignal.timeout(20_000),
      };
      await expect(
        loadReferenceMaterial({ ...input, cutTimes: [0.1, 2.57] }),
      ).rejects.toThrow("no longer matches");
      const result = await loadReferenceMaterial(input);
      expect(result.mp4).toBe(mp4);
      expect(result.frames.map((frames) => frames.length)).toEqual([1, 3, 3]);
      expect(result.clips).toHaveLength(3);
      const card = {
        durationSec,
        referenceSha256: createHash("sha256").update(mp4).digest("hex"),
        direction: {
          idea: "A flash resolves to grey",
          invariants: ["Full screen"],
          shots: referenceTimings(cutTimes, durationSec).map((shot) => ({
            ...shot,
            camera: "Static front view",
            framing: "Full screen",
            light: "Flat",
            movement: "None",
            transition: "Hard cut",
          })),
          accents: [],
        },
      };
      // The sampled windows can combine flashes or divide a continuous shot.
      const adapted = await loadReferenceMaterial({
        ...input,
        card,
        sampleCutTimes: [1, 2.57, 5],
      });
      expect(adapted.mp4).toBe(mp4);
      expect(adapted.frames).toHaveLength(4);
      expect(adapted.clips).toHaveLength(4);
      const luminance = async (frame: Buffer) =>
        (await sharp(frame).greyscale().resize(1, 1).raw().toBuffer())[0]!;
      expect(await luminance(adapted.frames[0]![0]!)).toBeLessThan(12);
      expect(await luminance(adapted.frames[0]![1]!)).toBeGreaterThan(240);
      expect(await luminance(adapted.frames[1]![0]!)).toBeGreaterThan(240);
      expect(await luminance(adapted.frames[3]![0]!)).toBeCloseTo(128, -1);
      const verified = await loadReferenceMaterial({ ...input, card });
      expect(verified.frames).toEqual(result.frames);
      expect(verified.clips).toHaveLength(3);
      studio.readStudioBlobToken.mockReturnValue("local-test-only");
      const frames = await collectExamples(
        file,
        cwd,
        referenceTimings(cutTimes, durationSec),
      );
      expect(frames).toEqual(result.frames);
      const examples = await storeExamples(
        "01a111e2-9c09-7180-9552-44161a45e89d",
        card.referenceSha256,
        frames!,
      );
      const [path, packed] = studio.studioPut.mock.calls[0]!;
      expect(packed.length).toBeLessThan(8 * 1024 * 1024);
      studio.readStoredAssetBytes.mockResolvedValueOnce(packed);
      const cached = await loadReferenceMaterial({
        ...input,
        card: { ...card, examples },
      });
      expect(studio.readStoredAssetBytes).toHaveBeenCalledWith(
        path,
        packed.length,
        expect.any(Object),
      );
      expect(cached.frames).toEqual(result.frames);
      expect(cached.clips).toHaveLength(3);
      expect(cached.frames[0]![0]!.buffer).toBe(packed.buffer);
      download.mockResolvedValueOnce(
        Buffer.concat([mp4, Buffer.from("changed")]),
      );
      await expect(loadReferenceMaterial({ ...input, card })).rejects.toThrow(
        "no longer matches",
      );
      for (const [i, clip] of result.clips.entries()) {
        for (const frame of result.frames[i]!) {
          expect((await sharp(frame).metadata()).format).toBe("jpeg");
          const stats = await sharp(frame).stats();
          expect(stats.channels[0]!.mean).toBeCloseTo([0, 255, 128][i]!, -1);
        }
        await writeFile(join(cwd, "clip.mp4"), clip);
        const log = await readFfmpegLog(
          [
            "-i",
            "clip.mp4",
            "-vf",
            "select='gt(scene,0.08)',metadata=print",
            "-f",
            "null",
            "-",
          ],
          options,
        );
        expect(log).not.toContain("Audio:");
        expect(log).toContain("24 fps");
        expect(parseProbeLog(log)).toEqual({
          width: 540,
          height: 960,
          durationSec: [2, 2.5, 4][i],
          cutTimes: [],
        });
      }
    });
  },
  30_000,
);
