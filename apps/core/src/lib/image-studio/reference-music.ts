import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_REFERENCE_SECONDS,
  MAX_REFERENCE_SHOTS,
  type VideoDirection,
} from "@/lib/cmo-video-format/direction";
import { runFfmpeg } from "@/lib/ffmpeg";
import { withJobTempDir } from "@/lib/temp-space";
import type { AdminCmoVideoFormat } from "@/schemas/admin-cmo-video-format.schema";
import type { BrandMusicMood } from "./brand-music";
import {
  fitLaunchMusic,
  type LaunchSound,
  launchSoundTrack,
  SOUND_SAMPLE_RATE,
  wavBytes,
} from "./launch-film-music";
import { beatGrid, decodeForBeats } from "./music-beat";

export interface MusicReference {
  id: string;
  durationSec: number;
  cutTimes: number[];
  soundCard: AdminCmoVideoFormat["soundCard"];
  accents: VideoDirection["accents"];
}

const FIT_STEP_MS = 5_000;
export const MUSIC_FIT_BUDGET_MS = 2 * FIT_STEP_MS;

function description(text: string, limit: number): string {
  return text
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/["“][^"”]*["”]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function level(style: string): number {
  if (/\b(silence|silent|no music|voice only)\b/i.test(style)) return 0;
  if (/\b(soft|gentle|minimal|quiet|sparse)\b/i.test(style)) return 0.65;
  if (/\b(drop|impact|climax|peak)\b/i.test(style)) return 1.15;
  return 1;
}

function soundKind(cue: string, gain: number): LaunchSound["kind"] {
  if (/\b(riser|swell|crescendo|build)\b/i.test(cue)) return "riser";
  if (/\b(swoosh|whoosh|sweep|swish)\b/i.test(cue)) return "whoosh";
  if (/\b(tick|click|tap|snap|glitch|soft|light)\b/i.test(cue) || gain < 1)
    return "tick";
  if (/\b(impact|slam|boom|drop)\b/i.test(cue)) return "impact";
  return "hit";
}

export function referenceMusicPlan(
  reference: MusicReference,
  mood: BrandMusicMood,
) {
  const { soundCard: card, durationSec } = reference;
  if (!card || !(durationSec > 0 && durationSec <= MAX_REFERENCE_SECONDS))
    return null;
  const bpm =
    card.bpm >= 50 && card.bpm <= 220 ? Math.round(card.bpm) : undefined;
  const sections = card.sections
    .filter(
      ({ startSec, endSec }) =>
        startSec >= 0 && startSec < durationSec && endSec > startSec,
    )
    .slice(0, MAX_REFERENCE_SHOTS)
    .map(({ startSec, endSec, styles, text }) => ({
      start: startSec,
      end: Math.min(durationSec, endSec),
      gain: level(styles.join(", ") || text),
      style: description(styles.join(", "), 48),
      notes: description(text, 80),
    }));
  const silent =
    (sections.length > 0 && sections.every(({ gain }) => gain === 0)) ||
    (!bpm && !reference.accents.length && level(card.summary) === 0);
  const score = sections
    .map(
      ({ start, end, style, notes }) =>
        `${start.toFixed(2)}-${end.toFixed(2)}s ${style} ${notes}`,
    )
    .join(". ");
  const prompt = [
    bpm ? `Exactly ${bpm} BPM, steady pulse.` : "",
    `Write an original ${mood} instrumental with a new melody and arrangement. Leave room for narration. No vocals or samples.`,
    description(card.genre.join(", "), 100),
    description(card.summary, 180),
    score,
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 1000);
  const key = createHash("sha256")
    .update(JSON.stringify([reference.id, prompt]))
    .digest("hex")
    .slice(0, 24);
  const cuts = reference.cutTimes.filter((at) => at > 0 && at < durationSec);
  const accents = reference.accents
    .filter(({ atSec }) => atSec >= 0 && atSec < durationSec)
    .sort((a, b) => a.atSec - b.atSec);
  const sounds: LaunchSound[] = [];
  for (const { atSec, cue } of accents) {
    const at = cuts.find((cut) => Math.abs(cut - atSec) <= 0.05) ?? atSec;
    const gain =
      sections.find(({ start, end }) => at >= start && at < end)?.gain ?? 1;
    if (gain === 0) continue;
    const kind = soundKind(cue, gain);
    if (sounds.some((other) => other.kind === kind && at - other.at < 0.3))
      continue;
    sounds.push({ at, kind });
  }
  const anchor =
    sounds.find(({ kind }) => kind === "hit" || kind === "impact")?.at ??
    cuts[0] ??
    0;
  return { key, prompt, bpm, anchor, durationSec, sounds, sections, silent };
}

/** Fit the cached original to this edit. The reference audio is never an input. */
export async function fitReferenceMusic(
  audio: Buffer,
  plan: NonNullable<ReturnType<typeof referenceMusicPlan>>,
  signal?: AbortSignal,
): Promise<Buffer> {
  const { bpm, durationSec, sounds, sections } = plan;
  const samples = await decodeForBeats(audio, FIT_STEP_MS);
  if (signal?.aborted) return audio;
  const grid = beatGrid(samples, bpm);
  const fit = fitLaunchMusic(grid, plan.anchor, bpm ?? grid?.bpm);
  if (!fit && !sounds.length && sections.every(({ gain }) => gain === 1))
    return audio;
  const filters = [
    `aresample=${SOUND_SAMPLE_RATE}`,
    "aformat=channel_layouts=stereo",
  ];
  if (fit) {
    filters.push(
      `atempo=${fit.tempo.toFixed(5)}`,
      `atrim=start=${fit.trim.toFixed(4)}`,
      "asetpts=PTS-STARTPTS",
    );
  }
  filters.push(
    `aloop=loop=-1:size=${Math.ceil(SOUND_SAMPLE_RATE * durationSec)}`,
    `atrim=duration=${durationSec.toFixed(3)}`,
  );
  const mix = [
    "amix=inputs=2:duration=first:normalize=0",
    "asetnsamples=n=441:p=0",
  ];
  for (const { start, end, gain } of sections) {
    if (gain !== 1)
      mix.push(
        `volume=${gain}:enable='gte(t,${start.toFixed(3)})*lt(t,${end.toFixed(3)})'`,
      );
  }
  mix.push("alimiter=limit=0.95:level=disabled:latency=1");
  return withJobTempDir("reference-music", async (cwd) => {
    await writeFile(join(cwd, "music.wav"), audio);
    await writeFile(
      join(cwd, "cues.wav"),
      wavBytes(launchSoundTrack(sounds, durationSec)),
    );
    await runFfmpeg(
      [
        "-i",
        "music.wav",
        "-i",
        "cues.wav",
        "-filter_complex",
        `[0:a]${filters.join(",")}[bed];[bed][1:a]${mix.join(",")}[out]`,
        "-map",
        "[out]",
        "fitted.wav",
      ],
      { cwd, timeoutMs: FIT_STEP_MS },
    );
    return readFile(join(cwd, "fitted.wav"));
  });
}
