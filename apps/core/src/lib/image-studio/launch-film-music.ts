import { type BrandMusicMood, brandMusicMood } from "./brand-music";
import {
  LAUNCH_TAKE_SECONDS,
  type LaunchScene,
  type LaunchSpans,
} from "./launch-film";
import type { BeatGrid } from "./music-beat";

/**
 * A launch film's sound: cuts that sit on the music's beat, music whose
 * weight follows the film's six parts, and a few made sounds on the cuts
 * that matter. The film is directed before its music exists, so the music is
 * asked for at one fixed tempo, the scenes are cut to that tempo's grid, and
 * the finished music is then measured and laid onto the grid.
 */

/** The tempo every launch film's music is asked for. At 24 fps a beat is 12 frames. */
export const LAUNCH_BPM = 120;
export const LAUNCH_BEAT_SECONDS = 60 / LAUNCH_BPM;
export const LAUNCH_BAR_SECONDS = 4 * LAUNCH_BEAT_SECONDS;
/** Cuts sit on half beats; the ones the film turns on sit on beats. */
export const LAUNCH_CUT_GRID_SECONDS = LAUNCH_BEAT_SECONDS / 2;
const MIN_SNAPPED_SCENE_SECONDS = LAUNCH_BEAT_SECONDS;
/** A cut this close to where a section is first spoken is that section's cut. */
const KEY_CUT_REACH_SECONDS = 0.75;
/** Music further from the asked tempo than this is laid in as it came. */
const MAX_TEMPO_CORRECTION = 0.04;
const MIN_BEAT_CONFIDENCE = 0.6;
const MIN_BAR_CONFIDENCE = 0.12;

export const SOUND_SAMPLE_RATE = 44_100;
const MAX_HITS = 5;
const MAX_TICKS = 8;
const RISER_SECONDS = 1.5;
const WHOOSH_SECONDS = 0.35;

/** How hard a launch film's music pushes. */
export type LaunchMusicPace = "driving" | "steady";

/** The band each brand mood gets: always drums up front, never a quiet bed. */
const LAUNCH_BAND: Record<BrandMusicMood, string> = {
  playful:
    "Bright, bouncy electro-pop: a punchy four-on-the-floor kick, snappy claps, a rubbery driving bass and plucky synth hooks",
  bold: "A hard-hitting electronic launch anthem: a heavy four-on-the-floor kick, a cracking snare, a gritty driving bass and big synth stabs",
  calm: "Warm, confident modern pop: a firm four-on-the-floor kick, crisp finger snaps, a round driving bass, bright guitar plucks and marimba",
  premium:
    "Sleek, confident deep house: a tight punchy four-on-the-floor kick, crisp claps, a deep rolling bass and glassy synth plucks",
  modern:
    "A modern tech product launch track: a punchy four-on-the-floor kick, tight claps and snare, a driving bass, bright synth plucks and fast arpeggios",
};

const LAUNCH_PACE: Record<LaunchMusicPace, string> = {
  driving:
    "High energy and pushing forward from the very first second, the full drum kit in by the second bar, drum fills and risers into every new section, bigger and brighter in the second half",
  steady:
    "Confident and upbeat from the very first second, the full drum kit in by the second bar, a firm even groove that lifts in the second half",
};

/** The line of the brand's facts that says how it sounds, or "". */
export function launchBriefTone(brief: string): string {
  return brief.match(/^Tone:\s*(.+)$/im)?.[1]?.trim() ?? "";
}

/**
 * What the music model is asked for a launch film: a track with drive, in
 * the mood of the brand's tone, at the fixed tempo. A calm or premium brand
 * gets a steady pace unless one is given; every other brand a driving one.
 */
