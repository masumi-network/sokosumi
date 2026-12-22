import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runFfmpeg } from "@/lib/ffmpeg";
import { tryTakeHeavySlot } from "@/lib/heavy-work";
import { withJobTempDir } from "@/lib/temp-space";
import { formatCards, GRID_SAMPLES_PER_SECOND } from "./cards";
import { MAX_REFERENCE_SECONDS, referenceTimings } from "./direction";
import { aspectRatioOf, probeVideo, saveReference } from "./probe";
import { PREVIEW_GRID, REFERENCE_INPUT } from "./remake-cuts";
import { ReferenceVideoError } from "./source";

/** Only text and measurements leave this temporary directory. */
export async function analyzeReferenceVideo(mp4: Buffer) {
  const slot = tryTakeHeavySlot();
  if (!slot)
    throw new ReferenceVideoError(
      "Another video is processing. Try again shortly.",
    );
  try {
    return await withJobTempDir("cmo-video-format", async (cwd) => {
      const file = await saveReference(mp4, cwd);
      const probe = await probeVideo(file, cwd);
      const { durationSec, cutTimes } = probe;
      referenceTimings(cutTimes, durationSec);
      const grid = join(cwd, "brightness.gray");
      await runFfmpeg(
        [
          ...REFERENCE_INPUT,
          "-t",
          String(durationSec),
          "-i",
          file,
          "-map",
          "0:v:0",
          "-an",
          "-filter_threads",
          "1",
          "-vf",
          `scale=${PREVIEW_GRID}:${PREVIEW_GRID}:flags=area,format=gray,fps=${GRID_SAMPLES_PER_SECOND}`,
          "-frames:v",
          String(MAX_REFERENCE_SECONDS * GRID_SAMPLES_PER_SECOND),
          "-f",
          "rawvideo",
          grid,
        ],
        { cwd, timeoutMs: 60_000 },
      );
      return {
        aspectRatio: aspectRatioOf(probe.width, probe.height),
        durationSec,
        cutTimes,
        ...formatCards(probe, await readFile(grid)),
      };
    });
  } finally {
    slot.release();
  }
}
