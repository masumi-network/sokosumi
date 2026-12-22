import { tryTakeHeavySlot } from "@/lib/heavy-work";
import { withJobTempDir } from "@/lib/temp-space";

import {
  type VideoFormatCard,
  type VideoSoundCard,
  writeFormatCard,
  writeSoundCard,
} from "./cards";
import { referenceTimings, type VideoDirection } from "./direction";
import { collectExamples } from "./material";
import {
  aspectRatioOf,
  probeVideo,
  referenceSha256,
  saveReference,
} from "./probe";
import { ReferenceVideoError } from "./source";

export interface ReferenceVideoAnalysis {
  frames?: Buffer[][];
  aspectRatio: string;
  durationSec: number;
  cutTimes: number[];
  card: VideoFormatCard & {
    direction: VideoDirection;
    referenceSha256: string;
  };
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
  const slot = tryTakeHeavySlot();
  if (!slot)
    throw new ReferenceVideoError(
      "Another video is processing. Try again shortly.",
    );
  let probe;
  try {
    probe = await withJobTempDir("cmo-video-format", async (cwd) => {
      const file = await saveReference(mp4, cwd);
      const measured = await probeVideo(file, cwd);
      const timings = referenceTimings(measured.cutTimes, measured.durationSec);
      return { ...measured, frames: await collectExamples(file, cwd, timings) };
    });
  } finally {
    slot.release();
  }
  const { durationSec, cutTimes } = probe;
  const input = { mp4, durationSec, cutTimes };
  const [{ card, idea, shots }, { soundCard, accents }] = await Promise.all([
    writeFormatCard(input),
    writeSoundCard(input),
  ]);
  return {
    frames: probe.frames,
    aspectRatio: aspectRatioOf(probe.width, probe.height),
    durationSec,
    cutTimes,
    card: {
      ...card,
      direction: { idea, invariants: card.constants, shots, accents },
      referenceSha256: referenceSha256(mp4),
    },
    soundCard,
  };
}
