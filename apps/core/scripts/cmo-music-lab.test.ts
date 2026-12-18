/**
 * Music lab: makes the music the videos use, with the prompts production
 * uses, and measures its beat and its drive. Nothing is stored but files in
 * MUSIC_OUT.
 *
 *   MUSIC_OUT=<folder> MUSIC_LAUNCH="<brand tone>" pnpm cmo:music-lab
 *
 * MUSIC_OUT     output folder (required)
 * MUSIC_LAUNCH  a brand's tone ("-" for none): launch film music as
 *               production asks for it, one clip for each seed
 * MUSIC_SEEDS   comma separated seeds for MUSIC_LAUNCH; default: one clip,
 *               no seed
 * MUSIC_PACE    "driving" or "steady"; default: what the tone gives
 * MUSIC_FILM    a finished launch film run folder (plan.json, state.json):
 *               music written to that film's own times, for a re-cut with
 *               FILM_MUSIC_ARRANGED=1
 * MUSIC_ARRANGED  with MUSIC_FILM: how many takes a model that follows a
 *               section plan makes (MUSIC_ARRANGED_MODEL, default
 *               elevenlabs/music/v2.5, dearer than production's model)
 * MUSIC_LAYERS  with MUSIC_FILM, set to 1: a drum clip and a melodic clip
 *               from production's model, arranged over the film in code
 * MUSIC_BEDS    a brand's voice: the old fixed Reel bed and the brand's first
 *               two beds, to compare
 * MUSIC_PROBE   comma separated audio files: only measure them
 *
 * Production's model costs the music price (TALKING_VIDEO_PRICE.musicUsd) a
 * clip; the arranged model is billed by the minute. A clip of production's
 * model that is already in MUSIC_OUT is measured again, not made again.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  type LaunchPlan,
  type LaunchScene,
  launchSectionSpans,
} from "@/lib/image-studio/launch-film";
import {
  LAUNCH_BAR_SECONDS,
  LAUNCH_BEAT_SECONDS,
  LAUNCH_BPM,
  type LaunchMusicPace,
  launchCutTimes,
  launchKeyScenes,
  launchLogoTime,
  launchMusicInput,
  loudLevelDb,
} from "@/lib/image-studio/launch-film-music";
import {
  BEAT_SAMPLE_RATE,
  type BeatGrid,
  beatGrid,
  decodeForBeats,
  musicDrive,
} from "@/lib/image-studio/music-beat";
import {
  buildTalkingVideoMusicInput,
  TALKING_VIDEO_MUSIC_ENDPOINT,
} from "@/lib/image-studio/talking-video";

const out = process.env.MUSIC_OUT ?? "";
const ARRANGED_MODEL =
  process.env.MUSIC_ARRANGED_MODEL ?? "elevenlabs/music/v2.5";
/** What fal bills the arranged model for a minute of music. */
const ARRANGED_USD_PER_MINUTE = 0.6;
const ffmpeg = () => process.env.FFMPEG_PATH ?? "ffmpeg";

async function make(
  model: string,
  input: Record<string, unknown>,
): Promise<Uint8Array> {
  const submitted = await submitToQueue({ model, input, webhookUrl: null });
  if (submitted.kind !== "queued")
    throw new Error(`Music was not accepted: ${JSON.stringify(submitted)}`);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await sleep(3000);
    const status = await fetchQueueStatus({
      model,
      requestId: submitted.requestId,
    });
    if (status.kind === "error" || status.kind === "not_found")
      throw new Error(`Music failed: ${JSON.stringify(status)}`);
    if (status.kind !== "completed") continue;
    const result = await fetchQueueResult({
      model,
      requestId: submitted.requestId,
    });
    if (result.kind === "media" && result.media[0])
      return (
        await downloadMedia(result.media[0].url, 25 * 1024 * 1024, "audio/wav")
      ).bytes;
    if (result.kind === "error") throw new Error(result.message);
  }
  throw new Error("Music did not arrive in five minutes");
}

function describe(grid: BeatGrid | null): string {
  return grid
    ? `${grid.bpm.toFixed(2)} bpm, first beat ${grid.firstBeat.toFixed(3)}s, first bar ${grid.firstDownbeat.toFixed(3)}s, beat confidence ${grid.confidence.toFixed(2)}, bar confidence ${grid.barConfidence.toFixed(2)}`
    : "no beat found";
}

interface Measured {
  grid: BeatGrid | null;
  kickDb: number;
  loudDb: number;
  line: string;
}

