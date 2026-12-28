import { z } from "zod";

import { getEnv } from "@/config/env";

import { TALKING_VIDEO_WORDS_ENDPOINT } from "./talking-video";
import type { SpokenWord } from "./talking-video-edit";

const TIMEOUT_MS = 60_000;

const responseSchema = z.object({
  words: z.array(
    z.object({
      text: z.string(),
      type: z.string(),
      start: z.number().nullish(),
      end: z.number().nullish(),
    }),
  ),
});

/** Bracketed audio tags such as `[excited]` steer the voice and are not spoken. */
function scriptWords(script: string): string[] {
  return script
    .replace(/\[[^\]]*\]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function wordKey(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, "");
}

/**
 * The transcript's timings with the script's own spelling, when both have the
 * same words: a transcript can mishear a brand name the script writes right.
 */
export function withScriptSpelling(
  heard: readonly SpokenWord[],
  script: string,
): SpokenWord[] {
  const matched: SpokenWord[] = [];
  let index = 0;
  for (const text of scriptWords(script)) {
    const first = heard[index++];
    if (!first) return [...heard];
    const expected = wordKey(text);
    let actual = wordKey(first.text);
    let end = first.end;
    while (actual.length < expected.length) {
      const part = heard[index++];
      // Never collapse a pause or a whole unspaced sentence into one cue.
      if (!part || part.start - end > 0.3 || part.end - first.start > 1.4)
        return [...heard];
      actual += wordKey(part.text);
      end = part.end;
    }
    if (actual !== expected) return [...heard];
    matched.push({ text, start: first.start, end });
  }
  return index === heard.length ? matched : [...heard];
}

/**
 * When each word of a voice is spoken, from a transcript of it. Empty when
 * the words cannot be timed: the video is then captioned by the provider.
 */
export async function timeSpokenWords(input: {
  audioUrl: string;
  script: string;
  languageCode: string;
}): Promise<SpokenWord[]> {
  const key = getEnv().FAL_KEY;
  if (!key) return [];
  try {
    const response = await fetch(
      `https://fal.run/${TALKING_VIDEO_WORDS_ENDPOINT}`,
      {
        method: "POST",
        headers: {
          authorization: `Key ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          audio_url: input.audioUrl,
          language_code: input.languageCode,
          tag_audio_events: false,
          diarize: false,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!response.ok) return [];
    const transcript = responseSchema
      .parse(await response.json())
      .words.filter(({ type, text }) => type === "word" && text.trim());
    const heard: SpokenWord[] = [];
    for (const [index, word] of transcript.entries()) {
      const previous = heard.at(-1);
      const start = word.start ?? previous?.end ?? 0;
      const end = word.end ?? transcript[index + 1]?.start;
      if (start < 0 || end == null || end <= start) return [];
      if (previous) {
        if (start <= previous.start) return [];
        previous.end = Math.min(previous.end, start);
      }
      heard.push({ text: word.text.trim(), start, end });
    }
    return withScriptSpelling(heard, input.script);
  } catch {
    return [];
  }
}
