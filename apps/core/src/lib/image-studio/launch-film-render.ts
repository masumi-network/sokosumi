import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page } from "puppeteer-core";
import type { OverlayOptions } from "sharp";
import { runFfmpeg } from "@/lib/ffmpeg";
import { dropJobTempDir, takeJobTempDir } from "@/lib/temp-space";
import { loadFallbackFontRule } from "./creative-harness-renderer";
import {
  LAUNCH_FPS,
  LAUNCH_HEIGHT,
  LAUNCH_MAX_PART_BYTES,
  LAUNCH_WIDTH,
  type LaunchScene,
  type LaunchSpans,
  type LaunchTake,
  launchPartName,
  launchSceneFrames,
} from "./launch-film";
import {
  fitLaunchMusic,
  LAUNCH_BPM,
  type LaunchMusicFit,
  type LaunchMusicMarks,
  type LaunchSound,
  launchCutTimes,
  launchKeyScenes,
  launchMusicGain,
  launchMusicMarks,
  launchMusicShape,
  launchSoundGraph,
  launchSounds,
  launchSoundTrack,
  loudLevelDb,
  wavBytes,
} from "./launch-film-music";
import {
  fitLaunchScore,
  type LaunchScoreCheck,
  type LaunchScoreTimes,
  launchScoreCheck,
  launchScoreMarks,
  launchScoreShift,
  layScoreAsWritten,
} from "./launch-film-score";
import {
  BEAT_SAMPLE_RATE,
  type BeatGrid,
  beatGrid,
  decodeForBeats,
} from "./music-beat";
import { videoMusicMix } from "./talking-video-edit";
import { verifyVideoMaster } from "./video-review";

/**
 * Scene HTML is written by a model from brand page text, so it is untrusted:
 * it is served from memory under this made-up origin, every other request is
 * refused, and the policy below blocks what request interception does not
 * see (sockets, popups, navigation by form). Scripts stay on: a scene may
 * draw its own frame in `window.__seek`.
 */
const SCENE_ORIGIN = "http://launch-film.invalid";
const SCENE_URL = `${SCENE_ORIGIN}/scene.html`;
export const LAUNCH_SCENE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; webrtc 'block'; sandbox allow-scripts allow-same-origin";
const PAGE_LOAD_TIMEOUT_MS = 15_000;
const FRAME_TIMEOUT_MS = 8_000;
const PART_ENCODE_TIMEOUT_MS = 120_000;
const ASSEMBLY_TIMEOUT_MS = 110_000;
/** One encoding for every scene, so the finished parts join without another encode. */
const PART_VIDEO = [
  "-c:v",
  "libx264",
  "-preset",
  "veryfast",
  "-threads",
  "3",
  "-crf",
  "17",
  "-pix_fmt",
  "yuv420p",
  "-video_track_timescale",
  "12288",
];
/** The commercial edit's loudness. */
const LOUDNESS =
  "loudnorm=I=-15:TP=-2:LRA=11,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";

const SEEK = `(seconds) => {
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = seconds * 1000;
  }
  if (typeof window.__seek === "function") window.__seek(seconds);
}`;

export type LaunchAssets = Readonly<Record<string, Uint8Array>>;

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function launchDocument(scene: LaunchScene, fontRule: string): string {
  const html = scene.html ?? "";
  const base = `<style>${fontRule}html,body{margin:0;width:${LAUNCH_WIDTH}px;height:${LAUNCH_HEIGHT}px;overflow:hidden}${
    scene.kind === "footage" ? "html,body{background:transparent}" : ""
  }</style>`;
  return /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (head) => head + base)
    : `<!doctype html><html><head>${base}</head><body>${html}</body></html>`;
}

function contentType(name: string): string {
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.svg$/i.test(name)) return "image/svg+xml";
  return "image/jpeg";
}

