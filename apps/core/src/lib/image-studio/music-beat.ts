import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFfmpeg } from "@/lib/ffmpeg";

/**
 * Finds the beat of a piece of music: its tempo, where the beats fall and
 * which of them start a bar. Plain arithmetic on the decoded samples, so it
 * runs anywhere ffmpeg does and is the same for the same file.
 */

/** Samples a second the detector works on: enough for onsets, small to scan. */
export const BEAT_SAMPLE_RATE = 11_025;
const HOP = 128;
const FRAMES_PER_SECOND = BEAT_SAMPLE_RATE / HOP;
const MIN_BPM = 70;
const MAX_BPM = 180;
const BEATS_PER_BAR = 4;
/** How far from the whole piece's tempo each half is searched. */
const STEADY_TEMPO_REACH = 0.08;
const DECODE_TIMEOUT_MS = 20_000;

export interface BeatGrid {
  bpm: number;
  /** Seconds between beats. */
  beatSeconds: number;
  /** When the first beat falls. */
  firstBeat: number;
  /** When the first bar starts: one of the first four beats. */
  firstDownbeat: number;
  /** 0 to 1: how well the beats found in each half of the piece agree with each other. */
  confidence: number;
  /** 0 to 1: how far the chosen bar start stands out from the other three. */
  barConfidence: number;
  beats: number[];
  downbeats: number[];
}

/** How much starts at each hop: the rise in loudness, overall and in the bass. */
function onsets(samples: Float32Array): {
  all: Float32Array;
  low: Float32Array;
} {
  const frames = Math.floor(samples.length / HOP);
  const all = new Float32Array(frames);
  const low = new Float32Array(frames);
  // One-pole low pass near 150 Hz: kick drums and bass notes.
  const alpha = 1 - Math.exp((-2 * Math.PI * 150) / BEAT_SAMPLE_RATE);
  let bass = 0;
  let lastAll = 0;
  let lastLow = 0;
  for (let frame = 0; frame < frames; frame += 1) {
    let energy = 0;
    let lowEnergy = 0;
    for (let index = frame * HOP; index < (frame + 1) * HOP; index += 1) {
      const sample = samples[index]!;
      bass += alpha * (sample - bass);
      energy += sample * sample;
      lowEnergy += bass * bass;
    }
    const level = Math.log1p(1000 * Math.sqrt(energy / HOP));
    const lowLevel = Math.log1p(1000 * Math.sqrt(lowEnergy / HOP));
    // The first hop has nothing before it to rise from.
    all[frame] = frame ? Math.max(0, level - lastAll) : 0;
    low[frame] = frame ? Math.max(0, lowLevel - lastLow) : 0;
    lastAll = level;
    lastLow = lowLevel;
  }
  return { all, low };
}

function at(curve: Float32Array, frame: number): number {
  const index = Math.floor(frame);
  if (index < 0 || index + 1 >= curve.length) return 0;
  const part = frame - index;
  return curve[index]! * (1 - part) + curve[index + 1]! * part;
}

/** The mean of the curve on a comb of this period and phase (both in hops), over the hops from `from` up to `to`. */
function comb(
  curve: Float32Array,
  period: number,
  phase: number,
  from = 0,
  to = curve.length,
): number {
  let sum = 0;
  let count = 0;
  const first = phase + Math.ceil((from - phase) / period) * period;
  for (let frame = first; frame < to - 1; frame += period) {
    sum += at(curve, frame);
    count += 1;
  }
  return count ? sum / count : 0;
}

function bestPhase(
  curve: Float32Array,
  period: number,
  from = 0,
  to = curve.length,
): { phase: number; score: number } {
  let best = { phase: 0, score: -1 };
  for (let phase = 0; phase < period; phase += 0.5) {
    const score = comb(curve, period, phase, from, to);
    if (score > best.score) best = { phase, score };
  }
  return best;
}

