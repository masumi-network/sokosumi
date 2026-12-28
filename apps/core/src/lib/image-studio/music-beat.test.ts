import { describe, expect, it } from "vitest";
import { noiseSource } from "./launch-film-music";
import { BEAT_SAMPLE_RATE, beatGrid, musicDrive } from "./music-beat";

/** A drum loop: a hat on every beat and a low kick on every fourth. */
function loop(input: {
  bpm: number;
  seconds: number;
  firstBeat: number;
  /** Which beat of the first four carries the kick. */
  kickOn?: number;
}): Float32Array {
  const samples = new Float32Array(
    Math.round(input.seconds * BEAT_SAMPLE_RATE),
  );
  const beat = 60 / input.bpm;
  const noise = noiseSource(7);
  for (
    let index = 0;
    input.firstBeat + index * beat < input.seconds;
    index += 1
  ) {
    const start = Math.round(
      (input.firstBeat + index * beat) * BEAT_SAMPLE_RATE,
    );
    const kick = index % 4 === (input.kickOn ?? 0);
    for (let n = 0; n < 0.08 * BEAT_SAMPLE_RATE; n += 1) {
      if (start + n >= samples.length) break;
      const time = n / BEAT_SAMPLE_RATE;
      const fade = Math.exp(-time * 60);
      samples[start + n]! +=
        0.3 * noise() * fade +
        (kick
          ? 0.8 * Math.sin(2 * Math.PI * 60 * time) * Math.exp(-time * 25)
          : 0);
    }
  }
  return samples;
}

describe("beatGrid", () => {
  it.each([
    [120, 0.21],
    [96, 0.4],
    [128, 0.05],
    [143.5, 0.3],
  ])("finds %s bpm and where its beats fall", (bpm, firstBeat) => {
    const grid = beatGrid(loop({ bpm, seconds: 30, firstBeat }));
    expect(grid).not.toBeNull();
    expect(Math.abs(grid!.bpm - bpm)).toBeLessThan(0.3);
    const beat = 60 / bpm;
    const off = Math.abs(
      ((grid!.firstBeat - firstBeat + beat / 2) % beat) - beat / 2,
    );
    expect(off).toBeLessThan(0.02);
    expect(grid!.confidence).toBeGreaterThan(0.6);
  });

  it("starts the bar on the beat that carries the kick", () => {
    const grid = beatGrid(
      loop({ bpm: 120, seconds: 30, firstBeat: 0.1, kickOn: 2 }),
    )!;
    const bar = 2;
    const off = Math.abs(
      ((grid.firstDownbeat - 1.1 + bar / 2 + 4 * bar) % bar) - bar / 2,
    );
    expect(off).toBeLessThan(0.03);
    expect(grid.barConfidence).toBeGreaterThan(0.3);
    expect(grid.downbeats.length).toBeGreaterThan(12);
  });

  it("keeps to the expected tempo when half time would also fit", () => {
    const grid = beatGrid(loop({ bpm: 120, seconds: 20, firstBeat: 0 }), 120)!;
    expect(Math.abs(grid.bpm - 120)).toBeLessThan(0.3);
  });

  it("says little about noise and nothing about silence", () => {
    for (const seed of [3, 11, 29, 71]) {
      const noise = noiseSource(seed);
      const hiss = Float32Array.from(
        { length: 30 * BEAT_SAMPLE_RATE },
        () => noise() * 0.2,
      );
      expect(beatGrid(hiss)!.confidence).toBeLessThan(0.3);
      expect(beatGrid(hiss, 120)!.confidence).toBeLessThan(0.3);
    }
    expect(beatGrid(new Float32Array(10 * BEAT_SAMPLE_RATE))).toBeNull();
    expect(beatGrid(new Float32Array(100))).toBeNull();
  });
});

describe("musicDrive", () => {
  it("tells a kick on the beat from a held bass note", () => {
    const drums = loop({ bpm: 120, seconds: 20, firstBeat: 0.1 });
    const grid = beatGrid(drums, 120)!;
    const kick = musicDrive(drums, grid);
    const held = Float32Array.from(
      { length: 20 * BEAT_SAMPLE_RATE },
      (_, n) => 0.5 * Math.sin((2 * Math.PI * 60 * n) / BEAT_SAMPLE_RATE),
    );
    const pad = musicDrive(held, grid);
    expect(kick.kickDb).toBeGreaterThan(10);
    expect(Math.abs(pad.kickDb)).toBeLessThan(1);
    expect(kick.beatStrength).toBeGreaterThan(2);
    expect(pad.beatStrength).toBeLessThan(kick.beatStrength);
    // The held note is all bass; the drum loop's hats are not.
    expect(pad.lowDb).toBeGreaterThan(kick.lowDb);
  });
});
