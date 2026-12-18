/**
 * Launch film lab: an agent writes a launch film's script to a six-part arc
 * (hook, build up, pivot, problem, convergence, final reveal), then directs
 * it as fast-cut HTML scenes rendered frame by frame, mixed with a few
 * generated shots.
 *
 * A prototype, kept apart from the production commercial. It reuses the
 * material of a commercial lab run (page capture, logo, shots, music), so a
 * run spends only on the directing model and the voice.
 *
 *   FILM_FROM=<commercial lab run folder> pnpm cmo:launch-film-lab
 *
 * FILM_FROM   a commercial lab run folder (required)
 * FILM_OUT    output folder; default: FILM_FROM/launch
 * FILM_MODEL  directing model; default: the creative harness model
 * FILM_STEPS  most agent steps; default 22
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isStepCount, ToolLoopAgent, tool, type UserContent } from "ai";
import puppeteer, { type Browser } from "puppeteer-core";
import sharp, { type OverlayOptions } from "sharp";
import { it } from "vitest";
import { z } from "zod";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { speakVoiceover } from "@/lib/soko-bot/voiceover";
import { CREATIVE_HARNESS_MODEL_ID } from "@/services/cmo-creative-harness.service";

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;
const TAKES = ["hero", "obstacle", "detail", "payoff"] as const;
const TAKE_SECONDS = 5;
const MAX_FOOTAGE_SECONDS = 9;
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const SECTIONS = [
  "hook",
  "buildUp",
  "pivot",
  "problem",
  "convergence",
  "reveal",
] as const;
/** Seconds the film keeps after the last spoken word, for the closing card. */
const CLOSING_SECONDS = 2.5;
/** A new picture at least this often, on average. */
const MAX_AVERAGE_SCENE_SECONDS = 1.7;
const MAX_SCENE_SECONDS = 3.5;
const MAX_LAST_SCENE_SECONDS = 5;
const MAX_SCRIPT_TRIES = 4;

const from = process.env.FILM_FROM ?? "";
const out = process.env.FILM_OUT ?? join(from, "launch");
const modelId = process.env.FILM_MODEL ?? CREATIVE_HARNESS_MODEL_ID;
const maxSteps = Number(process.env.FILM_STEPS ?? 22);

const sceneSchema = z.object({
  id: z.string().trim().min(1).max(24),
  kind: z.enum(["html", "footage"]),
  durationSec: z.number().min(0.4).max(MAX_LAST_SCENE_SECONDS),
  /** A full document for an html scene; an optional transparent overlay for footage. */
  html: z.string().max(30_000).optional(),
  take: z.enum(TAKES).optional(),
  takeStartSec: z.number().min(0).max(4.5).optional(),
  /** Footage only: black and white with more contrast, like archive film. */
  grade: z.enum(["bw", "none"]).optional(),
  note: z.string().max(200).optional(),
});
type Scene = z.infer<typeof sceneSchema>;

const scriptSchema = z.object({
  hook: z.string().trim().min(1).max(160),
  buildUp: z.string().trim().min(1).max(260),
  pivot: z.string().trim().min(1).max(160),
  problem: z.string().trim().min(1).max(220),
  convergence: z.string().trim().min(1).max(280),
  reveal: z.string().trim().min(1).max(160),
});
type Script = z.infer<typeof scriptSchema>;

interface Word {
  text: string;
  start: number;
  end: number;
}

/** When each section of the script is spoken, from the word timings. */
function sectionTimes(script: Script, words: Word[]): string[] {
  let index = 0;
  return SECTIONS.map((section) => {
    const count = script[section].split(/\s+/).length;
    const first = words[Math.min(index, words.length - 1)]!;
    const last = words[Math.min(index + count, words.length) - 1]!;
    index += count;
    return `${section} ${first.start.toFixed(2)}-${last.end.toFixed(2)}s: "${script[section]}"`;
  });
}