/** The tempo and phase whose comb is strongest over the hops from `from` up to `to`. */
function search(
  curve: Float32Array,
  lowBpm: number,
  highBpm: number,
  from = 0,
  to = curve.length,
): { bpm: number; phase: number; score: number } {
  let best = { bpm: 0, phase: 0, score: -1 };
  const scan = (start: number, end: number, step: number) => {
    for (let bpm = start; bpm <= end; bpm += step) {
      const found = bestPhase(curve, (60 / bpm) * FRAMES_PER_SECOND, from, to);
      if (found.score > best.score) best = { bpm, ...found };
    }
  };
  scan(lowBpm, highBpm, 0.5);
  scan(
    Math.max(lowBpm, best.bpm - 0.5),
    Math.min(highBpm, best.bpm + 0.5),
    0.02,
  );
  return best;
}

/**
 * Whether the piece has one beat that holds. The beat is found again in
 * each half on its own, near the tempo of the whole, and the two are
 * compared where the halves meet: 1 when they have the same tempo and their
 * beats fall together there, 0 when the tempos are 1% apart or the beats a
 * quarter beat apart, as in noise or music that drifts.
 */
function steadiness(curve: Float32Array, bpm: number): number {
  const middle = Math.floor(curve.length / 2);
  const low = bpm * (1 - STEADY_TEMPO_REACH);
  const high = bpm * (1 + STEADY_TEMPO_REACH);
  const first = search(curve, low, high, 0, middle);
  const second = search(curve, low, high, middle, curve.length);
  /** Seconds from the last beat of a half's grid to the middle. */
  const sinceBeat = (found: { bpm: number; phase: number }) => {
    const period = (60 / found.bpm) * FRAMES_PER_SECOND;
    return (
      ((((middle - found.phase) % period) + period) % period) /
      FRAMES_PER_SECOND
    );
  };
  const beat = 60 / bpm;
  const apart = Math.abs(sinceBeat(first) - sinceBeat(second)) % beat;
  const offBeat = Math.min(apart, beat - apart) / (beat / 4);
  const offTempo = Math.abs(first.bpm - second.bpm) / bpm / 0.01;
  return Math.max(0, 1 - Math.max(offBeat, offTempo));
}

/**
 * The beat of mono samples at `BEAT_SAMPLE_RATE`. With `expectedBpm` the
 * search stays within 8% of it, which settles half and double time. Null
 * for silence or for less than four seconds of sound.
 */
export function beatGrid(
  samples: Float32Array,
  expectedBpm?: number,
): BeatGrid | null {
  if (samples.length < 4 * BEAT_SAMPLE_RATE) return null;
  const { all, low } = onsets(samples);
  let mean = 0;
  for (const value of all) mean += value;
  mean /= all.length;
  if (mean <= 1e-6) return null;
  const from = expectedBpm ? expectedBpm * 0.92 : MIN_BPM;
  const to = expectedBpm ? expectedBpm * 1.08 : MAX_BPM;
  const best = search(all, from, to);
  const beatSeconds = 60 / best.bpm;
  const period = beatSeconds * FRAMES_PER_SECOND;
  const firstBeat = best.phase / FRAMES_PER_SECOND;
  // The bar starts on the beat where the bass comes in hardest.
  const bars = Array.from({ length: BEATS_PER_BAR }, (_, beat) =>
    comb(low, period * BEATS_PER_BAR, best.phase + beat * period),
  );
  const order = bars
    .map((score, beat) => ({ score, beat }))
    .sort((a, b) => b.score - a.score);
  const firstDownbeat = firstBeat + order[0]!.beat * beatSeconds;
  const seconds = samples.length / BEAT_SAMPLE_RATE;
  const beats: number[] = [];
  for (let time = firstBeat; time < seconds; time += beatSeconds)
    beats.push(time);
  const downbeats: number[] = [];
  for (
    let time = firstDownbeat;
    time < seconds;
    time += beatSeconds * BEATS_PER_BAR
  )
    downbeats.push(time);
  return {
    bpm: best.bpm,
    beatSeconds,
    firstBeat,
    firstDownbeat,
    confidence: steadiness(all, best.bpm),
    barConfidence:
      order[0]!.score > 0
        ? Math.max(0, 1 - order[1]!.score / order[0]!.score)
        : 0,
    beats,
    downbeats,
  };
}

