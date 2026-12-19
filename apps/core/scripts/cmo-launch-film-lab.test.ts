/**
 * Launch film lab: makes a launch film with the code production uses
 * (`src/lib/image-studio/launch-film*.ts`): the script, the director and its
 * checkpoints, frame rendering with the network blocked and the bundled
 * fonts, and the final cut. Only the store differs: a folder instead of Blob,
 * so a run needs no database.
 *
 * It reuses the material of a commercial lab run (page capture, logo, shots,
 * music), so a run spends only on the directing model and the voice.
 *
 *   FILM_FROM=<commercial lab run folder> pnpm cmo:launch-film-lab
 *
 * FILM_FROM                a commercial lab run folder (required)
 * FILM_OUT                 output folder; default: FILM_FROM/launch
 * FILM_MODEL               directing model; default: the creative harness model
 * FILM_MAX_USD             model spend cap; default 5, as in production
 * FILM_INVOCATION_SECONDS  time one invocation gets; default 275, the sync
 *                          deadline, so a run resumes from its checkpoint as
 *                          production does
 * FILM_RECUT               a finished run folder: only cut its film again from
 *                          its saved scenes, parts and voice (no model spend)
 * FILM_MUSIC               the music file; default: FILM_FROM/music.wav. Make
 *                          one at the launch tempo with pnpm cmo:music-lab
 * FILM_MUSIC_SCORE         the score-N.json beside a score made for this film
 *                          (pnpm cmo:music-lab with MUSIC_FILM, MUSIC_SCORE):
 *                          the cut checks the score against the times it was
 *                          written to and lays it by them, as production does
 * FILM_SOUND               "off" directs and cuts as CMO_VIDEO_MUSIC=off: cuts to the voice, plain mix
 *
 * Beside the film it writes sound.txt (every cut against the measured beat,
 * loudness, voice against music) and mix.png (the mix with parts, beats and
 * cuts drawn on it).
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { it } from "vitest";
import {
  LAUNCH_TAKES,
  LAUNCH_VOICE_NAME,
  type LaunchPlan,
  type LaunchScene,
  type LaunchStore,
  type LaunchTake,
  launchBrief,
  launchPartsNeeded,
  launchSectionSpans,
  newLaunchState,
  noLaunchSpend,
  readLaunchState,
  saveLaunchState,
} from "@/lib/image-studio/launch-film";
import { advanceLaunchFilm } from "@/lib/image-studio/launch-film-director";
import {
  assembleLaunchFilm,
  type LaunchSoundPlan,
  type LaunchTakes,
  launchPageStrips,
} from "@/lib/image-studio/launch-film-render";
import { launchMusicSchema } from "@/lib/image-studio/launch-film-score";
import { writeLaunchScript } from "@/lib/image-studio/launch-film-script";
import { withBrowser } from "@/lib/site-capture";
import { speakVoiceover } from "@/lib/soko-bot/voiceover";
import {
  CREATIVE_HARNESS_MODEL_ID,
  CreativeBudgetLedger,
} from "@/services/cmo-creative-harness.service";
import { writeSoundReport } from "./cmo-film-sound-report";

const from = process.env.FILM_FROM ?? "";
const out = process.env.FILM_OUT ?? join(from, "launch");
const model = process.env.FILM_MODEL ?? CREATIVE_HARNESS_MODEL_ID;
const maxUsd = Number(process.env.FILM_MAX_USD ?? 5);
const invocationMs = Number(process.env.FILM_INVOCATION_SECONDS ?? 275) * 1000;
const recut = process.env.FILM_RECUT;
const musicFile = process.env.FILM_MUSIC ?? join(from, "music.wav");
const designed = process.env.FILM_SOUND !== "off";
const scoreTimes = process.env.FILM_MUSIC_SCORE
  ? launchMusicSchema.parse(
      JSON.parse(readFileSync(process.env.FILM_MUSIC_SCORE, "utf8")).music,
    ).times
  : undefined;
const PLAN_NAME = "plan.json";

function folderStore(dir: string): LaunchStore {
  return {
    get: async (name) =>
      existsSync(join(dir, name)) ? readFileSync(join(dir, name)) : null,
    put: async (name, bytes) => writeFileSync(join(dir, name), bytes),
  };
}

function megabytes(): number {
  return Math.round(process.memoryUsage().rss / 1_048_576);
}

it.skipIf(!from)("launch film lab", { timeout: 3_600_000 }, async () => {
  const saved = JSON.parse(readFileSync(join(from, "film.json"), "utf8")) as {
    film: {
      brief: { prompt: string; durationSeconds: number };
      story: { languageCode?: string; actions?: Record<string, string> };
      colors?: string[];
    };
    brandText: string;
  };
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
  const work = recut ?? join(out, stamp);
  mkdirSync(work, { recursive: true });
  const store = folderStore(work);
  const notes: string[] = [];
  const note = (line: string) => {
    notes.push(line);
    writeFileSync(join(work, "log.txt"), notes.join("\n"));
  };

  const page = readFileSync(join(from, "page.jpg"));
  const pageMeta = await sharp(page).metadata();
  const assets: Record<string, Uint8Array> = { "page.jpg": page };
  const assetLines = [
    `./page.jpg (the real product page, ${pageMeta.width}x${pageMeta.height}px)`,
  ];
  if (existsSync(join(from, "logo"))) {
    const png = await sharp(join(from, "logo"), { density: 300 })
      .resize({ width: 1200, withoutEnlargement: true })
      .png()
      .toBuffer();
    const meta = await sharp(png).metadata();
    assets["logo.png"] = png;
    assetLines.push(
      `./logo.png (the brand's logo, ${meta.width}x${meta.height}px, transparent background)`,
    );
  }
  const seconds = saved.film.brief.durationSeconds;
  const brandName = saved.brandText.split("\n")[0]!.trim();
  const brief = launchBrief({
    seconds,
    purpose: saved.film.brief.prompt,
    brandName,
    domain: null,
    look: `colours ${saved.film.colors?.join(", ") || "none"}`,
    assets: assetLines,
    shots: saved.film.story.actions ?? {},
    facts: saved.brandText,
  });

  const takeFile = (take: LaunchTake, suffix: string) =>
    readdirSync(from).find((file) => file.endsWith(`-${take}${suffix}`));
  const takes: LaunchTakes = {};
  for (const take of LAUNCH_TAKES) {
    const file = takeFile(take, ".mp4");
    if (file) takes[take] = readFileSync(join(from, file));
  }

  /** Cuts the film in `work` from its parts and voice, with a frame for every second beside it. */
  const cut = async (
    scenes: LaunchScene[],
    plan: LaunchPlan | null,
  ): Promise<string> => {
    const parts = new Map<string, Uint8Array>();
    for (const part of launchPartsNeeded(scenes))
      parts.set(part.name, (await store.get(part.name))!);
    const startedAt = Date.now();
    const voice = (await store.get(LAUNCH_VOICE_NAME))!;
    const music = existsSync(musicFile) ? readFileSync(musicFile) : null;
    const spans = plan ? launchSectionSpans(plan.script, plan.words) : null;
    let sound: LaunchSoundPlan | null = null;
    let fallback = "";
    const film = await assembleLaunchFilm({
      scenes,
      seconds,
      parts,
      takes,
      voice,
      music,
      ...(designed && spans
        ? {
            sound: {
              spans,
              ...(scoreTimes ? { score: scoreTimes } : {}),
              onPlan: (made) => {
                sound = made;
              },
              onFallback: (error) => {
                fallback = `; designed sound failed, plain mix used: ${error instanceof Error ? error.message.slice(0, 300) : error}`;
              },
            },
          }
        : {}),
    });
    const line = `final cut: ${Date.now() - startedAt}ms, ${film.byteLength} bytes, ${sound ? "designed sound" : "plain mix"}${fallback}`;
    writeFileSync(join(work, "film.mp4"), film);
    const report = await writeSoundReport({
      work,
      scenes,
      seconds,
      spans,
      plan: sound,
      voice,
      music,
    });
    console.log(report.join("\n"));
    execFileSync(process.env.FFMPEG_PATH ?? "ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      join(work, "film.mp4"),
      "-vf",
      "fps=1,scale=384:216,tile=6x5",
      "-frames:v",
      "1",
      join(work, "frames.png"),
    ]);
    return line;
  };
  if (recut) {
    const state = await readLaunchState(store);
    if (state?.status !== "ready") throw new Error("That run has no film");
    const kept = await store.get(PLAN_NAME);
    console.log(
      await cut(
        state.scenes,
        kept
          ? (JSON.parse(Buffer.from(kept).toString("utf8")) as LaunchPlan)
          : null,
      ),
    );
    return;
  }

  const spend = noLaunchSpend();
  const scriptStartedAt = Date.now();
  const written = await writeLaunchScript({
    brief,
    brandName,
    seconds,
    languageCode: saved.film.story.languageCode ?? "en",
    model,
    ledger: new CreativeBudgetLedger(maxUsd),
    spend,
    speak: async (text) => {
      const voice = await speakVoiceover({ text, languageCode: "en" });
      return { bytes: voice.bytes, words: voice.words };
    },
  });
  note(
    `script: ${Date.now() - scriptStartedAt}ms, ${spend.steps} drafts, $${spend.usd.toFixed(4)}`,
  );
  if ("failed" in written) {
    note(`no script: ${written.failed}`);
    throw new Error(written.failed);
  }
  writeFileSync(join(work, LAUNCH_VOICE_NAME), written.voice);
  const plan: LaunchPlan = {
    script: written.script,
    voice: LAUNCH_VOICE_NAME,
    words: written.words,
    brief,
  };
  writeFileSync(join(work, PLAN_NAME), JSON.stringify(plan));
  note(`script: ${JSON.stringify(written.script)}`);
  note(`voice ends at ${written.words.at(-1)!.end.toFixed(2)}s`);
  await saveLaunchState(store, newLaunchState(spend, Date.now()));

  const pageStrips = await launchPageStrips(page);
  let peakMb = megabytes();
  for (let invocation = 1; ; invocation += 1) {
    const startedAt = Date.now();
    const before = await readLaunchState(store);
    const state = await advanceLaunchFilm({
      seconds,
      plan,
      store,
      assets,
      pageStrips,
      takes: async () => takes,
      takeSheets: async () =>
        LAUNCH_TAKES.flatMap((take) => {
          const file = takeFile(take, "-sheet.jpg");
          return file
            ? [
                {
                  label: `Footage shot ${take}`,
                  jpeg: readFileSync(join(from, file)),
                },
              ]
            : [];
        }),
      withBrowser: (run, signal) => withBrowser(run, { signal }),
      deadlineMs: startedAt + invocationMs,
      maxUsd,
      model,
      onBeat: designed,
    });
    peakMb = Math.max(peakMb, megabytes());
    if (!state) throw new Error("The film's state is gone");
    note(
      `invocation ${invocation}: ${Date.now() - startedAt}ms, ${before?.status} -> ${state.status}, steps ${state.spend.steps}, previews ${state.spend.previews}, revisions ${state.spend.revisions}, parts ${state.rendered.length}/${launchPartsNeeded(state.scenes).length}, $${state.spend.usd.toFixed(4)}, rss ${megabytes()}MB`,
    );
    if (state.status === "failed") throw new Error(state.failure);
    if (state.status === "ready") {
      note(
        `rendered ${state.framesRendered} frames in ${state.renderMs}ms: ${(state.framesRendered / (state.renderMs / 1000)).toFixed(1)} frames a second`,
      );
      note(
        `spend: $${state.spend.usd.toFixed(4)}, input ${state.spend.inputTokens} (cached ${state.spend.cachedInputTokens}), output ${state.spend.outputTokens}, model steps ${state.spend.steps}, previews ${state.spend.previews}, revised scenes ${state.spend.revisions}`,
      );
      note(`finished: ${state.finished ?? "stopped at a cap"}`);
      note(
        `scenes: ${state.scenes.map((scene) => `${scene.id}(${scene.kind} ${scene.durationSec}s)`).join(", ")}`,
      );
      note(await cut(state.scenes, plan));
      note(
        `peak rss of this process ${Math.max(peakMb, megabytes())}MB (browser and ffmpeg are separate processes)`,
      );
      return;
    }
  }
});
