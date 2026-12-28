import { z } from "zod";
import { type BrandMusicMood, brandMusicMood } from "./brand-music";
import type { LaunchSpans } from "./launch-film";
import {
  LAUNCH_BAR_SECONDS,
  LAUNCH_BEAT_SECONDS,
  LAUNCH_BPM,
  type LaunchMusicFit,
  type LaunchMusicMarks,
  launchBriefTone,
} from "./launch-film-music";
import type { BeatGrid } from "./music-beat";

/**
 * A launch film's score: music written to the film's own six parts by a
 * model that follows a section plan. The plan is made when the music is
 * asked for, from where the script's sections are spoken; the director's
 * cuts may still move, so the finished track is measured at the cut and laid
 * with its drop on the cut that opens the pivot.
 */

/** The model that follows a section plan (fal's catalogue id, no `fal-ai/` prefix). */
export const LAUNCH_SCORE_ENDPOINT = "elevenlabs/music/v2.5";
/** fal's list price for a minute of it, read from fal's catalogue on 2026-12-18. */
export const LAUNCH_SCORE_USD_PER_MINUTE = 0.6;

/** The model takes no section shorter than this. */
const MIN_CHUNK_SECONDS = 3;
const OUTRO_SECONDS = 3;
/** Where the logo lands when the plan is made: the director is told this beat. */
const LOGO_BEFORE_END_SECONDS = 2;
/** The drop must hold this long before the music pulls back, so it is heard. */
const MIN_DROP_SECONDS = 3;
/** A track whose drop would have to move further than this to meet the cut is not laid by its own times. */
const MAX_SCORE_SHIFT_SECONDS = 1;

/** Where a film turns, in seconds of the film, as the score was asked for. */
export const launchScoreTimesSchema = z.object({
  /**
   * Where the music starts in the film's time, so whole bars lead to the
   * pivot: at or before the film's first frame, so the hook has music under
   * it. The part before the film is cut off.
   */
  lead: z.number().max(0),
  pivot: z.number(),
  problem: z.number(),
  convergence: z.number(),
  logo: z.number(),
});
export type LaunchScoreTimes = z.infer<typeof launchScoreTimesSchema>;

/**
 * The music a launch film asked for, kept on the film: which model, what the
 * request costs at fal's list price, and for a score the times it was
 * written to.
 */
export const launchMusicSchema = z.object({
  kind: z.enum(["score", "clip"]),
  usd: z.number().min(0),
  times: launchScoreTimesSchema.optional(),
  /** Set when the score was asked for first and this clip replaced it. */
  after: z.enum(["refused", "failed"]).optional(),
});
export type LaunchMusic = z.infer<typeof launchMusicSchema>;

function onBeat(time: number): number {
  return Math.round(time / LAUNCH_BEAT_SECONDS) * LAUNCH_BEAT_SECONDS;
}

/**
 * Where the score turns, from where the script's sections are spoken. Null
 * when a part would be too short for the model to write.
 */
export function launchScoreTimes(
  spans: LaunchSpans,
  seconds: number,
): LaunchScoreTimes | null {
  const pivot = onBeat(spans.pivot.start);
  const convergence = onBeat(spans.convergence.start);
  const logo = seconds - LOGO_BEFORE_END_SECONDS;
  const offBar = pivot % LAUNCH_BAR_SECONDS;
  // A bar earlier when the bars do not start on the first frame: never silence under the hook.
  const lead = offBar > 0 ? offBar - LAUNCH_BAR_SECONDS : 0;
  if (
    ![pivot, convergence, logo].every(Number.isFinite) ||
    pivot < MIN_CHUNK_SECONDS ||
    convergence - pivot < MIN_DROP_SECONDS ||
    logo - convergence < MIN_CHUNK_SECONDS
  )
    return null;
  return {
    lead,
    pivot,
    problem: Math.min(
      convergence,
      Math.max(pivot + MIN_DROP_SECONDS, onBeat(spans.problem.start)),
    ),
    convergence,
    logo,
  };
}

/** The genre each brand mood's score is written in. */
const SCORE_GENRE: Record<BrandMusicMood, string[]> = {
  playful: ["bright bouncy electro-pop", "playful product launch soundtrack"],
  bold: ["hard-hitting electronic launch anthem", "big synth stabs"],
  calm: ["warm confident modern pop", "product film soundtrack"],
  premium: ["sleek confident deep house", "premium product film soundtrack"],
  modern: ["modern tech product launch film soundtrack", "electronic"],
};