const INSTRUCTIONS = `You are the writer, director and motion designer of a 16:9 launch film (${WIDTH}x${HEIGHT}, ${FPS} fps). It sells one idea, not a feature list. You write the script first, then the film as scenes, and you look at your own frames before you finish.

THE SCRIPT (write_script). One argument in six sections, each setting up the next. The brief gives the film length; the shares below are of that length.
- hook (first 7%): one short line about the world, not the product, that makes a stranger curious. Past tense or a plain observation. No question, no brand.
- buildUp (to 30%): what people built or did before, in escalating beats of two to five words. Rhythm matters more than information.
- pivot (to 40%): the turn. One line that says something changed, and stops just short of saying what.
- problem (to 57%): what is still wrong today, in the buyer's own terms, as one concrete picture. It is the problem this product exists for.
- convergence (to 83%): the idea that resolves it, as a "what if" or a plain claim, built in two or three beats. Still no brand name and no feature names.
- reveal (the rest): one line that names the new state of the world. The film then closes on the brand and its bare domain, shown, not spoken.
The brand and product name appear nowhere before the reveal. Every claim comes from the words on the page in the brief. Write for the ear: short words, no lists of features, no "seamless", "effortless", "revolutionary" or other filler. The whole script is spoken in about 2.4 words a second and must end ${CLOSING_SECONDS} seconds before the film does; write_script speaks it and tells you the real times, and asks again if it runs long.

THE FILM (write_scenes). Cut it to the spoken times you get back.
- Fast. A new picture every 0.8 to 1.6 seconds, on the beat of a spoken phrase. No scene over ${MAX_SCENE_SECONDS} seconds except the last (up to ${MAX_LAST_SCENE_SECONDS}).
- Type is the picture. The word that matters fills the frame: one word, 300px or larger, cropped by the edges if it helps. Alternate black on white, white on black, and the brand's accent on black. Most scenes carry one word or none.
- Mostly black and white. The brand's colours arrive as punctuation: one full-colour scene at the pivot, and again from the convergence on.
- Pictures between the words: the generated shots in cuts of 0.8 to 1.5 seconds (grade "bw" before the pivot), and pictures you draw in code: particles gathering into shapes, lines converging, grain, smears, grids, a single object. Nothing is a slide: no bullet lists, no cards, no numbered steps, no browser frames, no progress bars.
- The product page is not the picture. It may appear once, after the convergence, for under two seconds, and only if it helps. Never draw product UI that is not in the capture.
- The last scene is the closing card on black: the reveal line alone, centred, then replaced by the logo and the bare domain.

Two kinds of scene:
- html: a full HTML document you write. It is rendered frame by frame. Animate with CSS @keyframes or the Web Animations API only: every animation is paused and seeked to the frame's time, so animations must run from the scene's start (use animation-delay for later moments, animation-fill-mode: both) and never depend on timers, requestAnimationFrame or scroll events. You may also define window.__seek = (seconds) => {...} to place things yourself, for example to draw a <canvas> for that exact time; anything random must come from a fixed seed so the same time always draws the same frame.
- footage: one of the generated live-action shots (5 seconds each, silent), from takeStartSec. You may give it html as a transparent overlay (same rules, body background transparent) for type over the picture.

Assets, by relative address inside your HTML: the ones listed in the brief (for example ./page.jpg, ./logo.png). The page capture is the real product page: if you show it, show it honestly, full bleed, cropped with background-position or a clipped <img>. Never state a fact that is not in the brief.

What must be true of the finished film, however you design it:
- It follows the voice. What is on screen at a moment is the word the voice says at that moment, and every cut lands on a spoken beat or a breath.
- Something moves in every scene: a word slams, scales or wipes in within its first 0.15 seconds, a drawn picture evolves, a shot plays. A word on a flat ground is right; an empty flat frame is not.
- Use at most ${MAX_FOOTAGE_SECONDS} seconds of footage in total.
- The accent, the logo file and the fonts named in the brief are this brand's. One type family for the whole film, heavy weight for the big words.
- The scenes add up to exactly the film length.

Work in this order: write_script until it is accepted, write_scenes, then preview and study the frames, then revise_scene for anything that looks wrong (clipped or small type, two scenes in a row that look the same, a scene that reads as a slide, static scenes), preview again, and call finish when the frames hold up.`;

function ffmpeg(args: string[]): void {
  execFileSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    stdio: ["ignore", "ignore", "pipe"],
  });
}