/** A clip's beat near the launch tempo and how hard it pushes. */
async function measure(bytes: Uint8Array): Promise<Measured> {
  const samples = await decodeForBeats(bytes);
  const grid = beatGrid(samples, LAUNCH_BPM);
  const drive = grid ? musicDrive(samples, grid) : null;
  const loudDb = loudLevelDb(samples, BEAT_SAMPLE_RATE) ?? -90;
  return {
    grid,
    kickDb: drive?.kickDb ?? 0,
    loudDb,
    line: `near ${LAUNCH_BPM}: ${describe(grid)}${drive ? `\n  drive: kick ${drive.kickDb.toFixed(1)} dB over the bass between beats, bass ${drive.lowDb.toFixed(1)} dB of the whole, beat strength ${drive.beatStrength.toFixed(2)}, loud level ${loudDb.toFixed(1)} dB, ${(samples.length / BEAT_SAMPLE_RATE).toFixed(1)}s long` : ""}`,
  };
}

/** Where a finished film turns, on its own cuts. */
function filmTimes(folder: string) {
  const plan = JSON.parse(
    readFileSync(join(folder, "plan.json"), "utf8"),
  ) as LaunchPlan;
  const state = JSON.parse(
    readFileSync(join(folder, "state.json"), "utf8"),
  ) as {
    scenes: LaunchScene[];
  };
  const seconds = state.scenes.reduce(
    (sum, scene) => sum + scene.durationSec,
    0,
  );
  const spans = launchSectionSpans(plan.script, plan.words);
  const cuts = launchCutTimes(state.scenes);
  const key = launchKeyScenes(state.scenes, spans);
  const beat = (time: number) =>
    Math.round(time / LAUNCH_BEAT_SECONDS) * LAUNCH_BEAT_SECONDS;
  const pivot = key.pivot === null ? beat(spans.pivot.start) : cuts[key.pivot]!;
  const convergence =
    key.convergence === null
      ? beat(spans.convergence.start)
      : cuts[key.convergence]!;
  /** The music starts here, so its bar lines fall on the pivot. */
  const lead = pivot % LAUNCH_BAR_SECONDS;
  return {
    seconds,
    lead,
    /** The first bar line after the build up starts to be spoken. */
    build:
      lead +
      Math.ceil((spans.buildUp.start - lead) / LAUNCH_BAR_SECONDS) *
        LAUNCH_BAR_SECONDS,
    pivot,
    /** Where the music pulls back: a bar and a half into the pivot at least, so the drop is heard. */
    problem: Math.max(pivot + 3, beat(spans.problem.start)),
    convergence,
    logo: launchLogoTime(state.scenes, seconds),
  };
}

type FilmTimes = ReturnType<typeof filmTimes>;

/** The film's six parts as a section plan for a model that follows one. */
function compositionPlan(film: FilmTimes) {
  const style = [
    "modern tech product launch film soundtrack",
    "electronic",
    `${LAUNCH_BPM} BPM`,
    "steady 4/4",
    "instrumental",
    "great production quality",
  ];
  const half =
    Math.round((film.pivot - film.lead) / 2 / LAUNCH_BAR_SECONDS) *
    LAUNCH_BAR_SECONDS;
  const chunks = [
    {
      text: "[Intro]",
      seconds: half,
      styles: [
        "sparse",
        "filtered synth plucks",
        "soft four-on-the-floor kick pulse",
        "tension, something is coming",
      ],
    },
    {
      text: "[Build]",
      seconds: film.pivot - film.lead - half,
      styles: [
        "building",
        "claps and hi-hats enter",
        "rising snare roll and riser in the last bar",
        "everything cuts out on the last beat",
      ],
    },
    {
      text: "[Drop]",
      seconds: film.problem - film.pivot,
      styles: [
        "hard drop",
        "full energy",
        "heavy punchy four-on-the-floor kick",
        "driving bass",
        "bright lead synth hook",
      ],
    },
    {
      text: "[Breakdown]",
      seconds: film.convergence - film.problem,
      styles: [
        "pulled back",
        "kick drops out",
        "filtered bass and ticking hi-hats only",
        "uneasy",
        "riser into the next section",
      ],
    },
    {
      text: "[Chorus]",
      seconds: film.logo - film.convergence,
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
      seconds: 3,
      styles: [
        "one final big hit on the first beat",
        "then it rings out",
        "clean ending",
        "no drums after the hit",
      ],
    },
  ];
  const short = chunks.find((chunk) => chunk.seconds < 3);
  if (short)
    throw new Error(
      `${short.text} would be ${short.seconds}s: a section needs three seconds`,
    );
  return {
    chunks: chunks.map((chunk, index) => ({
      text: chunk.text,
      duration_ms: Math.round(chunk.seconds * 1000),
      positive_styles: index === 0 ? [...style, ...chunk.styles] : chunk.styles,
      negative_styles: ["vocals", "singing", "ambient", "lo-fi", "piano"],
    })),
  };
}

