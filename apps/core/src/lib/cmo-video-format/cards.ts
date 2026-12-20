import type { z } from "@hono/zod-openapi";
import { generateText, Output } from "ai";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import {
  cmoVideoFormatCardSchema,
  cmoVideoSoundCardSchema,
} from "@/schemas/admin-cmo-video-format.schema";

export const VIDEO_FORMAT_MODEL = "google/gemini-3.8-flash";
const CARD_TIMEOUT_MS = 120_000;

export type VideoFormatCard = z.infer<typeof cmoVideoFormatCardSchema>;
export type VideoSoundCard = z.infer<typeof cmoVideoSoundCardSchema>;

function formatPrompt(cutTimes: readonly number[], durationSec: number) {
  return `Watch this short brand video and write its FORMAT as a card another designer could follow for a different brand: every beat with its start, duration, kind of picture, what moves and how, and any text on screen. Describe the constants that hold the edit together (for example a logo fixed in the centre), the palette logic, the typography and the sound. A cut detector found hard cuts at these seconds: ${cutTimes.join(", ") || "none"} (film length ${durationSec}s). Use them: one beat per cut, so the card has ${cutTimes.length + 1} beats. Never name the reference video's brand or product: call it "the brand", so the card fits any brand.`;
}

const SOUND_PROMPT =
  "Listen to this short brand video's sound and describe it so a composer can write NEW music with the same feel, energy curve and structure (never the same melody). Give its tempo, its genre words, and its sections back to back from 0 to the end with exact start and end seconds: what plays in each (instruments, hits, glitches, risers, drops, silences) and short style words for each. Note where hits land on picture cuts.";

function videoRequest() {
  return sokoBotModelRequest({
    role: "judge",
    model: VIDEO_FORMAT_MODEL,
    purpose: "cmo",
  });
}

export async function writeFormatCard(input: {
  mp4: Buffer;
  cutTimes: readonly number[];
  durationSec: number;
}): Promise<VideoFormatCard> {
  const result = await generateText({
    ...videoRequest(),
    telemetry: { functionId: "cmo-video-format-card" },
    output: Output.object({ schema: cmoVideoFormatCardSchema }),
    abortSignal: AbortSignal.timeout(CARD_TIMEOUT_MS),
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: formatPrompt(input.cutTimes, input.durationSec),
          },
          { type: "file", data: input.mp4, mediaType: "video/mp4" },
        ],
      },
    ],
  });
  return result.output;
}

export async function writeSoundCard(mp4: Buffer): Promise<VideoSoundCard> {
  const result = await generateText({
    ...videoRequest(),
    telemetry: { functionId: "cmo-video-format-sound-card" },
    output: Output.object({ schema: cmoVideoSoundCardSchema }),
    abortSignal: AbortSignal.timeout(CARD_TIMEOUT_MS),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: SOUND_PROMPT },
          { type: "file", data: mp4, mediaType: "video/mp4" },
        ],
      },
    ],
  });
  return result.output;
}