function documentFor(scene: Scene): string {
  const html = scene.html ?? "";
  const base = `<style>html,body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}${
    scene.kind === "footage" ? "html,body{background:transparent}" : ""
  }</style><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Montserrat:wght@600;700;800;900&display=block">`;
  return /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (head) => head + base)
    : `<!doctype html><html><head>${base}</head><body>${html}</body></html>`;
}

const SEEK = `(seconds) => {
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = seconds * 1000;
  }
  if (typeof window.__seek === "function") window.__seek(seconds);
}`;

/** When each scene starts in the film, by id. */
function sceneStarts(scenes: Scene[]): Map<string, number> {
  const starts = new Map<string, number>();
  let at = 0;
  for (const scene of scenes) {
    starts.set(scene.id, at);
    at += scene.durationSec;
  }
  return starts;
}

async function frames(
  browser: Browser,
  dir: string,
  scene: Scene,
  times: number[],
  name: (index: number) => string,
): Promise<void> {
  const file = join(dir, `${scene.id}.html`);
  writeFileSync(file, documentFor(scene));
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: WIDTH, height: HEIGHT });
    await page.goto(`file://${file}`, { waitUntil: "load", timeout: 30_000 });
    await page.evaluate("document.fonts.ready.then(() => true)");
    for (const [index, seconds] of times.entries()) {
      await page.evaluate(`(${SEEK})(${seconds})`);
      await page.screenshot({
        path: join(dir, name(index)) as `${string}.png`,
        type: scene.kind === "footage" ? "png" : "jpeg",
        ...(scene.kind === "footage"
          ? { omitBackground: true }
          : { quality: 92 }),
      });
    }
  } finally {
    await page.close();
  }
}

function takeClip(
  work: string,
  scene: Scene,
  target: string,
  frameCount: number,
): void {
  const take = join(
    from,
    readdirSync(from).find((file) => file.endsWith(`-${scene.take}.mp4`)) ?? "",
  );
  ffmpeg([
    "-ss",
    String(scene.takeStartSec ?? 0),
    "-i",
    take,
    "-vf",
    `fps=${FPS},scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},tpad=stop_mode=clone:stop=${FPS * 4}${scene.grade === "bw" ? ",hue=s=0,eq=contrast=1.3:brightness=-0.02" : ""}`,
    "-frames:v",
    String(frameCount),
    "-an",
    "-pix_fmt",
    "yuv420p",
    join(work, target),
  ]);
}