export function launchMusicInput(input: {
  tone?: string | null;
  pace?: LaunchMusicPace;
}): { prompt: string; negative_prompt: string } {
  const mood = brandMusicMood(input.tone);
  const pace =
    input.pace ??
    (mood === "calm" || mood === "premium" ? "steady" : "driving");
  return {
    // The tempo first: asked for after the style, two clips in three came at another.
    prompt: `Exactly ${LAUNCH_BPM} BPM in steady 4/4, the kick drum loud and clear on every beat from the very first second, no intro, no tempo changes, no breakdowns, the same pulse to the end. ${LAUNCH_BAND[mood]}. ${LAUNCH_PACE[pace]}. Loud, punchy and polished like the soundtrack of a product launch film. Instrumental only, no vocals.`,
    negative_prompt:
      "vocals, singing, speech, ambient, soft, quiet, lo-fi, piano ballad, slow, sleepy, sparse, low quality",
  };
}

/**
 * What a commercial's music is asked for. A launch film (`launchBrief` set)
 * is cut to a fixed beat and wants drive; the ordinary edit keeps the quiet
 * bed its storyboard wrote for a film with dialogue.
 */
export function filmMusicInput(input: {
  direction: string;
  launchBrief?: string | null;
}): { prompt: string; negative_prompt?: string } {
  return input.launchBrief
    ? launchMusicInput({ tone: launchBriefTone(input.launchBrief) })
    : {
        prompt: `${input.direction}. Instrumental only, space for dialogue, no vocals.`,
      };
}

function round(value: number, grid: number): number {
  return Math.round(value / grid) * grid;
}

/** Scene starts: the film's cuts, the first at 0. */
export function launchCutTimes(scenes: LaunchScene[]): number[] {
  let at = 0;
  return scenes.map((scene) => {
    const start = at;
    at += scene.durationSec;
    return start;
  });
}

/**
 * The index of the scene whose cut opens the pivot, the convergence and the
 * reveal: the cut nearest to where each is first spoken. Null where no cut
 * is near.
 */
export function launchKeyScenes(
  scenes: LaunchScene[],
  spans: LaunchSpans,
): { pivot: number | null; convergence: number | null; reveal: number | null } {
  const cuts = launchCutTimes(scenes);
  const nearest = (time: number): number | null => {
    let best: number | null = null;
    for (let index = 1; index < cuts.length; index += 1)
      if (
        Math.abs(cuts[index]! - time) <= KEY_CUT_REACH_SECONDS &&
        (best === null ||
          Math.abs(cuts[index]! - time) < Math.abs(cuts[best]! - time))
      )
        best = index;
    return best;
  };
  return {
    pivot: nearest(spans.pivot.start),
    convergence: nearest(spans.convergence.start),
    reveal: nearest(spans.reveal.start),
  };
}

/**
 * The scenes with every cut moved onto the beat grid: half beats, and whole
 * beats for the cuts that open the pivot, the convergence and the reveal.
 * The film's length and the order of scenes stay; a cut moves by at most a
 * quarter of a second. Returned unchanged when the grid cannot hold them.
 */
export function snapLaunchScenes(
  scenes: LaunchScene[],
  seconds: number,
  spans: LaunchSpans,
): LaunchScene[] {
  if (scenes.length < 2) return scenes;
  if (scenes.length * MIN_SNAPPED_SCENE_SECONDS > seconds + 1e-6) return scenes;
  const total = scenes.reduce((sum, scene) => sum + scene.durationSec, 0);
  if (Math.abs(total - seconds) > 0.05) return scenes;
  const key = launchKeyScenes(scenes, spans);
  const whole = new Set([key.pivot, key.convergence, key.reveal]);
  const cuts = launchCutTimes(scenes).map((time, index) =>
    index === 0
      ? 0
      : round(
          time,
          whole.has(index) ? LAUNCH_BEAT_SECONDS : LAUNCH_CUT_GRID_SECONDS,
        ),
  );
  // No scene shorter than a beat: push later cuts on, then earlier ones back.
  for (let index = 1; index < cuts.length; index += 1)
    cuts[index] = Math.max(
      cuts[index]!,
      cuts[index - 1]! + MIN_SNAPPED_SCENE_SECONDS,
    );
  let limit = seconds;
  for (let index = cuts.length - 1; index >= 1; index -= 1) {
    cuts[index] = Math.min(cuts[index]!, limit - MIN_SNAPPED_SCENE_SECONDS);
    limit = cuts[index]!;
  }
  return scenes.map((scene, index) => {
    const durationSec =
      Math.round(((cuts[index + 1] ?? seconds) - cuts[index]!) * 1000) / 1000;
    if (scene.kind !== "footage") return { ...scene, durationSec };
    // A shot that grew must still end inside its five seconds.
    const latest = Math.max(0, LAUNCH_TAKE_SECONDS - durationSec);
    return {
      ...scene,
      durationSec,
      ...(scene.takeStartSec !== undefined && scene.takeStartSec > latest
        ? { takeStartSec: Math.floor(latest * 100) / 100 }
        : {}),
    };
  });
}