interface ScoreSection {
  text: string;
  seconds: number;
  styles: string[];
}

/** The film's parts as the sections of its score, each at least three seconds. */
function scoreSections(times: LaunchScoreTimes): ScoreSection[] {
  const opening = times.pivot - times.lead;
  const intro =
    Math.round(opening / 2 / LAUNCH_BAR_SECONDS) * LAUNCH_BAR_SECONDS;
  const build = [
    "building",
    "claps and hi-hats enter",
    "rising snare roll and riser in the last bar",
    "everything cuts out on the last beat",
  ];
  const sparse = [
    "sparse",
    "filtered synth plucks",
    "soft four-on-the-floor kick pulse",
    "tension, something is coming",
  ];
  const sections: ScoreSection[] =
    intro >= MIN_CHUNK_SECONDS && opening - intro >= MIN_CHUNK_SECONDS
      ? [
          { text: "[Intro]", seconds: intro, styles: sparse },
          { text: "[Build]", seconds: opening - intro, styles: build },
        ]
      : [
          {
            text: "[Build]",
            seconds: opening,
            styles: ["starts sparse", ...build],
          },
        ];
  const drop = [
    "hard drop",
    "full energy",
    "heavy punchy four-on-the-floor kick",
    "driving bass",
    "bright lead synth hook",
  ];
  if (times.convergence - times.problem >= MIN_CHUNK_SECONDS)
    sections.push(
      { text: "[Drop]", seconds: times.problem - times.pivot, styles: drop },
      {
        text: "[Breakdown]",
        seconds: times.convergence - times.problem,
        styles: [
          "pulled back",
          "kick drops out",
          "filtered bass and ticking hi-hats only",
          "uneasy",
          "riser into the next section",
        ],
      },
    );
  else
    sections.push({
      text: "[Drop]",
      seconds: times.convergence - times.pivot,
      styles: drop,
    });
  sections.push(
    {
      text: "[Chorus]",
      seconds: times.logo - times.convergence,
      styles: [
        "full energy, the biggest section",
        "heavy punchy four-on-the-floor kick",
        "driving bass",
        "bright uplifting lead and fast arpeggios",
        "triumphant",
      ],
    },
    {
      text: "[Outro]",
      seconds: OUTRO_SECONDS,
      styles: [
        "one final big hit on the first beat",
        "then it rings out",
        "clean ending",
        "no drums after the hit",
      ],
    },
  );
  return sections;
}

export interface LaunchScoreInput {
  composition_plan: {
    chunks: {
      text: string;
      duration_ms: number;
      positive_styles: string[];
      negative_styles: string[];
    }[];
  };
}

/** What the score model is sent: the film's parts as sections, in the brand's mood. */
export function launchScoreInput(
  times: LaunchScoreTimes,
  tone?: string | null,
): LaunchScoreInput {
  const style = [
    ...SCORE_GENRE[brandMusicMood(tone)],
    `${LAUNCH_BPM} BPM`,
    "steady 4/4",
    "instrumental",
    "great production quality",
  ];
  return {
    composition_plan: {
      chunks: scoreSections(times).map((section, index) => ({
        text: section.text,
        duration_ms: Math.round(section.seconds * 1000),
        // The first section's styles set the whole track's genre.
        positive_styles:
          index === 0 ? [...style, ...section.styles] : section.styles,
        negative_styles: ["vocals", "singing", "ambient", "lo-fi", "piano"],
      })),
    },
  };
}

/** What fal lists for this request: the model is billed by the minute asked for. */
export function launchScoreUsd(input: LaunchScoreInput): number {
  const ms = input.composition_plan.chunks.reduce(
    (sum, chunk) => sum + chunk.duration_ms,
    0,
  );
  return Math.round((ms / 60_000) * LAUNCH_SCORE_USD_PER_MINUTE * 1e4) / 1e4;
}

/**
 * The score request of a launch film, with what is kept on the film about
 * it. Null when the film's parts do not make a plan the model can write.
 */