/** A page showing one scene, with nothing reachable but the film's own assets. */
async function openScene(
  browser: Browser,
  scene: LaunchScene,
  assets: LaunchAssets,
  fontRule: string,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.createBrowserContext();
  const close = () => context.close().catch(() => undefined);
  try {
    const page = await context.newPage();
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = request.url();
      if (url.startsWith("data:")) return void request.continue();
      if (url === SCENE_URL)
        return void request.respond({
          status: 200,
          contentType: "text/html; charset=utf-8",
          headers: { "content-security-policy": LAUNCH_SCENE_CSP },
          body: launchDocument(scene, fontRule),
        });
      const name = url.startsWith(`${SCENE_ORIGIN}/`)
        ? url.slice(SCENE_ORIGIN.length + 1).split(/[?#]/)[0]!
        : "";
      if (Object.hasOwn(assets, name))
        return void request.respond({
          status: 200,
          contentType: contentType(name),
          body: Buffer.from(assets[name]!),
        });
      void request.abort();
    });
    await page.setViewport({
      width: LAUNCH_WIDTH,
      height: LAUNCH_HEIGHT,
      deviceScaleFactor: 1,
    });
    await page.goto(SCENE_URL, {
      waitUntil: "load",
      timeout: PAGE_LOAD_TIMEOUT_MS,
    });
    await within(
      page.evaluate("document.fonts.ready.then(() => true)"),
      FRAME_TIMEOUT_MS,
      "Loading the scene's fonts",
    );
    return { page, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function frameAt(
  page: Page,
  scene: LaunchScene,
  seconds: number,
): Promise<Uint8Array> {
  await within(
    page.evaluate(`(${SEEK})(${seconds})`),
    FRAME_TIMEOUT_MS,
    `Seeking scene ${scene.id}`,
  );
  return await within(
    page.screenshot({
      captureBeyondViewport: false,
      optimizeForSpeed: true,
      ...(scene.kind === "footage"
        ? { type: "png" as const, omitBackground: true }
        : { type: "jpeg" as const, quality: 92 }),
    }),
    FRAME_TIMEOUT_MS,
    `Drawing scene ${scene.id}`,
  );
}

/**
 * Renders what a scene needs before the footage exists: an html scene as an
 * mp4, a footage scene's overlay as a video with alpha. Frames go from the
 * browser straight into ffmpeg, one at a time, so a long scene never sits in
 * memory.
 */
export async function renderLaunchPart(
  browser: Browser,
  scene: LaunchScene,
  frames: number,
  assets: LaunchAssets,
): Promise<Uint8Array> {
  const name = launchPartName(scene, frames);
  if (!name) throw new Error(`Scene ${scene.id} has nothing to render`);
  const cwd = await takeJobTempDir("launch-part");
  const { page, close } = await openScene(
    browser,
    scene,
    assets,
    await loadFallbackFontRule(),
  );
  try {
    const drawn = (async function* () {
      for (let frame = 0; frame < frames; frame += 1)
        yield await frameAt(page, scene, frame / LAUNCH_FPS);
    })();
    const input = ["-f", "image2pipe", "-framerate", String(LAUNCH_FPS)];
    await runFfmpeg(
      scene.kind === "html"
        ? [
            ...input,
            "-c:v",
            "mjpeg",
            "-i",
            "pipe:0",
            "-frames:v",
            String(frames),
            ...PART_VIDEO,
            name,
          ]
        : [
            ...input,
            "-c:v",
            "png",
            "-i",
            "pipe:0",
            "-frames:v",
            String(frames),
            "-c:v",
            "qtrle",
            name,
          ],
      { cwd, timeoutMs: PART_ENCODE_TIMEOUT_MS, stdin: drawn },
    );
    // Checked on disk: a part this large is never read into memory.
    const { size } = await stat(join(cwd, name));
    if (size > LAUNCH_MAX_PART_BYTES)
      throw new Error(`its rendered part is ${Math.round(size / 1e6)} MB`);
    return await readFile(join(cwd, name));
  } finally {
    await close();
    await dropJobTempDir(cwd);
  }
}

function footageFilter(scene: LaunchScene, frames: number): string {
  return [
    // First: since FFmpeg 7 setpts drops the frame rate, and the encoder takes 25.
    "setpts=PTS-STARTPTS",
    `fps=${LAUNCH_FPS}`,
    `scale=${LAUNCH_WIDTH}:${LAUNCH_HEIGHT}:force_original_aspect_ratio=increase`,
    `crop=${LAUNCH_WIDTH}:${LAUNCH_HEIGHT}`,
    "setsar=1",
    "tpad=stop_mode=clone:stop_duration=2",
    `trim=end_frame=${frames}`,
    ...(scene.grade === "bw"
      ? ["hue=s=0", "eq=contrast=1.15:brightness=0.03"]
      : []),
  ].join(",");
}

export type LaunchTakes = Partial<Record<LaunchTake, Uint8Array>>;

const SHEET_CELL = { width: 480, height: 270 };
const SHEET_LABEL = 26;
const SHEET_COLUMNS = 4;

/** One moment of a footage scene: the shot when it exists, else a grey frame, under the scene's overlay. */
async function footageMoment(
  cwd: string,
  scene: LaunchScene,
  seconds: number,
  shot: boolean,
  overlay: Uint8Array | null,
): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  let base: Buffer;
  if (shot) {
    await runFfmpeg(
      [
        "-ss",
        String((scene.takeStartSec ?? 0) + seconds),
        "-i",
        `take-${scene.take}.mp4`,
        "-vf",
        footageFilter(scene, 1),
        "-frames:v",
        "1",
        "moment.png",
      ],
      { cwd, timeoutMs: 30_000 },
    );
    base = await readFile(join(cwd, "moment.png"));
  } else {
    base = await sharp({
      create: {
        width: LAUNCH_WIDTH,
        height: LAUNCH_HEIGHT,
        channels: 3,
        background: "#555",
      },
    })
      .png()
      .toBuffer();
  }
  return overlay
    ? await sharp(base)
        .composite([{ input: Buffer.from(overlay) }])
        .png()
        .toBuffer()
    : base;
}

/**
 * A labelled sheet of one or two moments of every scene, for the director to
 * look at. A shot that is not filmed yet shows as a grey frame.
 */
export async function launchPreviewSheet(
  browser: Browser,
  scenes: LaunchScene[],
  assets: LaunchAssets,
  takes: LaunchTakes,
): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const { ensureBundledFontconfig } = await import("@/lib/fontconfig");
  ensureBundledFontconfig();
  const fontRule = await loadFallbackFontRule();
  const cwd = await takeJobTempDir("launch-preview");
  try {
    for (const [take, bytes] of Object.entries(takes))
      await writeFile(join(cwd, `take-${take}.mp4`), bytes);
    const tiles: OverlayOptions[] = [];
    const starts = launchSceneFrames(scenes);
    let placed = 0;
    for (const [index, scene] of scenes.entries()) {
      const moments = (scene.durationSec < 1.2 ? [0.5] : [0.15, 0.85]).map(
        (part) => part * scene.durationSec,
      );
      const opened = scene.html?.trim()
        ? await openScene(browser, scene, assets, fontRule)
        : null;
      try {
        for (const seconds of moments) {
          const drawn = opened
            ? await frameAt(opened.page, scene, seconds)
            : null;
          const shot =
            scene.kind === "footage"
              ? await footageMoment(
                  cwd,
                  scene,
                  seconds,
                  Boolean(scene.take && takes[scene.take]),
                  drawn,
                )
              : Buffer.from(drawn!);
          const waiting =
            scene.kind === "footage" && !(scene.take && takes[scene.take])
              ? " · shot not filmed yet"
              : "";
          const label = Buffer.from(
            `<svg width="${SHEET_CELL.width}" height="${SHEET_LABEL}"><rect width="100%" height="100%" fill="#111"/><text x="8" y="18" font-family="Inter, sans-serif" font-size="14" fill="#fff">${scene.id} · ${scene.kind} · film ${(starts[index]!.start / LAUNCH_FPS + seconds).toFixed(1)}s · scene ${scene.durationSec}s${waiting}</text></svg>`,
          );
          const left = (placed % SHEET_COLUMNS) * SHEET_CELL.width;
          const top =
            Math.floor(placed / SHEET_COLUMNS) *
            (SHEET_CELL.height + SHEET_LABEL);
          placed += 1;
          tiles.push(
            {
              input: await sharp(shot)
                .resize(SHEET_CELL.width, SHEET_CELL.height)
                .toBuffer(),
              left,
              top: top + SHEET_LABEL,
            },
            { input: label, left, top },
          );
        }
      } finally {
        await opened?.close();
      }
    }
    return await sharp({
      create: {
        width: SHEET_CELL.width * SHEET_COLUMNS,
        height:
          Math.ceil(placed / SHEET_COLUMNS) * (SHEET_CELL.height + SHEET_LABEL),
        channels: 3,
        background: "#000",
      },
    })
      .composite(tiles)
      .jpeg({ quality: 82 })
      .toBuffer();
  } finally {
    await dropJobTempDir(cwd);
  }
}

/** Of the assembly's time, what the designed sound must leave for the plain mix. */
const PLAIN_MIX_RESERVE_MS = 15_000;
/** The least time worth starting the designed sound with. */
const DESIGNED_SOUND_MIN_MS = 10_000;
/** The most the designed sound may take, however much time is left: the plain mix keeps the rest. */
const DESIGNED_SOUND_MAX_MS = 20_000;

/** Holds the made sounds and the closing music under the peak the loudness pass aims for. */
const CEILING = "alimiter=limit=0.75:level=disabled";

export interface LaunchSoundPlan {
  /** The music's measured beat, or null when none was found. */
  beat: BeatGrid | null;
  fit: LaunchMusicFit | null;
  musicSeconds: number;
  sounds: LaunchSound[];
  /** The cut the music's bar is laid on: the pivot's, else the film's start. */
  anchor: number;
  /** Where the music turns in the film, which the mix's shape follows. */
  marks: LaunchMusicMarks;
  /** What the music is multiplied by to sit under this voice. */
  gain: number;
  /**
   * For a score written to the film's times: what it measured where the film
   * turns, and whether its drop was laid on the pivot's cut (`laid`) or the
   * whole score as it was written.
   */
  score?: LaunchScoreCheck & { laid: boolean };
}

/** Measures a film's music and voice and decides how the music is laid under the cuts. */
export async function launchSoundPlan(input: {
  scenes: LaunchScene[];
  seconds: number;
  spans: LaunchSpans;
  music: Uint8Array;
  /** The film's voice: the music's level is set against it. */
  voice?: Uint8Array;
  /** The times the music was written to, when it is a score. */
  score?: LaunchScoreTimes;
  /** How long reading the music may take. */
  timeoutMs?: number;
}): Promise<LaunchSoundPlan> {
  const startedAt = Date.now();
  const samples = await decodeForBeats(input.music, input.timeoutMs);
  const voice = input.voice
    ? await decodeForBeats(
        input.voice,
        input.timeoutMs === undefined
          ? undefined
          : input.timeoutMs - (Date.now() - startedAt),
      )
    : null;
  const beat = beatGrid(samples, LAUNCH_BPM);
  const pivot = launchKeyScenes(input.scenes, input.spans).pivot;
  const anchor = pivot === null ? 0 : launchCutTimes(input.scenes)[pivot]!;
  // A score whose drop was found is laid with it on the pivot's cut. Any
  // other score is laid as it was written, starting `lead` into the film and
  // moved by whole beats so its pivot is on that cut too. Either way the mix
  // is shaped where the score turns, so the film has one lift.
  const check = input.score
    ? launchScoreCheck(samples, BEAT_SAMPLE_RATE, input.score)
    : null;
  const scoreFit =
    input.score && check?.followed && check.dropAt !== null && pivot !== null
      ? fitLaunchScore(beat, input.score, check.dropAt, anchor)
      : null;
  const shift = input.score
    ? launchScoreShift(input.score, pivot === null ? null : anchor)
    : 0;
  const asWritten = input.score
    ? layScoreAsWritten(beat, input.score, shift)
    : null;
  return {
    beat,
    fit: scoreFit ?? asWritten ?? fitLaunchMusic(beat, anchor),
    ...(check ? { score: { ...check, laid: scoreFit !== null } } : {}),
    musicSeconds: samples.length / BEAT_SAMPLE_RATE,
    sounds: launchSounds(input.scenes, input.seconds, input.spans),
    anchor,
    marks: input.score
      ? launchScoreMarks(
          input.score,
          scoreFit ? anchor - input.score.pivot : shift,
        )
      : launchMusicMarks(input.scenes, input.spans, input.seconds),
    gain: launchMusicGain(
      loudLevelDb(samples, BEAT_SAMPLE_RATE),
      voice && loudLevelDb(voice, BEAT_SAMPLE_RATE),
    ),
  };
}

/**
 * Cuts the finished film from its pre-rendered parts and the footage. Only
 * the footage scenes are encoded, one at a time (cut, graded, under their
 * overlay); the html parts are joined as they are, so the cut is short enough
 * for a settlement and never decodes more than one scene at once. The voice
 * is mixed over the music with the commercial's loudness.
 */
export async function assembleLaunchFilm(input: {
  scenes: LaunchScene[];
  seconds: number;
  /**
   * Rendered parts by `launchPartName`: held already, or read one at a time
   * as the cut reaches them, so they never all sit in memory together.
   */
  parts:
    | ReadonlyMap<string, Uint8Array>
    | ((name: string) => Promise<Uint8Array | null>);
  takes: LaunchTakes;
  voice: Uint8Array;
  music: Uint8Array | null;
  /**
   * Fit the music to the cuts, shape it to the film's parts and add the made
   * sounds. Left out, or when it fails, the voice is mixed over the music
   * as it came.
   */
  sound?: {
    spans: LaunchSpans;
    /** The times the music was written to, when it is a score: see `launchSoundPlan`. */
    score?: LaunchScoreTimes;
    onPlan?: (plan: LaunchSoundPlan) => void;
    onFallback?: (error: unknown) => void;
  };
  /** The whole cut's time limit; a settlement gives less than the default. */
  timeoutMs?: number;
}): Promise<Uint8Array> {
  const cwd = await takeJobTempDir("launch-film");
  const deadline = Date.now() + (input.timeoutMs ?? ASSEMBLY_TIMEOUT_MS);
  const read = async (name: string) =>
    typeof input.parts === "function"
      ? await input.parts(name)
      : (input.parts.get(name) ?? null);
  const run = (args: string[], until = deadline) =>
    runFfmpeg(["-xerror", ...args], {
      cwd,
      timeoutMs: Math.max(1, until - Date.now()),
    });
  try {
    const list: string[] = [];
    const counts = launchSceneFrames(input.scenes);
    for (const [index, scene] of input.scenes.entries()) {
      const frames = counts[index]!.frames;
      const name = launchPartName(scene, frames);
      if (Date.now() >= deadline) throw new Error("The cut ran out of time");
      const part = name ? await read(name) : null;
      if (name && !part) throw new Error(`Scene ${scene.id} was not rendered`);
      const file = `s${index}.mp4`;
      list.push(`file '${file}'`);
      if (scene.kind === "html") {
        await writeFile(join(cwd, file), part!);
        continue;
      }
      const take = scene.take && input.takes[scene.take];
      if (!take) throw new Error(`Shot ${scene.take} is missing`);
      await writeFile(join(cwd, "take.mp4"), take);
      const shot = ["-ss", String(scene.takeStartSec ?? 0), "-i", "take.mp4"];
      const out = ["-an", "-frames:v", String(frames), ...PART_VIDEO, file];
      if (!part) {
        await run([...shot, "-vf", footageFilter(scene, frames), ...out]);
        continue;
      }
      await writeFile(join(cwd, "overlay.mov"), part);
      await run([
        ...shot,
        "-i",
        "overlay.mov",
        "-filter_complex",
        `[0:v]${footageFilter(scene, frames)}[b];[1:v]fps=${LAUNCH_FPS},format=rgba[o];[b][o]overlay=eof_action=repeat:format=auto[v]`,
        "-map",
        "[v]",
        ...out,
      ]);
    }
    await writeFile(join(cwd, "list.txt"), list.join("\n"));
    await writeFile(join(cwd, "voice.mp3"), input.voice);
    const voice = `[1:a]aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=${input.seconds}[voice]`;
    if (input.music) await writeFile(join(cwd, "music.wav"), input.music);
    const file = join(cwd, "film.mp4");
    const mux = async (graph: string[], sounds: boolean, until = deadline) => {
      await writeFile(join(cwd, "graph.txt"), graph.join(";"));
      await run(
        [
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          "list.txt",
          "-i",
          "voice.mp3",
          ...(input.music ? ["-i", "music.wav"] : []),
          ...(sounds ? ["-i", "sounds.wav"] : []),
          "-filter_complex_script",
          "graph.txt",
          "-map",
          "0:v",
          "-map",
          "[audio]",
          "-c:v",
          "copy",
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-t",
          String(input.seconds),
          "-movflags",
          "+faststart",
          "film.mp4",
        ],
        until,
      );
    };
    // The beat-fitted, shaped sound first; anything wrong with it, the master
    // it made included, and the film gets the plain mix it always had, for
    // which time is kept back.
    let designed = false;
    if (
      input.music &&
      input.sound &&
      deadline - Date.now() > PLAIN_MIX_RESERVE_MS + DESIGNED_SOUND_MIN_MS
    ) {
      const until = Math.min(
        deadline - PLAIN_MIX_RESERVE_MS,
        Date.now() + DESIGNED_SOUND_MAX_MS,
      );
      try {
        const report = await launchSoundPlan({
          scenes: input.scenes,
          seconds: input.seconds,
          spans: input.sound.spans,
          music: input.music,
          voice: input.voice,
          ...(input.sound.score ? { score: input.sound.score } : {}),
          timeoutMs: until - Date.now(),
        });
        await writeFile(
          join(cwd, "sounds.wav"),
          wavBytes(launchSoundTrack(report.sounds, input.seconds)),
        );
        await mux(
          [
            voice,
            ...launchSoundGraph({
              voice: "voice",
              music: "2:a",
              sounds: "3:a",
              seconds: input.seconds,
              musicSeconds: report.musicSeconds,
              fit: report.fit,
              shape: launchMusicShape(
                report.marks,
                input.sound.spans,
                input.seconds,
              ),
              gain: report.gain,
              ...(report.score ? { once: true } : {}),
            }),
            `[mix]${LOUDNESS},${CEILING}[audio]`,
          ],
          true,
          until,
        );
        await verifyVideoMaster(file, input.seconds, LAUNCH_FPS);
        designed = true;
        input.sound.onPlan?.(report);
      } catch (error) {
        input.sound.onFallback?.(error);
      }
    }
    if (!designed) {
      await mux(
        input.music
          ? [
              voice,
              ...videoMusicMix({
                voice: "voice",
                music: "2:a",
                seconds: input.seconds,
                hasVoice: true,
              }),
              `[mix]${LOUDNESS}[audio]`,
            ]
          : [voice, `[voice]${LOUDNESS}[audio]`],
        false,
      );
      await verifyVideoMaster(file, input.seconds, LAUNCH_FPS);
    }
    return await readFile(file);
  } finally {
    await dropJobTempDir(cwd);
  }
}

const STRIP_HEIGHT = 1400;
const STRIP_COUNT = 4;

/** The files a film's scenes may load, and how the brief lists them. */
export async function launchAssetSet(input: {
  page: Uint8Array | null;
  /** A PNG of the brand's logo. */
  logo: Uint8Array | null;
}): Promise<{ assets: LaunchAssets; lines: string[] }> {
  const { default: sharp } = await import("sharp");
  const assets: Record<string, Uint8Array> = {};
  const lines: string[] = [];
  if (input.page) {
    const { width, height } = await sharp(input.page).metadata();
    assets["page.jpg"] = input.page;
    lines.push(`./page.jpg (the real product page, ${width}x${height}px)`);
  }
  if (input.logo) {
    const { width, height } = await sharp(input.logo).metadata();
    assets["logo.png"] = input.logo;
    lines.push(
      `./logo.png (the brand's logo, ${width}x${height}px, transparent background)`,
    );
  }
  return { assets, lines };
}

/** The product page cut into strips the director can read. */
export async function launchPageStrips(
  page: Uint8Array,
): Promise<{ label: string; png: Uint8Array }[]> {
  const { default: sharp } = await import("sharp");
  const { width = 1, height = 0 } = await sharp(page).metadata();
  const strips: { label: string; png: Uint8Array }[] = [];
  for (
    let top = 0;
    top < height && strips.length < STRIP_COUNT;
    top += STRIP_HEIGHT
  )
    strips.push({
      label: `page.jpg from y=${top}px (shown at reduced size)`,
      png: await sharp(page)
        .extract({
          left: 0,
          top,
          width,
          height: Math.min(STRIP_HEIGHT, height - top),
        })
        .resize({ width: 1100 })
        .png()
        .toBuffer(),
    });
  return strips;
}