/** What the director is told about the beat. */
export function launchBeatBlock(seconds: number, spans: LaunchSpans): string {
  const beat = (time: number) => round(time, LAUNCH_BEAT_SECONDS).toFixed(1);
  return [
    `The music runs at ${LAUNCH_BPM} beats a minute: a beat every ${LAUNCH_BEAT_SECONDS}s from 0.0s, a bar every ${LAUNCH_BAR_SECONDS}s. Cut on the beat: give every scene a length of 0.5, 1, 1.5, 2 ... seconds so each cut falls on a beat; a fast run may use 0.25s steps but no scene is shorter than 0.5s. Cuts off the grid are moved onto it.`,
    `Cut on the beat nearest the word, not on the word itself: the pivot opens at ${beat(spans.pivot.start)}s, the convergence at ${beat(spans.convergence.start)}s and the reveal at ${beat(spans.reveal.start)}s (the music turns at each of these).`,
    `The logo replaces the reveal line on a beat: at ${(seconds - 2).toFixed(1)}s, where the music's closing hit is written. Say where with logoAtSec on the last scene (seconds from that scene's start) so the closing hit lands on it.`,
    `Sound: the film already puts a hit on the cuts that open the pivot, the convergence and the reveal, a rise into the pivot and the reveal, and an impact under the logo. Leave accent out on almost every scene. Mark "hit" on at most two more cuts the film turns on, "soft" (a light tick) on a few cuts where a word or number snaps in, "none" to keep one of the film's own hits silent.`,
  ].join("\n");
}

export type LaunchSoundKind = "hit" | "whoosh" | "tick" | "riser" | "impact";
export interface LaunchSound {
  kind: LaunchSoundKind;
  /** Where the sound's moment falls: a riser and a whoosh end here, the rest start here. */
  at: number;
}

function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  return Array.from(
    { length: max },
    (_, index) => items[Math.floor((index * items.length) / max)]!,
  );
}

/** When the logo appears: where the last scene says, else two seconds before the end. */
export function launchLogoTime(scenes: LaunchScene[], seconds: number): number {
  const last = scenes.at(-1);
  const start = seconds - (last?.durationSec ?? 0);
  const at =
    last?.logoAtSec !== undefined ? start + last.logoAtSec : seconds - 2;
  return Math.min(seconds - 0.5, Math.max(start, at));
}

/**
 * The made sounds of a film, in time order: a riser into the pivot and the
 * reveal, a whoosh and a hit on the cuts that open the pivot, convergence
 * and reveal and on the few more the director marks, a tick where the
 * director marks one, an impact under the logo. Capped so it stays sparse.
 */