export interface MusicDrive {
  /** How far the bass on the beats stands over the bass between them, in dB: a kick drum on every beat reads high, a held pad near 0. */
  kickDb: number;
  /** The part of the music's energy that is bass (under about 150 Hz), in dB below the whole. */
  lowDb: number;
  /** The mean rise in loudness on the beats over the mean rise anywhere: 1 is no beat at all. */
  beatStrength: number;
}

/**
 * How hard music with this beat pushes: plain numbers to tell a track with a
 * kick and a bass from a soft bed, and to pick the strongest of a few.
 */
export function musicDrive(samples: Float32Array, grid: BeatGrid): MusicDrive {
  const alpha = 1 - Math.exp((-2 * Math.PI * 150) / BEAT_SAMPLE_RATE);
  const low = new Float32Array(samples.length);
  let bass = 0;
  let total = 0;
  let lowTotal = 0;
  for (let index = 0; index < samples.length; index += 1) {
    bass += alpha * (samples[index]! - bass);
    low[index] = bass * bass;
    total += samples[index]! * samples[index]!;
    lowTotal += low[index]!;
  }
  const window = Math.round(0.08 * BEAT_SAMPLE_RATE);
  const energy = (time: number) => {
    const start = Math.round(time * BEAT_SAMPLE_RATE);
    if (start < 0 || start + window > low.length) return null;
    let sum = 0;
    for (let index = start; index < start + window; index += 1)
      sum += low[index]!;
    return sum / window;
  };
  let on = 0;
  let off = 0;
  let count = 0;
  for (const beat of grid.beats) {
    const hit = energy(beat);
    const between = energy(beat + grid.beatSeconds / 2);
    if (hit === null || between === null) continue;
    on += hit;
    off += between;
    count += 1;
  }
  const { all } = onsets(samples);
  let mean = 0;
  for (const value of all) mean += value;
  mean /= Math.max(1, all.length);
  const onBeats = comb(
    all,
    grid.beatSeconds * FRAMES_PER_SECOND,
    grid.firstBeat * FRAMES_PER_SECOND,
  );
  return {
    kickDb: count ? 10 * Math.log10((on + 1e-12) / (off + 1e-12)) : 0,
    lowDb: 10 * Math.log10((lowTotal + 1e-12) / (total + 1e-12)),
    beatStrength: mean > 0 ? onBeats / mean : 0,
  };
}

/** Any audio file as mono samples at `BEAT_SAMPLE_RATE`. */
export async function decodeForBeats(
  audio: Uint8Array,
  timeoutMs = DECODE_TIMEOUT_MS,
): Promise<Float32Array> {
  const cwd = await mkdtemp(join(tmpdir(), "music-beat-"));
  try {
    await writeFile(join(cwd, "in"), audio);
    await runFfmpeg(
      [
        "-i",
        "in",
        "-vn",
        "-ac",
        "1",
        "-ar",
        String(BEAT_SAMPLE_RATE),
        "-f",
        "f32le",
        "out.raw",
      ],
      { cwd, timeoutMs: Math.max(1, Math.min(timeoutMs, DECODE_TIMEOUT_MS)) },
    );
    const raw = await readFile(join(cwd, "out.raw"));
    return new Float32Array(
      raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** The beat of an audio file, or null when it has none that can be found. */
export async function musicBeatGrid(
  audio: Uint8Array,
  expectedBpm?: number,
): Promise<BeatGrid | null> {
  return beatGrid(await decodeForBeats(audio), expectedBpm);
}
