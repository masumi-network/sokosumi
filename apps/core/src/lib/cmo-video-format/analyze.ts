import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  type VideoFormatCard,
  type VideoSoundCard,
  writeFormatCard,
  writeSoundCard,
} from "./cards";
import { aspectRatioOf, probeVideo } from "./probe";

export interface ReferenceVideoAnalysis {
  aspectRatio: string;
  durationSec: number;
  cutTimes: number[];
  card: VideoFormatCard;
  soundCard: VideoSoundCard;
}

/**
 * Reads a reference MP4's format: cuts and size from ffmpeg, then the format
 * and sound cards from the model. The bytes live only in a temp folder that
 * is removed before this returns.
 */
export async function analyzeReferenceVideo(
  mp4: Buffer,
): Promise<ReferenceVideoAnalysis> {
  const cwd = await mkdtemp(path.join(tmpdir(), "cmo-video-format-"));
  try {
    const file = path.join(cwd, "reference.mp4");
    await writeFile(file, mp4);
    const probe = await probeVideo(file, cwd);
    const [card, soundCard] = await Promise.all([
      writeFormatCard({
        mp4,
        cutTimes: probe.cutTimes,
        durationSec: probe.durationSec,
      }),
      writeSoundCard(mp4),
    ]);
    return {
      aspectRatio: aspectRatioOf(probe.width, probe.height),
      durationSec: probe.durationSec,
      cutTimes: probe.cutTimes,
      card,
      soundCard,
    };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