export function launchSounds(
  scenes: LaunchScene[],
  seconds: number,
  spans: LaunchSpans,
): LaunchSound[] {
  const cuts = launchCutTimes(scenes);
  const key = launchKeyScenes(scenes, spans);
  const turning = new Set([key.pivot, key.convergence, key.reveal]);
  const hits: number[] = [];
  const extra: number[] = [];
  const ticks: number[] = [];
  for (let index = 1; index < scenes.length; index += 1) {
    const scene = scenes[index]!;
    const time = cuts[index]!;
    const accent = scene.accent ?? (turning.has(index) ? "hit" : "none");
    if (accent === "soft") ticks.push(time);
    else if (accent === "hit") (turning.has(index) ? hits : extra).push(time);
  }
  // The film's own three hits first, then as many of the director's as the cap leaves.
  hits.push(...thin(extra, MAX_HITS - hits.length));
  const sounds: LaunchSound[] = [];
  for (const time of hits)
    sounds.push({ kind: "whoosh", at: time }, { kind: "hit", at: time });
  for (const time of thin(ticks, MAX_TICKS))
    sounds.push({ kind: "tick", at: time });
  for (const index of [key.pivot, key.reveal])
    if (index !== null && cuts[index]! >= RISER_SECONDS)
      sounds.push({ kind: "riser", at: cuts[index]! });
  sounds.push({ kind: "impact", at: launchLogoTime(scenes, seconds) });
  return sounds.sort((a, b) => a.at - b.at);
}

/** Repeatable white noise between -1 and 1 (mulberry32). */
export function noiseSource(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2_147_483_648 - 1;
  };
}

/** Noise through a band that sweeps from one pitch to another, shaped by `gain(0..1)`. */
function sweep(input: {
  seconds: number;
  from: number;
  to: number;
  seed: number;
  gain: (progress: number) => number;
}): Float32Array {
  const length = Math.round(input.seconds * SOUND_SAMPLE_RATE);
  const out = new Float32Array(length);
  const noise = noiseSource(input.seed);
  let low = 0;
  let band = 0;
  for (let n = 0; n < length; n += 1) {
    const progress = n / length;
    const pitch = input.from * (input.to / input.from) ** progress;
    const f = 2 * Math.sin((Math.PI * pitch) / SOUND_SAMPLE_RATE);
    low += f * band;
    band += f * (noise() - low - 0.6 * band);
    out[n] = band * input.gain(progress);
  }
  return out;
}

/** A low note that falls and dies away, with a short click on its front. */
function thump(input: {
  seconds: number;
  from: number;
  to: number;
  decay: number;
  click: number;
  seed: number;
}): Float32Array {
  const length = Math.round(input.seconds * SOUND_SAMPLE_RATE);
  const out = new Float32Array(length);
  const noise = noiseSource(input.seed);
  let phase = 0;
  for (let n = 0; n < length; n += 1) {
    const time = n / SOUND_SAMPLE_RATE;
    const pitch = input.to + (input.from - input.to) * Math.exp(-time * 18);
    phase += (2 * Math.PI * pitch) / SOUND_SAMPLE_RATE;
    out[n] =
      Math.sin(phase) * Math.exp(-time * input.decay) +
      noise() * input.click * Math.exp(-time * 400);
  }
  return out;
}

const SOUNDS: Record<
  LaunchSoundKind,
  { level: number; lead: boolean; make: (seed: number) => Float32Array }
> = {
  whoosh: {
    level: 0.16,
    lead: true,
    make: (seed) =>
      sweep({
        seconds: WHOOSH_SECONDS,
        from: 500,
        to: 5000,
        seed,
        gain: (progress) => progress ** 2 * Math.min(1, (1 - progress) * 14),
      }),
  },
  riser: {
    level: 0.22,
    lead: true,
    make: (seed) =>
      sweep({
        seconds: RISER_SECONDS,
        from: 250,
        to: 7000,
        seed,
        gain: (progress) => progress ** 3 * Math.min(1, (1 - progress) * 40),
      }),
  },
  hit: {
    level: 0.5,
    lead: false,
    make: (seed) =>
      thump({ seconds: 0.4, from: 110, to: 46, decay: 11, click: 0.5, seed }),
  },
  tick: {
    level: 0.08,
    lead: false,
    make: (seed) =>
      thump({
        seconds: 0.04,
        from: 2400,
        to: 1800,
        decay: 160,
        click: 1,
        seed,
      }),
  },
  impact: {
    level: 0.6,
    lead: false,
    make: (seed) => {
      const body = thump({
        seconds: 1.4,
        from: 90,
        to: 40,
        decay: 3.2,
        click: 0.35,
        seed,
      });
      const air = sweep({
        seconds: 1.4,
        from: 1800,
        to: 300,
        seed: seed + 1,
        gain: (progress) => 0.5 * (1 - progress) ** 3,
      });
      return body.map((sample, n) => sample + air[n]!);
    },
  },
};

