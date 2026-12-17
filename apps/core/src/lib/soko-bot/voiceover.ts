import { TALKING_VIDEO_PRICE } from "@sokosumi/utils";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { downloadMedia } from "@/lib/image-studio/fal-client";

/** ElevenLabs' expressive model on fal: delivery steered by audio tags. */
export const VOICEOVER_MODEL = "elevenlabs/tts/eleven-v4";
/** fal's price for it, per 1,000 characters (November 2026). */
const USD_PER_1000_CHARACTERS = TALKING_VIDEO_PRICE.voicePer1000CharactersUsd;
const DEFAULT_VOICE = "Brian";
const SPEAK_TIMEOUT_MS = 120_000;
/** A 5,000-character mp3 at 128 kbps is about 5 MB. */
const MAX_AUDIO_BYTES = 25_000_000;

/** fal types `timestamps` as untyped items: read what each one has. */
const responseSchema = z.object({
  audio: z.object({ url: z.string().url() }),
  timestamps: z.array(z.unknown()).nullish(),
});

const timingSchema = z.object({
  text: z.string().optional(),
  word: z.string().optional(),
  character: z.string().optional(),
  start: z.number().optional(),
  start_time: z.number().optional(),
  end: z.number().optional(),
  end_time: z.number().optional(),
});

/** fal's ElevenLabs answer: chunks of characters with their times beside them. */
const chunkSchema = z.object({
  characters: z.array(z.string()),
  character_start_times_seconds: z.array(z.number()),
  character_end_times_seconds: z.array(z.number()),
});

interface Timing {
  text: string;
  start: number;
  end: number;
}

/** The timings in one item, or none for a shape we don't know. */
function readTimings(raw: unknown): Timing[] {
  const chunk = chunkSchema.safeParse(raw);
  if (chunk.success) {
    const starts = chunk.data.character_start_times_seconds;
    const ends = chunk.data.character_end_times_seconds;
    return chunk.data.characters.flatMap((text, index) => {
      const start = starts[index];
      const end = ends[index];
      return start === undefined || end === undefined
        ? []
        : [{ text, start, end }];
    });
  }
  const parsed = timingSchema.safeParse(raw);
  if (!parsed.success) return [];
  const { text, word, character, start, start_time, end, end_time } =
    parsed.data;
  const begins = start ?? start_time;
  const ends = end ?? end_time;
  if (begins === undefined || ends === undefined) return [];
  return [{ text: text ?? word ?? character ?? "", start: begins, end: ends }];
}

/** Answers fal gives before any model runs, so nothing is charged. */
const UNBILLED_STATUSES = new Set([401, 403, 429]);

/** The voice service said no, so nothing was made or charged. */
export class VoiceoverRefusedError extends Error {}

export interface VoiceoverWordTiming {
  word: string;
  start: number;
  end: number;
}

export interface VoiceoverSentenceTiming {
  start: number;
  end: number;
  text: string;
}

export interface Voiceover {
  bytes: Uint8Array;
  costUsd: number;
  durationSeconds: number | null;
  /** When each sentence starts and ends, for timing scenes and lip-synced cuts to the narration. */
  sentences: VoiceoverSentenceTiming[];
  /** Word-level start/end timestamps in seconds for synced Reel captions. */
  words: VoiceoverWordTiming[];
}

export function voiceoverCostUsd(text: string): number {
  return (text.length / 1000) * USD_PER_1000_CHARACTERS;
}

/** Speaks `text` and returns the mp3 with its timing. */
export async function speakVoiceover(input: {
  text: string;
  voice?: string;
  languageCode?: string;
  signal?: AbortSignal;
}): Promise<Voiceover> {
  const key = getEnv().FAL_KEY;
  if (!key) throw new VoiceoverRefusedError("Voice-overs are not configured");
  const response = await fetch(`https://fal.run/${VOICEOVER_MODEL}`, {
    method: "POST",
    headers: {
      authorization: `Key ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      text: input.text,
      voice: input.voice ?? DEFAULT_VOICE,
      ...(input.languageCode ? { language_code: input.languageCode } : {}),
      output_format: "mp3_44100_128",
      timestamps: true,
    }),
    signal: input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(SPEAK_TIMEOUT_MS)])
      : AbortSignal.timeout(SPEAK_TIMEOUT_MS),
  });
  if (!response.ok) {
    // fal's error says what was wrong with the request (a voice, the text).
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    const message = `The voice service answered ${response.status}${detail ? `: ${detail}` : ""}`;
    // A 422 may still be billed; server errors and turned-away calls are not.
    throw UNBILLED_STATUSES.has(response.status) || response.status >= 500
      ? new VoiceoverRefusedError(message)
      : new Error(message);
  }
  const parsed = responseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("The voice service sent no audio");
  const { bytes } = await downloadMedia(
    parsed.data.audio.url,
    MAX_AUDIO_BYTES,
    "audio/mpeg",
  );
  const timings = (parsed.data.timestamps ?? []).flatMap(readTimings);
  return {
    bytes,
    costUsd: voiceoverCostUsd(input.text),
    durationSeconds:
      timings.length > 0 ? round(timings.at(-1)?.end ?? 0) : null,
    sentences: sentenceStarts(timings),
    words: wordStarts(timings),
  };
}

/**
 * Groups character or word timings into clean word-level start/end spans for
 * synced short-video captions.
 */
export function wordStarts(timings: readonly Timing[]): VoiceoverWordTiming[] {
  if (timings.length === 0) return [];
  const byCharacter = timings.every((timing) => timing.text.length <= 1);
  if (!byCharacter) {
    return timings
      .map((t) => ({
        word: t.text.trim(),
        start: round(t.start),
        end: round(t.end),
      }))
      .filter((w) => w.word.length > 0);
  }
  const words: VoiceoverWordTiming[] = [];
  let buf = "";
  let start: number | null = null;
  let end = 0;
  const flush = () => {
    const clean = buf.trim();
    if (clean && start !== null) {
      words.push({ word: clean, start: round(start), end: round(end) });
    }
    buf = "";
    start = null;
  };
  for (const t of timings) {
    if (/^\s+$/.test(t.text)) {
      flush();
      continue;
    }
    if (start === null) start = t.start;
    end = t.end;
    buf += t.text;
  }
  flush();
  return words;
}

/**
 * Groups timings into sentences, each with the time it starts and ends. The
 * model times words or single characters; both read the same way here.
 */
export function sentenceStarts(
  timings: readonly { text: string; start: number; end?: number }[],
): VoiceoverSentenceTiming[] {
  const byCharacter = timings.every((timing) => timing.text.length <= 1);
  const sentences: VoiceoverSentenceTiming[] = [];
  let start: number | null = null;
  let end = 0;
  let text = "";
  const close = () => {
    if (start !== null && text.trim())
      sentences.push({
        start: round(start),
        end: round(Math.max(start, end)),
        text: text.trim(),
      });
    start = null;
    end = 0;
    text = "";
  };
  for (const timing of timings) {
    if (!timing.text.trim() && start === null) continue;
    start ??= timing.start;
    if (timing.text.trim()) {
      end = timing.end ?? timing.start;
    }
    text += byCharacter ? timing.text : `${timing.text} `;
    if (/[.!?]["')\]]*$/.test(timing.text.trim())) close();
  }
  close();
  return sentences;
}

function round(seconds: number): number {
  return Math.round(seconds * 100) / 100;
}