it.skipIf(!out)("music lab", { timeout: 1_800_000 }, async () => {
  mkdirSync(out, { recursive: true });
  const lines: string[] = [];
  const note = (line: string) => {
    lines.push(line);
    console.log(line);
    writeFileSync(join(out, "music-lab.txt"), lines.join("\n"));
  };
  let usd = 0;
  const lyria = async (name: string, input: Record<string, unknown>) => {
    // A clip already in the folder is measured again, not paid for again.
    const kept = existsSync(join(out, name));
    const bytes = kept
      ? readFileSync(join(out, name))
      : await make(TALKING_VIDEO_MUSIC_ENDPOINT, {
          ...buildTalkingVideoMusicInput(),
          ...input,
        });
    if (!kept) {
      usd += TALKING_VIDEO_PRICE.musicUsd;
      writeFileSync(join(out, name), bytes);
    }
    const measured = await measure(bytes);
    note(
      `${name}${kept ? " (kept from an earlier run)" : ""}\n  asked: ${JSON.stringify(input)}\n  ${(await describeFree(bytes)).trim()}\n  ${measured.line}`,
    );
    return { name, bytes, ...measured };
  };
  const describeFree = async (bytes: Uint8Array) =>
    `free: ${describe(beatGrid(await decodeForBeats(bytes)))}`;
  const run = (args: string[]) =>
    execFileSync(ffmpeg(), ["-v", "error", "-y", ...args], { cwd: out });

  for (const file of (process.env.MUSIC_PROBE ?? "")
    .split(",")
    .filter(Boolean)) {
    const bytes = readFileSync(file);
    note(
      `${file}\n  ${await describeFree(bytes)}\n  ${(await measure(bytes)).line}`,
    );
  }

  if (process.env.MUSIC_LAUNCH) {
    const tone =
      process.env.MUSIC_LAUNCH === "-" ? "" : process.env.MUSIC_LAUNCH;
    const pace = process.env.MUSIC_PACE as LaunchMusicPace | undefined;
    const input = launchMusicInput({ tone, ...(pace ? { pace } : {}) });
    const seeds = (process.env.MUSIC_SEEDS ?? "").split(",").filter(Boolean);
    const clips = [];
    for (const seed of seeds.length ? seeds : [null])
      clips.push(
        await lyria(
          seed === null ? "launch-music.wav" : `launch-seed-${seed}.wav`,
          seed === null ? input : { ...input, seed: Number(seed) },
        ),
      );
    // The strongest kick among the clips whose beat holds at the asked tempo.
    const usable = clips.filter(
      (clip) =>
        clip.grid &&
        clip.grid.confidence >= 0.6 &&
        Math.abs(clip.grid.bpm / LAUNCH_BPM - 1) <= 0.01,
    );
    const best = (usable.length ? usable : clips).reduce((a, b) =>
      b.kickDb > a.kickDb ? b : a,
    );
    note(`strongest beat: ${best.name}`);
  }

  if (process.env.MUSIC_FILM) {
    const film = filmTimes(process.env.MUSIC_FILM);
    note(`film: ${JSON.stringify(film)}`);
    const delay = Math.round(film.lead * 1000);
    for (
      let take = 1;
      take <= Number(process.env.MUSIC_ARRANGED ?? 0);
      take += 1
    ) {
      const composition_plan = compositionPlan(film);
      const bytes = await make(ARRANGED_MODEL, {
        composition_plan,
        seed: take,
      });
      const planned =
        composition_plan.chunks.reduce(
          (sum, chunk) => sum + chunk.duration_ms,
          0,
        ) / 1000;
      usd += (planned / 60) * ARRANGED_USD_PER_MINUTE;
      writeFileSync(join(out, `arranged-${take}.mp3`), bytes);
      // Laid so the file's time is the film's time.
      run([
        "-i",
        `arranged-${take}.mp3`,
        "-af",
        `adelay=${delay}:all=1`,
        `arranged-${take}.wav`,
      ]);
      note(
        `arranged-${take}.wav (${ARRANGED_MODEL}, ${planned}s planned, $${((planned / 60) * ARRANGED_USD_PER_MINUTE).toFixed(2)})\n  plan: ${JSON.stringify(composition_plan)}\n  ${(await measure(readFileSync(join(out, `arranged-${take}.wav`)))).line}`,
      );
    }
    if (process.env.MUSIC_LAYERS) {
      const drums = await lyria("layer-drums.wav", {
        prompt: `Drums only: a loud punchy four-on-the-floor kick drum, tight claps on beats two and four, crisp off-beat hi-hats, short fills. Exactly ${LAUNCH_BPM} BPM in steady 4/4, the kick on every beat from the very first second. No bass line, no melody, no chords, no vocals.`,
        negative_prompt:
          "vocals, singing, melody, piano, pads, ambient, soft, lo-fi, low quality",
      });
      const melody = await lyria("layer-melody.wav", {
        prompt: `Bright synth plucks, fast arpeggios and a driving bass line in A minor for a modern tech product launch, uplifting and confident. Exactly ${LAUNCH_BPM} BPM in steady 4/4, playing from the very first second. No drums, no percussion, no vocals.`,
        negative_prompt:
          "vocals, singing, drums, percussion, ambient, soft, lo-fi, piano ballad, low quality",
      });
      // Each layer at the film's tempo from its first bar line, at one loud level.
      const laid = (layer: typeof drums, targetDb: number) => {
        if (!layer.grid) throw new Error(`${layer.name} has no beat`);
        const tempo = LAUNCH_BPM / layer.grid.bpm;
        return `atempo=${tempo.toFixed(5)},atrim=start=${(layer.grid.firstDownbeat / tempo).toFixed(4)},asetpts=PTS-STARTPTS,volume=${(10 ** ((targetDb - layer.loudDb) / 20)).toFixed(4)},aloop=loop=-1:size=${44100 * 16},adelay=${delay}:all=1,atrim=duration=${film.seconds}`;
      };
      const { build, pivot, problem, convergence, logo } = film;
      const cut = pivot - LAUNCH_BEAT_SECONDS;
      // Drums come in at the build, drop out a beat before the pivot, slam
      // back on it, leave for the problem and return for the rest.
      const drumLevel = `if(lt(t,${build}),0,if(lt(t,${cut}),0.6+0.4*(t-${build})/${(cut - build).toFixed(3)},if(lt(t,${pivot}),0,if(lt(t,${problem}),1,if(lt(t,${convergence}),0.15,1)))))`;
      const stop = `afade=t=out:st=${logo.toFixed(3)}:d=0.12`;
      // The melodic clip brings a beat of its own however it is asked, so
      // where the drums drop out its low end is taken out too. Before the
      // drums first come in it plays whole, or the film would open on air.
      const whole = `if(lt(t,${build}),1,gt(${drumLevel},0.2))`;
      run([
        "-i",
        "layer-drums.wav",
        "-i",
        "layer-melody.wav",
        "-filter_complex",
        `[0:a]aresample=44100,${laid(drums, -16)},volume=volume='${drumLevel}':eval=frame[d];[1:a]aresample=44100,${laid(melody, -21)},asplit=2[whole][thin];[whole]volume=volume='${whole}':eval=frame[m];[thin]highpass=f=300,volume=volume='1-${whole}':eval=frame[t];[d][m][t]amix=inputs=3:duration=first:normalize=0,${stop},alimiter=limit=0.9:level=disabled[out]`,
        "-map",
        "[out]",
        "layered.wav",
      ]);
      note(
        `layered.wav (drums in at ${build}s, out ${cut}-${pivot}s, back at ${pivot}s, down ${problem}-${convergence}s, hard stop at ${logo}s)\n  ${(await measure(readFileSync(join(out, "layered.wav")))).line}`,
      );
    }
  }

  if (process.env.MUSIC_BEDS) {
    const mood = brandMusicMood(process.env.MUSIC_BEDS);
    note(`brand voice: ${process.env.MUSIC_BEDS}\nmood: ${mood}`);
    await lyria("bed-old-fixed.wav", {});
    for (const slot of [0, 1])
      await lyria(`bed-${mood}-${slot}.wav`, {
        prompt: brandMusicPrompt(mood, slot),
      });
  }
  note(`spent on music: $${usd.toFixed(2)}`);
});