/** One mono track, as long as the film, with every sound at its place. */
export function launchSoundTrack(
  sounds: LaunchSound[],
  seconds: number,
): Float32Array {
  const track = new Float32Array(Math.round(seconds * SOUND_SAMPLE_RATE));
  for (const [index, sound] of sounds.entries()) {
    const { level, lead, make } = SOUNDS[sound.kind];
    const samples = make(1009 + index * 7919);
    const start =
      Math.round(sound.at * SOUND_SAMPLE_RATE) - (lead ? samples.length : 0);
    for (let n = 0; n < samples.length; n += 1) {
      const at = start + n;
      if (at >= 0 && at < track.length) track[at]! += samples[n]! * level;
    }
  }
  // Sounds that fall together must not clip.
  for (let n = 0; n < track.length; n += 1) track[n] = Math.tanh(track[n]!);
  return track;
}

/** Mono 16-bit WAV bytes of a track at `SOUND_SAMPLE_RATE`. */
export function wavBytes(track: Float32Array): Uint8Array {
  const data = Buffer.alloc(44 + track.length * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(36 + track.length * 2, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(SOUND_SAMPLE_RATE, 24);
  data.writeUInt32LE(SOUND_SAMPLE_RATE * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(track.length * 2, 40);
  for (let n = 0; n < track.length; n += 1)
    data.writeInt16LE(
      Math.round(Math.max(-1, Math.min(1, track[n]!)) * 32_767),
      44 + n * 2,
    );
  return data;
}

export interface LaunchMusicFit {
  /** How much faster the music plays so its beat is the film's. */
  tempo: number;
  /** Seconds dropped from its start so its beats fall on the film's; negative, it starts that much later. */
  trim: number;
  /** Its bars were found too, so a bar starts on the anchor. */
  bars: boolean;
}

/**
 * How to lay measured music onto the film's grid so a beat (a bar's first,
 * when the bars were found) falls on `anchor`. Null when the music has no
 * clear beat or is not near the asked tempo: it is then used as it came.
 * A score written to the film's own times is laid by `fitLaunchScore`.
 */
export function fitLaunchMusic(
  grid: BeatGrid | null,
  anchor: number,
  bpm = LAUNCH_BPM,
): LaunchMusicFit | null {
  if (!grid || grid.confidence < MIN_BEAT_CONFIDENCE) return null;
  const tempo = bpm / grid.bpm;
  if (Math.abs(tempo - 1) > MAX_TEMPO_CORRECTION) return null;
  const bars = grid.barConfidence >= MIN_BAR_CONFIDENCE;
  const unit = (60 / bpm) * (bars ? 4 : 1);
  const first = (bars ? grid.firstDownbeat : grid.firstBeat) / tempo;
  const trim = (((first - anchor) % unit) + unit) % unit;
  return { tempo, trim, bars };
}

type Points = [time: number, value: number][];

/** An ffmpeg expression in `t`: straight lines through the points, flat outside them. */
function lineExpression(points: Points): string {
  const terms = [points[0]![1].toFixed(3)];
  for (let index = 1; index < points.length; index += 1) {
    const [from, start] = points[index - 1]!;
    const [to, end] = points[index]!;
    if (Math.abs(end - start) < 1e-6) continue;
    terms.push(
      `${(end - start).toFixed(3)}*clip((t-${from.toFixed(3)})/${Math.max(0.01, to - from).toFixed(3)},0,1)`,
    );
  }
  return terms.join("+");
}

/** Where the music turns in the film: the pivot's lift, the convergence's and the closing hit. */
export interface LaunchMusicMarks {
  pivot: number;
  convergence: number;
  logo: number;
}

/**
 * The film's own marks, as cut: the cuts that open the pivot and the
 * convergence (the spoken times on the beat where no cut is near them) and
 * the logo's time. The music's fit, its shape and the made sounds all use
 * these, so the film has one lift and one closing hit.
 */
export function launchMusicMarks(
  scenes: LaunchScene[],
  spans: LaunchSpans,
  seconds: number,
): LaunchMusicMarks {
  const cuts = launchCutTimes(scenes);
  const key = launchKeyScenes(scenes, spans);
  const at = (index: number | null, spoken: number) =>
    index === null ? round(spoken, LAUNCH_BEAT_SECONDS) : cuts[index]!;
  return {
    pivot: at(key.pivot, spans.pivot.start),
    convergence: at(key.convergence, spans.convergence.start),
    logo: launchLogoTime(scenes, seconds),
  };
}

/**
 * How open and how loud the music is through the film: present from the
 * first frame, opening through the build up, cut to almost nothing for the
 * last half beat before the pivot and slammed back wide on it, pulled back
 * for the problem, a short dip and then full from the convergence, and up
 * front on the closing hit.
 */
export function launchMusicShape(
  marks: LaunchMusicMarks,
  spans: LaunchSpans,
  seconds: number,
): { open: Points; level: Points } {
  const pivot = marks.pivot;
  const problem = Math.max(pivot + 0.5, spans.problem.start);
  const convergence = Math.max(problem + 1, marks.convergence);
  const voiceEnd = Math.max(convergence + 0.5, spans.reveal.end);
  const closing = Math.max(
    voiceEnd + 0.05,
    Math.min(seconds - 0.5, marks.logo),
  );
  const build = Math.min(spans.buildUp.start, pivot - 0.6);
  return {
    open: [
      [0, 0.45],
      [Math.max(0.1, build), 0.5],
      [pivot - 0.3, 0.85],
      [pivot, 1],
      [problem, 1],
      [problem + 0.4, 0.55],
      [convergence - 0.1, 0.7],
      [convergence, 1],
    ],
    level: [
      [0, 0.8],
      [pivot - 0.35, 1],
      [pivot - 0.25, 0.06],
      [pivot - 0.03, 0.06],
      [pivot, 1.3],
      [problem, 1.3],
      [problem + 0.4, 0.85],
      [convergence - 0.3, 1],
      [convergence - 0.22, 0.3],
      [convergence - 0.03, 0.3],
      [convergence, 1.3],
      [voiceEnd, 1.3],
      ...(closing - 0.3 > voiceEnd ? ([[closing - 0.3, 1.3]] as Points) : []),
      [closing, 1.7],
    ],
  };
}

const STEREO =
  "aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo";
const END_FADE_SECONDS = 1.2;
/** How far under the voice's loud level the music's sits at level 1, before the voice pushes it down. */
export const MUSIC_UNDER_VOICE_DB = 6;
/** The voice's loud level when it could not be measured. */
const USUAL_VOICE_DB = -20;
const LOUD_WINDOW_SECONDS = 0.4;

/**
 * The loud level of mono samples in dB: the level a tenth of its 0.4 s
 * stretches reach. One number for a voice with pauses in it and for music
 * with a quiet start. Null for silence.
 */
export function loudLevelDb(
  samples: Float32Array,
  sampleRate: number,
): number | null {
  const size = Math.round(LOUD_WINDOW_SECONDS * sampleRate);
  const levels: number[] = [];
  for (let start = 0; start + size <= samples.length; start += size) {
    let sum = 0;
    for (let index = start; index < start + size; index += 1)
      sum += samples[index]! * samples[index]!;
    levels.push(sum / size);
  }
  levels.sort((a, b) => a - b);
  const loud = levels[Math.floor(levels.length * 0.9)] ?? 0;
  return loud > 1e-9 ? 10 * Math.log10(loud) : null;
}

/** What the music is multiplied by so it sits where the mix wants it against this voice. */
export function launchMusicGain(
  musicDb: number | null,
  voiceDb: number | null,
): number {
  if (musicDb === null) return 1;
  const gain =
    10 ** (((voiceDb ?? USUAL_VOICE_DB) - MUSIC_UNDER_VOICE_DB - musicDb) / 20);
  return Math.min(4, Math.max(0.05, gain));
}

/**
 * The film's sound as ffmpeg filter lines that end in `[mix]`: the music
 * laid on the grid, shaped and pushed down a little while the voice speaks,
 * the made sounds over it at their own level. `voice`, `music` and `sounds`
 * name the inputs.
 */
export function launchSoundGraph(input: {
  voice: string;
  music: string;
  sounds: string;
  seconds: number;
  /** How long the music file runs. */
  musicSeconds: number;
  fit: LaunchMusicFit | null;
  shape: { open: Points; level: Points };
  /** From `launchMusicGain`. */
  gain: number;
  /** A score written to the film's length: where it ends short it is not repeated. */
  once?: boolean;
}): string[] {
  const { seconds, fit } = input;
  const laid = !fit
    ? ""
    : fit.trim >= 0
      ? `atrim=start=${fit.trim.toFixed(4)},asetpts=PTS-STARTPTS,`
      : // After atempo the added silence has no timestamps, and atrim would drop it.
        `adelay=${Math.round(-fit.trim * 1000)}:all=1,asetpts=N/SR/TB,`;
  const fitted = fit ? `atempo=${fit.tempo.toFixed(5)},${laid}` : "";
  // Music that ends before the film repeats from a bar line, so its beat holds.
  const left = fit
    ? input.musicSeconds / fit.tempo - fit.trim
    : input.musicSeconds;
  const loop =
    fit && left < seconds
      ? Math.max(
          LAUNCH_BAR_SECONDS,
          Math.floor(left / LAUNCH_BAR_SECONDS) * LAUNCH_BAR_SECONDS,
        )
      : seconds;
  // ffmpeg reads "NaN" as a number and would mix silence.
  if (
    ![...input.shape.open, ...input.shape.level].flat().every(Number.isFinite)
  )
    throw new Error("The music's shape has a time that is not a number");
  const open = lineExpression(input.shape.open);
  const level = lineExpression(input.shape.level);
  const fadeFrom = (seconds - END_FADE_SECONDS).toFixed(3);
  return [
    `[${input.music}]${STEREO},${fitted}${input.once ? "apad" : `aloop=loop=-1:size=${Math.ceil(44100 * loop)}`},atrim=duration=${seconds.toFixed(3)}[m_fit]`,
    "[m_fit]asplit=2[m_low][m_high]",
    `[m_low]lowpass=f=700,volume=volume='1-(${open})':eval=frame[m_under]`,
    `[m_high]volume=volume='${open}':eval=frame[m_over]`,
    // A shallow cut where speech is read keeps the words clear over louder music.
    `[m_under][m_over]amix=inputs=2:duration=first:normalize=0,equalizer=f=2200:t=o:w=1.6:g=-3,volume=volume='${input.gain.toFixed(4)}*(${level})':eval=frame,afade=t=out:st=${fadeFrom}:d=${END_FADE_SECONDS}[score]`,
    `[${input.voice}]asplit=2[dialogue][key]`,
    "[score][key]sidechaincompress=threshold=0.02:ratio=1.8:attack=5:release=120[ducked]",
    `[${input.sounds}]${STEREO},apad,atrim=duration=${seconds.toFixed(3)}[made]`,
    "[ducked][made]amix=inputs=2:duration=first:normalize=0[bed]",
    "[dialogue][bed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]",
  ];
}
