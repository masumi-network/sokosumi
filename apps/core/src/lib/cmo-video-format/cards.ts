import type { z } from "zod";
import type {
  cmoVideoFormatCardSchema,
  cmoVideoSoundCardSchema,
} from "@/schemas/admin-cmo-video-format.schema";
import { referenceTimings } from "./direction";
import { shotCues } from "./placement";
import type { VideoProbe } from "./probe";
import { PREVIEW_GRID } from "./remake-cuts";

export type VideoFormatCard = z.infer<typeof cmoVideoFormatCardSchema>;
export type VideoSoundCard = z.infer<typeof cmoVideoSoundCardSchema>;

// The cut detector reports hundredths of a second. Use the same time base
// even for flashes that would otherwise round to a zero-length interval.
export const GRID_SAMPLES_PER_SECOND = 100;
const sample = (seconds: number) =>
  Math.round(seconds * GRID_SAMPLES_PER_SECOND);

export function formatCards(
  { durationSec, cutTimes }: VideoProbe,
  grid: Uint8Array,
): { card: VideoFormatCard; soundCard: VideoSoundCard } {
  const totalFrames = grid.length / PREVIEW_GRID ** 2;
  if (!Number.isInteger(totalFrames) || !totalFrames)
    throw new Error("Incomplete reference measurements.");
  const timings = referenceTimings(cutTimes, durationSec);
  const cues = shotCues(
    {
      totalFrames,
      cutFrames: cutTimes.map(sample).filter((at) => at < totalFrames),
    },
    grid,
  );
  const beats = timings.map((timing, i) => {
    const cue = cues[i];
    const center = cue?.changeCenterPercent;
    const peak = cue?.peakAt;
    return {
      ...timing,
      kind: `Shot ${i + 1}`,
      picture: cue
        ? `Average brightness is ${cue.light}.`
        : "No picture sample in this interval.",
      motion:
        center && peak !== undefined
          ? `Strongest change at ${Math.round((100 * (peak - cue.frame)) / sample(timing.durationSec))}% of the shot. Changes centred at ${center[0]}% across and ${center[1]}% down.`
          : "No clear movement peak measured.",
      text: cue?.textPlacement ?? "Choose placement based on the new footage.",
    };
  });
  const rhythm = cutTimes.length
    ? `${beats.length} shots in ${durationSec}s, with cuts at ${cutTimes.join(", ")}s.`
    : `A single ${durationSec}s take.`;
  const sound =
    "Compose new music around the visual rhythm. Source audio was not analyzed.";
  return {
    card: {
      name: `${beats.length} ${beats.length === 1 ? "shot" : "shots"} in ${durationSec}s`,
      summary: rhythm,
      durationSec,
      constants: ["Preserve the order and rhythm of the shots."],
      palette: "Use brand colours.",
      typography: "Use the brand typeface. Text positions are suggestions.",
      sound,
      beats,
    },
    soundCard: {
      summary: sound,
      bpm: 0,
      genre: [],
      sections: [
        { startSec: 0, endSec: durationSec, text: rhythm, styles: [] },
      ],
    },
  };
}