export function launchScoreRequest(input: {
  brief: string;
  spans: LaunchSpans;
  seconds: number;
}): { input: LaunchScoreInput; music: LaunchMusic } | null {
  const times = launchScoreTimes(input.spans, input.seconds);
  if (!times) return null;
  const request = launchScoreInput(times, launchBriefTone(input.brief));
  return {
    input: request,
    music: { kind: "score", usd: launchScoreUsd(request), times },
  };
}

/** The level in dB of any stretch of the samples, or null where there is too little of it. */
function levelMeter(samples: Float32Array, sampleRate: number) {
  const energy = new Float64Array(samples.length + 1);
  for (let index = 0; index < samples.length; index += 1)
    energy[index + 1] = energy[index]! + samples[index]! * samples[index]!;
  return (from: number, to: number): number | null => {
    const start = Math.max(0, Math.round(from * sampleRate));
    const end = Math.min(samples.length, Math.round(to * sampleRate));
    if (end - start < sampleRate / 20) return null;
    return (
      10 * Math.log10((energy[end]! - energy[start]!) / (end - start) + 1e-12)
    );
  };
}

function gap(high: number | null, low: number | null): number | null {
  return high === null || low === null ? null : high - low;
}

/** The model's sections do not fall exactly where they were asked: the drop is looked for this far either side. */
const DROP_REACH_SECONDS = 0.75;
const DROP_STEP_SECONDS = 0.02;

/** The second after the pivot must sit at least this far over the beat before it. */
export const SCORE_MIN_DROP_DB = 4;
/** And at least this far over the build, so a dip alone is no drop. */
export const SCORE_MIN_RISE_DB = 2;
/**
 * The opening may be at most this much louder than the full last part. The
 * model's openings come out near the level of its full sections even when a
 * sparse one is asked for (the track picked by ear measured 0.3 dB under),
 * and the mix holds the opening down itself, so only an opening that is
 * clearly the loudest part fails.
 */
export const SCORE_MIN_INTRO_DB = -1.5;

export interface LaunchScoreCheck {
  /** The track turns where the film does. */
  followed: boolean;
  /**
   * Where the track's drop is, in seconds of the track: the sharpest rise
   * near where the pivot was asked for. Null when the track ends before it.
   */
  dropAt: number | null;
  /**
   * How far the beat before the drop falls under the two seconds before
   * it: the track's own cut-out. Recorded, not required.
   */
  dipDb: number | null;
  /** How far the second after the drop rises over the beat before it. */
  dropDb: number | null;
  /** How far the second after the drop rises over the two seconds before it. */
  riseDb: number | null;
  /** How far the opening sits under the full last part. */
  introDb: number | null;
}

/**
 * Whether a finished score turns where its plan asked: near the pivot it
 * rises, over the beat before and over the build, and its opening is not
 * louder than its full last part. Measured on the track's own samples, so it
 * costs no model call. The model's sections fall up to a few tenths of a
 * second off the times asked, so the drop is found, not assumed. The cut-out
 * on the beat before the drop is measured too but not required: the mix
 * makes that silence itself (`launchMusicShape`), and of the lab's tracks
 * that dropped near the pivot half had none. A track that fails is still
 * used, laid like any clip.
 */
export function launchScoreCheck(
  samples: Float32Array,
  sampleRate: number,
  times: LaunchScoreTimes,
): LaunchScoreCheck {
  const asked = times.pivot - times.lead;
  const convergence = times.convergence - times.lead;
  const logo = times.logo - times.lead;
  const level = levelMeter(samples, sampleRate);
  let dropAt: number | null = null;
  let sharpest = Number.NEGATIVE_INFINITY;
  for (
    let at = asked - DROP_REACH_SECONDS;
    at <= asked + DROP_REACH_SECONDS + 1e-9;
    at += DROP_STEP_SECONDS
  ) {
    const rise = gap(level(at, at + 1), level(at - 0.5, at));
    if (rise !== null && rise > sharpest) {
      sharpest = rise;
      dropAt = at;
    }
  }
  if (dropAt === null)
    return {
      followed: false,
      dropAt,
      dipDb: null,
      dropDb: null,
      riseDb: null,
      introDb: null,
    };
  const cut = level(dropAt - 0.4, dropAt - 0.05);
  const before = level(Math.max(0, dropAt - 2.5), dropAt - 0.6);
  const after = level(dropAt + 0.05, dropAt + 1.5);
  const dipDb = gap(before, cut);
  const dropDb = gap(after, cut);
  const riseDb = gap(after, before);
  const introDb = gap(
    level(convergence, Math.min(logo, convergence + 6)),
    level(0, Math.min(4, asked / 2)),
  );
  return {
    followed:
      dropDb !== null &&
      riseDb !== null &&
      introDb !== null &&
      dropDb >= SCORE_MIN_DROP_DB &&
      riseDb >= SCORE_MIN_RISE_DB &&
      introDb >= SCORE_MIN_INTRO_DB,
    dropAt: Math.round(dropAt * 1000) / 1000,
    dipDb,
    dropDb,
    riseDb,
    introDb,
  };
}