/** A labelled sheet of three moments of every scene, for the director to look at. */
async function previewSheet(
  browser: Browser,
  work: string,
  scenes: Scene[],
): Promise<Buffer> {
  const cell = { width: 480, height: 270 };
  const COLUMNS = 4;
  const tiles: OverlayOptions[] = [];
  const starts = sceneStarts(scenes);
  let placed = 0;
  for (const scene of scenes) {
    const offset = starts.get(scene.id) ?? 0;
    const moments = (scene.durationSec < 1.2 ? [0.5] : [0.15, 0.85]).map(
      (part) => part * scene.durationSec,
    );
    const dir = join(work, `preview-${scene.id}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const asset of readdirSync(work))
      if (/\.(png|jpe?g|svg)$/i.test(asset))
        writeFileSync(join(dir, asset), readFileSync(join(work, asset)));
    const shots: Buffer[] = [];
    if (scene.kind === "footage") {
      takeClip(dir, scene, "take.mp4", Math.round(scene.durationSec * FPS));
      if (scene.html)
        await frames(browser, dir, scene, moments, (i) => `over-${i}.png`);
      for (const [index, seconds] of moments.entries()) {
        ffmpeg([
          "-ss",
          String(Math.min(seconds, scene.durationSec - 0.05)),
          "-i",
          join(dir, "take.mp4"),
          "-frames:v",
          "1",
          join(dir, `base-${index}.png`),
        ]);
        const base = sharp(join(dir, `base-${index}.png`));
        shots.push(
          await (scene.html
            ? base.composite([{ input: join(dir, `over-${index}.png`) }])
            : base
          )
            .png()
            .toBuffer(),
        );
      }
    } else {
      await frames(browser, dir, scene, moments, (i) => `shot-${i}.jpg`);
      for (const index of moments.keys())
        shots.push(readFileSync(join(dir, `shot-${index}.jpg`)));
    }
    for (const [index, shot] of shots.entries()) {
      const label = Buffer.from(
        `<svg width="${cell.width}" height="26"><rect width="100%" height="100%" fill="#111"/><text x="8" y="18" font-family="Helvetica" font-size="14" fill="#fff">${scene.id} · ${scene.kind} · film ${(offset + moments[index]!).toFixed(1)}s · scene ${scene.durationSec}s</text></svg>`,
      );
      const left = (placed % COLUMNS) * cell.width;
      const top = Math.floor(placed / COLUMNS) * (cell.height + 26);
      placed += 1;
      tiles.push(
        {
          input: await sharp(shot).resize(cell.width, cell.height).toBuffer(),
          left,
          top: top + 26,
        },
        { input: label, left, top },
      );
    }
  }
  return sharp({
    create: {
      width: cell.width * COLUMNS,
      height: Math.ceil(placed / COLUMNS) * (cell.height + 26),
      channels: 3,
      background: "#000",
    },
  })
    .composite(tiles)
    .png()
    .toBuffer();
}

async function renderFilm(
  browser: Browser,
  work: string,
  scenes: Scene[],
  target: string,
): Promise<void> {
  const parts: string[] = [];
  for (const scene of scenes) {
    const count = Math.round(scene.durationSec * FPS);
    const times = Array.from({ length: count }, (_, frame) => frame / FPS);
    const dir = join(work, `render-${scene.id}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const asset of readdirSync(work))
      if (/\.(png|jpe?g|svg)$/i.test(asset))
        writeFileSync(join(dir, asset), readFileSync(join(work, asset)));
    const part = join(work, `part-${scene.id}.mp4`);
    const pad = (frame: number) => String(frame).padStart(5, "0");
    if (scene.kind === "footage") {
      takeClip(dir, scene, "take.mp4", count);
      if (scene.html) {
        await frames(browser, dir, scene, times, (i) => `o-${pad(i)}.png`);
        ffmpeg([
          "-i",
          join(dir, "take.mp4"),
          "-framerate",
          String(FPS),
          "-i",
          join(dir, "o-%05d.png"),
          "-filter_complex",
          "[0:v][1:v]overlay=shortest=1,format=yuv420p",
          "-frames:v",
          String(count),
          "-c:v",
          "libx264",
          "-crf",
          "17",
          part,
        ]);
      } else {
        ffmpeg([
          "-i",
          join(dir, "take.mp4"),
          "-c:v",
          "libx264",
          "-crf",
          "17",
          part,
        ]);
      }
    } else {
      await frames(browser, dir, scene, times, (i) => `f-${pad(i)}.jpg`);
      ffmpeg([
        "-framerate",
        String(FPS),
        "-i",
        join(dir, "f-%05d.jpg"),
        "-frames:v",
        String(count),
        "-c:v",
        "libx264",
        "-crf",
        "17",
        "-pix_fmt",
        "yuv420p",
        part,
      ]);
    }
    parts.push(part);
  }
  const list = join(work, "parts.txt");
  writeFileSync(list, parts.map((part) => `file '${part}'`).join("\n"));
  const total = scenes.reduce((sum, scene) => sum + scene.durationSec, 0);
  ffmpeg([
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-i",
    join(work, "voice.mp3"),
    ...(existsSync(join(from, "music.wav"))
      ? ["-stream_loop", "-1", "-i", join(from, "music.wav")]
      : []),
    "-filter_complex",
    existsSync(join(from, "music.wav"))
      ? `[1:a]apad[voice];[2:a]volume=0.16[music];[voice][music]amix=inputs=2:duration=longest:normalize=0,afade=t=out:st=${total - 1.2}:d=1.2[a]`
      : "[1:a]apad[a]",
    "-map",
    "0:v",
    "-map",
    "[a]",
    "-t",
    String(total),
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    target,
  ]);
}

