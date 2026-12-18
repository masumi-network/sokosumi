/**
 * Music lab: makes the music the videos use, with the prompts production
 * uses, and measures its beat. Nothing is stored but files in MUSIC_OUT.
 *
 *   MUSIC_OUT=<folder> MUSIC_LAUNCH="<music direction>" pnpm cmo:music-lab
 *
 * MUSIC_OUT     output folder (required)
 * MUSIC_LAUNCH  a launch film's music direction: one clip at the launch tempo
 * MUSIC_BEDS    a brand's voice: the old fixed Reel bed and the brand's first
 *               two beds, to compare
 * MUSIC_PROBE   comma separated audio files: only measure their beat
 *
 * Each clip made costs the music price (TALKING_VIDEO_PRICE.musicUsd).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { TALKING_VIDEO_PRICE } from "@sokosumi/utils";
import { it } from "vitest";
import {
  brandMusicMood,
  brandMusicPrompt,
} from "@/lib/image-studio/brand-music";
import {
  downloadMedia,
  fetchQueueResult,
  fetchQueueStatus,
  submitToQueue,
} from "@/lib/image-studio/fal-client";
import {
  LAUNCH_BPM,
  launchMusicPrompt,
} from "@/lib/image-studio/launch-film-music";
import { type BeatGrid, musicBeatGrid } from "@/lib/image-studio/music-beat";
import {
  buildTalkingVideoMusicInput,
  TALKING_VIDEO_MUSIC_ENDPOINT,
} from "@/lib/image-studio/talking-video";

const out = process.env.MUSIC_OUT ?? "";

async function make(prompt: string): Promise<Uint8Array> {
  const submitted = await submitToQueue({
    model: TALKING_VIDEO_MUSIC_ENDPOINT,
    input: { ...buildTalkingVideoMusicInput(), prompt },
    webhookUrl: null,
  });
  if (submitted.kind !== "queued")
    throw new Error(`Music was not accepted: ${JSON.stringify(submitted)}`);
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await sleep(3000);
    const status = await fetchQueueStatus({
      model: TALKING_VIDEO_MUSIC_ENDPOINT,
      requestId: submitted.requestId,
    });
    if (status.kind === "error" || status.kind === "not_found")
      throw new Error(`Music failed: ${JSON.stringify(status)}`);
    if (status.kind !== "completed") continue;
    const result = await fetchQueueResult({
      model: TALKING_VIDEO_MUSIC_ENDPOINT,
      requestId: submitted.requestId,
    });
    if (result.kind === "media" && result.media[0])
      return (
        await downloadMedia(result.media[0].url, 25 * 1024 * 1024, "audio/wav")
      ).bytes;
    if (result.kind === "error") throw new Error(result.message);
  }
  throw new Error("Music did not arrive in three minutes");
}

function describe(grid: BeatGrid | null): string {
  return grid
    ? `${grid.bpm.toFixed(2)} bpm, first beat ${grid.firstBeat.toFixed(3)}s, first bar ${grid.firstDownbeat.toFixed(3)}s, beat confidence ${grid.confidence.toFixed(2)}, bar confidence ${grid.barConfidence.toFixed(2)}`
    : "no beat found";
}

it.skipIf(!out)("music lab", { timeout: 900_000 }, async () => {
  mkdirSync(out, { recursive: true });
  const lines: string[] = [];
  const note = (line: string) => {
    lines.push(line);
    console.log(line);
    writeFileSync(join(out, "music-lab.txt"), lines.join("\n"));
  };
  let made = 0;
  const clip = async (name: string, prompt: string, expectedBpm?: number) => {
    const bytes = await make(prompt);
    made += 1;
    writeFileSync(join(out, name), bytes);
    note(`${name}\n  prompt: ${prompt}`);
    note(`  free: ${describe(await musicBeatGrid(bytes))}`);
    if (expectedBpm)
      note(
        `  near ${expectedBpm}: ${describe(await musicBeatGrid(bytes, expectedBpm))}`,
      );
  };

  for (const file of (process.env.MUSIC_PROBE ?? "")
    .split(",")
    .filter(Boolean)) {
    const bytes = readFileSync(file);
    note(file);
    note(`  free: ${describe(await musicBeatGrid(bytes))}`);
    note(
      `  near ${LAUNCH_BPM}: ${describe(await musicBeatGrid(bytes, LAUNCH_BPM))}`,
    );
  }
  if (process.env.MUSIC_LAUNCH)
    await clip(
      "launch-music.wav",
      launchMusicPrompt(process.env.MUSIC_LAUNCH),
      LAUNCH_BPM,
    );
  if (process.env.MUSIC_BEDS) {
    const mood = brandMusicMood(process.env.MUSIC_BEDS);
    note(`brand voice: ${process.env.MUSIC_BEDS}\nmood: ${mood}`);
    await clip(
      "bed-old-fixed.wav",
      String(buildTalkingVideoMusicInput().prompt),
    );
    for (const slot of [0, 1])
      await clip(`bed-${mood}-${slot}.wav`, brandMusicPrompt(mood, slot));
  }
  note(
    `made ${made} clips: $${(made * TALKING_VIDEO_PRICE.musicUsd).toFixed(2)}`,
  );
});