const MAX_SCORE_TEMPO_CORRECTION = 0.04;
const MIN_SCORE_BEAT_CONFIDENCE = 0.6;
/**
 * The least beat confidence whose phase moves a score laid as written. A
 * score's beat measures low while its sections change, so this is well
 * under what fitting a clip asks; below it the beat is noise and moves nothing.
 */
const MIN_SCORE_PHASE_CONFIDENCE = 0.3;

/**
 * How far a score is moved so the pivot it was written to falls on the
 * film's pivot cut (`anchor`): a whole number of beats, as both are on the
 * beat. Zero with no such cut, or when the cut is too far from where the
 * score was written to.
 */
export function launchScoreShift(
  times: LaunchScoreTimes,
  anchor: number | null,
): number {
  if (anchor === null) return 0;
  const shift = anchor - times.pivot;
  return Math.abs(shift) <= MAX_SCORE_SHIFT_SECONDS ? shift : 0;
}

/** Where a score moved by `shift` turns in the film, for the mix's shape. */
export function launchScoreMarks(
  times: LaunchScoreTimes,
  shift: number,
): LaunchMusicMarks {
  return {
    pivot: times.pivot + shift,
    convergence: times.convergence + shift,
    logo: times.logo + shift,
  };
}

/**
 * How a score whose drop was not found is laid: as it was written, starting
 * `lead` into the film and moved by `shift` (`launchScoreShift`), then at
 * most a quarter beat so the beat measured nearest its start falls on the
 * film's grid. The model's tempo holds while its sections change, so the
 * phase is used whenever the tempo is near the asked one and the beat is
 * more than noise.
 */
export function layScoreAsWritten(
  grid: BeatGrid | null,
  times: LaunchScoreTimes,
  shift = 0,
): LaunchMusicFit {
  const near =
    grid !== null &&
    grid.confidence >= MIN_SCORE_PHASE_CONFIDENCE &&
    Math.abs(LAUNCH_BPM / grid.bpm - 1) <= MAX_SCORE_TEMPO_CORRECTION;
  const half = LAUNCH_BEAT_SECONDS / 2;
  const phase = near
    ? ((((grid.firstBeat + half) % LAUNCH_BEAT_SECONDS) + LAUNCH_BEAT_SECONDS) %
        LAUNCH_BEAT_SECONDS) -
      half
    : 0;
  return { tempo: 1, trim: phase - times.lead - shift, bars: false };
}

/**
 * How a score that followed its plan is laid: by its own times, moved so its
 * drop (`dropAt`, from the check) falls on `anchor`, the cut that opens the
 * pivot. With a steady beat the beat nearest the drop goes on the cut, so
 * every beat is on the film's grid. Null when that would move the track too
 * far from where it was written to; it is then laid like any clip.
 */
export function fitLaunchScore(
  grid: BeatGrid | null,
  times: LaunchScoreTimes,
  dropAt: number,
  anchor: number,
): LaunchMusicFit | null {
  const correction = grid ? LAUNCH_BPM / grid.bpm : 1;
  const steady =
    grid !== null &&
    grid.confidence >= MIN_SCORE_BEAT_CONFIDENCE &&
    Math.abs(correction - 1) <= MAX_SCORE_TEMPO_CORRECTION;
  const tempo = steady ? correction : 1;
  const drop = steady
    ? grid.firstBeat +
      Math.round((dropAt - grid.firstBeat) / grid.beatSeconds) *
        grid.beatSeconds
    : dropAt;
  const trim = drop / tempo - anchor;
  // Laid as it was written, the track starts `lead` into the film.
  if (
    !Number.isFinite(trim) ||
    Math.abs(trim + times.lead) > MAX_SCORE_SHIFT_SECONDS
  )
    return null;
  return { tempo, trim, bars: false };
}
