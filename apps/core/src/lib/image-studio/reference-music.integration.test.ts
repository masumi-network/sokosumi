import { expect, it } from "vitest";
import {
  launchSoundTrack,
  SOUND_SAMPLE_RATE,
  wavBytes,
} from "./launch-film-music";
import { BEAT_SAMPLE_RATE, beatGrid, decodeForBeats } from "./music-beat";
import { fitReferenceMusic, referenceMusicPlan } from "./reference-music";

it.runIf(process.env.FFMPEG_PATH)(
  "measures a drum loop and aligns a non-120 BPM beat to the video cut in real audio",
  async () => {
    const drums = launchSoundTrack(
      Array.from({ length: 37 }, (_, i) => ({
        kind: "hit",
        at: 0.18 + (i * 60) / 95,
      })),
      24,
    );
    const plan = referenceMusicPlan(
      {
        id: "drums",
        durationSec: 15,
        cutTimes: [2.8, 5.3],
        accents: [],
        soundCard: {
          bpm: 96,
          genre: ["disco"],
          summary: "Steady pulse",
          sections: [],
        },
      },
      "modern",
    )!;
    const fitted = await fitReferenceMusic(Buffer.from(wavBytes(drums)), plan);
    const samples = await decodeForBeats(fitted);
    expect(samples.length / BEAT_SAMPLE_RATE).toBeCloseTo(15, 2);
    const grid = beatGrid(samples, 96)!;
    expect(grid.bpm).toBeCloseTo(96, 0);
    for (const cut of [2.8, 5.3])
      expect(
        Math.min(...grid.beats.map((beat) => Math.abs(beat - cut))),
      ).toBeLessThan(0.05);
  },
);

it.runIf(process.env.FFMPEG_PATH)(
  "keeps the break quiet and lands the impact on the cut even on a track without a beat",
  async () => {
    const track = Float32Array.from(
      { length: 6 * SOUND_SAMPLE_RATE },
      (_, n) => 0.05 * Math.sin((n * Math.PI * 2 * 440) / SOUND_SAMPLE_RATE),
    );
    const plan = referenceMusicPlan(
      {
        id: "pause",
        durationSec: 6,
        cutTimes: [2, 4],
        accents: [{ atSec: 4.04, cue: "Bass impact" }],
        soundCard: {
          bpm: 0,
          genre: ["ambient"],
          summary: "A brief pause then a hit",
          sections: [
            { startSec: 2, endSec: 4, styles: ["silence"], text: "Pause" },
          ],
        },
      },
      "calm",
    )!;
    const fitted = await fitReferenceMusic(Buffer.from(wavBytes(track)), plan);
    const samples = await decodeForBeats(fitted);
    const peak = (from: number, to: number) =>
      Math.max(
        ...samples
          .subarray(
            Math.round(BEAT_SAMPLE_RATE * from),
            Math.round(BEAT_SAMPLE_RATE * to),
          )
          .map(Math.abs),
      );
    expect(peak(1, 1.5)).toBeGreaterThan(0.02);
    expect(peak(2.2, 3.9)).toBeLessThan(0.001);
    expect(peak(4, 4.03)).toBeGreaterThan(0.2);
  },
);