it.skipIf(!from)("launch film lab", { timeout: 3_000_000 }, async () => {
  const saved = JSON.parse(readFileSync(join(from, "film.json"), "utf8")) as {
    film: {
      brief: { prompt: string; durationSeconds: number };
      story: { narration: string; hook: string; cta: string };
    };
    words: Word[];
    brandText: string;
  };
  const log = readFileSync(
    join(from, readdirSync(from).find((file) => file.startsWith("log-")) ?? ""),
    "utf8",
  );
  const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
  const work = join(out, stamp);
  mkdirSync(work, { recursive: true });

  const pageMeta = await sharp(join(from, "page.jpg")).metadata();
  writeFileSync(join(work, "page.jpg"), readFileSync(join(from, "page.jpg")));
  const assets = [
    `./page.jpg (the real product page, ${pageMeta.width}x${pageMeta.height}px)`,
  ];
  if (existsSync(join(from, "logo"))) {
    const png = await sharp(join(from, "logo"), { density: 300 })
      .resize({ width: 1200, withoutEnlargement: true })
      .png()
      .toBuffer();
    writeFileSync(join(work, "logo.png"), png);
    const meta = await sharp(png).metadata();
    assets.push(
      `./logo.png (the brand's logo, ${meta.width}x${meta.height}px, transparent background)`,
    );
  }
  const seconds = saved.film.brief.durationSeconds;
  const brief = [
    `Film length: exactly ${seconds} seconds.`,
    `What the film is for: ${saved.film.brief.prompt}`,
    `Brand: ${saved.brandText.split("\n")[0]}`,
    `Brand look: ${log.match(/brand look: (.*)/)?.[1] ?? "unknown"}`,
    `Assets:\n${assets.map((asset) => `- ${asset}`).join("\n")}`,
    `Footage shots (5s each, silent): ${TAKES.map((take) => `${take}: ${(saved.film.story as unknown as { actions?: Record<string, string> }).actions?.[take] ?? ""}`).join(" | ")}`,
    `Words on the page (the only facts you may use):\n${saved.brandText.slice(0, 2500)}`,
  ].join("\n\n");

  const pageStrips: Buffer[] = [];
  const stripHeight = 1400;
  for (let top = 0; top < (pageMeta.height ?? 0); top += stripHeight) {
    if (pageStrips.length === 4) break;
    pageStrips.push(
      await sharp(join(from, "page.jpg"))
        .extract({
          left: 0,
          top,
          width: pageMeta.width ?? 1,
          height: Math.min(stripHeight, (pageMeta.height ?? 0) - top),
        })
        .resize({ width: 1100 })
        .png()
        .toBuffer(),
    );
  }
  const takeSheets = readdirSync(from)
    .filter((file) => file.endsWith("-sheet.jpg") && file.startsWith("take-"))
    .sort();

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    headless: true,
    args: ["--allow-file-access-from-files", "--hide-scrollbars"],
  });
  let scenes: Scene[] = [];
  let sheet: Buffer | null = null;
  let previews = 0;
  let finished: string | null = null;
  let script: Script | null = null;
  let spoken = "";
  let scriptTries = 0;
  let scriptProblems: string[] = [];
  let sceneProblems: string[] = [];
  const notes: string[] = [];
  const brandName = saved.brandText.split("\n")[0]!.trim();

  /** Speaks a script; keeps it when it fits the arc and the film's length. */
  const speak = async (next: Script): Promise<string[]> => {
    const named = SECTIONS.slice(0, -1).filter((section) =>
      next[section].toLowerCase().includes(brandName.toLowerCase()),
    );
    if (named.length)
      return [`The brand is named before the reveal (${named.join(", ")}).`];
    const voice = await speakVoiceover({
      text: SECTIONS.map((section) => next[section]).join(" "),
      languageCode: "en",
    });
    const words = voice.words.map(({ word, start, end }) => ({
      text: word,
      start,
      end,
    }));
    const limit = seconds - CLOSING_SECONDS;
    const end = words.at(-1)?.end ?? 0;
    if (!words.length || end > limit)
      return [
        `Spoken, it runs ${end.toFixed(1)}s; it must end by ${limit.toFixed(1)}s. Cut about ${Math.ceil((end - limit) * 2.4)} words, from the longest sections first.`,
        ...sectionTimes(next, words),
      ];
    writeFileSync(join(work, "voice.mp3"), voice.bytes);
    script = next;
    spoken = [
      "Your script as spoken (cut the film to these times):",
      ...sectionTimes(next, words),
      `Word by word: ${words.map((word) => `${word.text}@${word.start.toFixed(2)}`).join(" ")}`,
      `The voice ends at ${end.toFixed(1)}s; music carries the closing card.`,
    ].join("\n");
    return [];
  };

  const problems = (list: Scene[]): string[] => {
    const found: string[] = [];
    const total = list.reduce((sum, scene) => sum + scene.durationSec, 0);
    if (Math.abs(total - seconds) > 0.05)
      found.push(`Scenes add up to ${total.toFixed(2)}s, not ${seconds}s.`);
    const footage = list
      .filter((scene) => scene.kind === "footage")
      .reduce((sum, scene) => sum + scene.durationSec, 0);
    if (footage > MAX_FOOTAGE_SECONDS)
      found.push(
        `Footage runs ${footage.toFixed(1)}s (max ${MAX_FOOTAGE_SECONDS}s).`,
      );
    if (total / list.length > MAX_AVERAGE_SCENE_SECONDS)
      found.push(
        `${list.length} scenes average ${(total / list.length).toFixed(1)}s each; cut faster (at least ${Math.ceil(seconds / MAX_AVERAGE_SCENE_SECONDS)} scenes).`,
      );
    for (const [index, scene] of list.entries()) {
      if (index < list.length - 1 && scene.durationSec > MAX_SCENE_SECONDS)
        found.push(
          `${scene.id}: ${scene.durationSec}s is too long (max ${MAX_SCENE_SECONDS}s before the closing card).`,
        );
      if (scene.kind === "html" && !scene.html?.trim())
        found.push(`${scene.id}: an html scene needs html.`);
      if (scene.kind === "footage" && !scene.take)
        found.push(`${scene.id}: a footage scene needs a take.`);
      if (
        scene.kind === "footage" &&
        (scene.takeStartSec ?? 0) + scene.durationSec > TAKE_SECONDS + 0.01
      )
        found.push(`${scene.id}: runs past the end of the 5s shot.`);
    }
    if (new Set(list.map((scene) => scene.id)).size !== list.length)
      found.push("Scene ids must be unique.");
    sceneProblems = found;
    return found;
  };

  const tools = {
    write_script: tool({
      description:
        "Set the spoken script, one line per section of the arc. It is spoken at once and you get the real times back, or what to cut.",
      inputSchema: scriptSchema,
      execute: async (next) => {
        scriptTries += 1;
        try {
          scriptProblems = await speak(next);
        } catch (error) {
          scriptProblems = [String(error).slice(0, 400)];
        }
        return scriptProblems.length
          ? { ok: false, problems: scriptProblems }
          : { ok: true };
      },
    }),
    write_scenes: tool({
      description:
        "Set the whole film: every scene in order. Replaces any earlier scenes.",
      inputSchema: z.object({ scenes: z.array(sceneSchema).min(6).max(40) }),
      execute: async ({ scenes: next }) => {
        const found = problems(next);
        if (found.length) return { ok: false, problems: found };
        scenes = next;
        sheet = null;
        return { ok: true, scenes: scenes.length };
      },
    }),
    revise_scene: tool({
      description:
        "Replace one scene by id (same shape as in write_scenes). Keep the film's total length.",
      inputSchema: z.object({ scene: sceneSchema }),
      execute: async ({ scene }) => {
        const next = scenes.map((old) => (old.id === scene.id ? scene : old));
        if (!scenes.some((old) => old.id === scene.id))
          return { ok: false, problems: [`No scene "${scene.id}".`] };
        const found = problems(next);
        if (found.length) return { ok: false, problems: found };
        scenes = next;
        sheet = null;
        return { ok: true };
      },
    }),
    preview: tool({
      description:
        "Render three moments of every scene. The frames come back in your next step.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          sheet = await previewSheet(browser, work, scenes);
          previews += 1;
          writeFileSync(join(work, `preview-${previews}.png`), sheet);
          return { ok: true, note: "Frames attached to the next step." };
        } catch (error) {
          return { ok: false, problems: [String(error).slice(0, 600)] };
        }
      },
    }),
    finish: tool({
      description: "The previewed frames hold up: render the film.",
      inputSchema: z.object({ rationale: z.string().max(600) }),
      execute: async ({ rationale }) => {
        finished = rationale;
        return { ok: true };
      },
    }),
  };

  const request = sokoBotModelRequest({
    role: "agent",
    model: modelId,
    purpose: "cmo",
  });
  const agent = new ToolLoopAgent({
    model: request.model,
    instructions: INSTRUCTIONS,
    tools,
    toolChoice: "required",
    maxRetries: 1,
    providerOptions: request.providerOptions,
    stopWhen: [isStepCount(maxSteps), () => finished !== null],
    prepareStep: ({ stepNumber }) => {
      const content: UserContent = [];
      let activeTools: (keyof typeof tools)[];
      const rejected = sceneProblems.length
        ? `\n\nYour last call was not accepted:\n- ${sceneProblems.join("\n- ")}`
        : "";
      if (!script) {
        if (scriptTries >= MAX_SCRIPT_TRIES)
          throw new Error(
            `No script fit the film: ${scriptProblems.join(" ")}`,
          );
        activeTools = ["write_script"];
        content.push({
          type: "text",
          text: scriptProblems.length
            ? `${brief}\n\nYour last script was not accepted:\n- ${scriptProblems.join("\n- ")}`
            : brief,
        });
      } else if (!scenes.length) {
        activeTools = ["write_scenes"];
        content.push({
          type: "text",
          text: `${brief}\n\n${spoken}${rejected}`,
        });
        for (const [index, strip] of pageStrips.entries())
          content.push(
            {
              type: "text",
              text: `page.jpg from y=${index * stripHeight}px (shown at reduced size)`,
            },
            { type: "file", data: strip, mediaType: "image/png" },
          );
        for (const file of takeSheets)
          content.push(
            { type: "text", text: `Footage shot ${file}` },
            {
              type: "file",
              data: readFileSync(join(from, file)),
              mediaType: "image/jpeg",
            },
          );
      } else if (!sheet) {
        activeTools = ["preview", "revise_scene", "write_scenes"];
        content.push({
          type: "text",
          text: `Step ${stepNumber + 1} of ${maxSteps}. ${scenes.length} scenes set. Preview before anything else.${rejected}`,
        });
      } else {
        activeTools =
          stepNumber + 2 >= maxSteps
            ? ["finish"]
            : ["revise_scene", "write_scenes", "preview", "finish"];
        content.push(
          {
            type: "text",
            text: `Step ${stepNumber + 1} of ${maxSteps}. Your film as it renders now, in order, one or two moments per scene, each labelled with its time in the film. Look for clipped or small type, two neighbours that look the same, a scene that reads as a slide, an empty frame, a scene that does not move between its two moments, and a word on screen that is not the word spoken at that time. Revise what is wrong, or finish.${rejected}\n\n${spoken}\n\nYour scenes now:\n${JSON.stringify(scenes)}`,
          },
          { type: "file", data: sheet, mediaType: "image/png" },
        );
      }
      return {
        activeTools,
        messages: [{ role: "user" as const, content }],
      };
    },
    onStepFinish: (step) => {
      for (const call of step.toolCalls ?? [])
        notes.push(
          `step: ${call.toolName} ${JSON.stringify(call.input ?? {}).slice(0, 160)}`,
        );
    },
  });

  try {
    await agent.generate({ prompt: "Direct the launch film." });
    writeFileSync(join(work, "scenes.json"), JSON.stringify(scenes, null, 2));
    if (!scenes.length) throw new Error("The director wrote no scenes");
    await renderFilm(browser, work, scenes, join(work, "film.mp4"));
    ffmpeg([
      "-i",
      join(work, "film.mp4"),
      "-vf",
      "fps=1/2.5,scale=480:270,tile=4x3",
      "-frames:v",
      "1",
      join(work, "frames.png"),
    ]);
    notes.push(
      spoken,
      `previews: ${previews}`,
      `finished: ${finished ?? "ran out of steps"}`,
      `scenes: ${scenes.map((scene) => `${scene.id}(${scene.kind} ${scene.durationSec}s)`).join(", ")}`,
    );
  } catch (error) {
    notes.push(`error: ${String(error).slice(0, 1500)}`);
  } finally {
    writeFileSync(join(work, "log.txt"), notes.join("\n"));
    await browser.close();
  }
});
