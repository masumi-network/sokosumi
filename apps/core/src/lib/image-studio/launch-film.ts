import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * A launch film: a script written to a six-part arc (hook, build up, pivot,
 * problem, convergence, reveal), directed as fast-cut HTML scenes rendered
 * frame by frame and mixed with a few generated shots. No captions: the type
 * on screen is the picture. This file holds what a film must be (schemas and
 * checks) and its saved state; `launch-film-script.ts` writes the script,
 * `launch-film-director.ts` directs and pre-renders, `launch-film-render.ts`
 * draws frames and assembles the film.
 */

export const LAUNCH_WIDTH = 1920;
export const LAUNCH_HEIGHT = 1080;
/** The commercial's frame rate (`FILM_FPS`); a test keeps the two equal. */
export const LAUNCH_FPS = 24;
export const LAUNCH_TAKES = ["hero", "obstacle", "detail", "payoff"] as const;
export type LaunchTake = (typeof LAUNCH_TAKES)[number];
export const LAUNCH_TAKE_SECONDS = 5;
export const LAUNCH_MAX_FOOTAGE_SECONDS = 9;
/** Seconds the film keeps after the last spoken word, for the closing card. */
export const LAUNCH_CLOSING_SECONDS = 2.5;
/** The voice ends no earlier than this before the film does, so it fills the film. */
export const LAUNCH_MAX_SILENT_END_SECONDS = 5;
/** A new picture at least this often, on average. */
export const LAUNCH_MAX_AVERAGE_SCENE_SECONDS = 1.7;
export const LAUNCH_MAX_SCENE_SECONDS = 3.5;
export const LAUNCH_MAX_LAST_SCENE_SECONDS = 5;
/** What the voice measured on the lab's films, to size a first draft. */
export const LAUNCH_WORDS_PER_SECOND = 2.8;

export const LAUNCH_SECTIONS = [
  "hook",
  "buildUp",
  "pivot",
  "problem",
  "convergence",
  "reveal",
] as const;

export const launchScriptSchema = z.object({
  hook: z.string().trim().min(1).max(160),
  buildUp: z.string().trim().min(1).max(260),
  pivot: z.string().trim().min(1).max(160),
  problem: z.string().trim().min(1).max(220),
  convergence: z.string().trim().min(1).max(280),
  reveal: z.string().trim().min(1).max(160),
});
export type LaunchScript = z.infer<typeof launchScriptSchema>;

export const launchWordSchema = z.object({
  word: z.string(),
  start: z.number(),
  end: z.number(),
});
export type LaunchWord = z.infer<typeof launchWordSchema>;

export const launchSceneSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{1,24}$/),
  kind: z.enum(["html", "footage"]),
  durationSec: z.number().min(0.4).max(LAUNCH_MAX_LAST_SCENE_SECONDS),
  /** A full document for an html scene; an optional transparent overlay for footage. */
  html: z.string().max(30_000).optional(),
  take: z.enum(LAUNCH_TAKES).optional(),
  takeStartSec: z.number().min(0).max(4.5).optional(),
  /** Footage only: black and white with more contrast, like archive film. */
  grade: z.enum(["bw", "none"]).optional(),
  /**
   * The sound on the cut into this scene: "hit" for a moment the film turns
   * on, "soft" for a tick, "none" for silence. Left out, the film chooses.
   */
  accent: z.enum(["hit", "soft", "none"]).optional(),
  /** Last scene only: seconds into it at which the logo appears. */
  logoAtSec: z.number().min(0).max(LAUNCH_MAX_LAST_SCENE_SECONDS).optional(),
  note: z.string().max(200).optional(),
});
export type LaunchScene = z.infer<typeof launchSceneSchema>;

export const launchSpendSchema = z.object({
  usd: z.number(),
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  outputTokens: z.number(),
  /** Model calls: script drafts and director steps. */
  steps: z.number(),
  previews: z.number(),
  /** Scenes replaced after the first full write. */
  revisions: z.number(),
});
export type LaunchSpend = z.infer<typeof launchSpendSchema>;

export function noLaunchSpend(): LaunchSpend {
  return {
    usd: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    steps: 0,
    previews: 0,
    revisions: 0,
  };
}

/** What prep keeps on the film; never rewritten afterwards. */
export const launchPlanSchema = z.object({
  script: launchScriptSchema,
  /** Blob pathname of the spoken script. */
  voice: z.string().min(1),
  words: z.array(launchWordSchema).min(1),
  /** What the director is told about the brand and the film. */
  brief: z.string().min(1),
});
export type LaunchPlan = z.infer<typeof launchPlanSchema>;

/**
 * What became of a commercial's launch film, on the job's settings as
 * `launchFilm`. It is the one record of whether the delivered edit is the
 * launch film: settlement writes it, the review of the finished film reads it.
 */
export const launchOutcomeSchema = z.object({
  /** When the cut first started. A cut that died leaves this and no `delivered`. */
  cutStartedAt: z.number().optional(),
  /** True when the delivered edit is the launch film, false when it is the ordinary edit. */
  delivered: z.boolean().optional(),
  /** When the film's stored parts were removed. */
  cleanedAt: z.number().optional(),
});
export type LaunchOutcome = z.infer<typeof launchOutcomeSchema>;

/** The stored outcome of a job's launch film; empty when none was recorded. */
export function readLaunchOutcome(settings: unknown): LaunchOutcome {
  const record =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).launchFilm
      : undefined;
  const parsed = launchOutcomeSchema.safeParse(record);
  return parsed.success ? parsed.data : {};
}

/**
 * The director's checkpoint, saved after every accepted change. `rendered`
 * lists the parts in the store by `launchPartName`.
 */
export const launchStateSchema = z.object({
  status: z.enum(["directing", "rendering", "ready", "failed"]),
  failure: z.string().optional(),
  startedAt: z.number(),
  scenes: z.array(launchSceneSchema),
  /** The saved preview sheet shows the scenes as they are now. */
  previewed: z.boolean(),
  finished: z.string().nullable(),
  /** Why the last call was not accepted, shown to the director once. */
  problems: z.array(z.string()),
  rendered: z.array(z.string()),
  spend: launchSpendSchema,
  framesRendered: z.number(),
  renderMs: z.number(),
  /** When a run last saved it: the cron takes the film left alone longest first. */
  advancedAt: z.number().optional(),
  /** A model step that was started and not yet paid off: what it may cost at most. */
  pendingStepUsd: z.number().optional(),
});
export type LaunchState = z.infer<typeof launchStateSchema>;

/** Why a film that no director run got to in time failed. */
export const LAUNCH_NEVER_REACHED = "No director run reached the film in time.";

/** An overlay with alpha is stored uncompressed between frames: past this it is not a film part. */
export const LAUNCH_MAX_PART_BYTES = 96 * 1024 * 1024;

export function newLaunchState(spend: LaunchSpend, now: number): LaunchState {
  return {
    status: "directing",
    startedAt: now,
    scenes: [],
    previewed: false,
    finished: null,
    problems: [],
    rendered: [],
    spend,
    framesRendered: 0,
    renderMs: 0,
  };
}

export function addLaunchSpend(
  total: LaunchSpend,
  more: Partial<LaunchSpend>,
): void {
  for (const key of Object.keys(more) as (keyof LaunchSpend)[])
    total[key] += more[key] ?? 0;
}

export function launchScriptText(script: LaunchScript): string {
  return LAUNCH_SECTIONS.map((section) => script[section]).join(" ");
}

export type LaunchSection = (typeof LAUNCH_SECTIONS)[number];
export type LaunchSpans = Record<LaunchSection, { start: number; end: number }>;

/** When each section of the script is spoken, from the word timings. */
export function launchSectionSpans(
  script: LaunchScript,
  words: LaunchWord[],
): LaunchSpans {
  let index = 0;
  return Object.fromEntries(
    LAUNCH_SECTIONS.map((section) => {
      const count = script[section].split(/\s+/).length;
      const first = words[Math.min(index, words.length - 1)]!;
      const last = words[Math.min(index + count, words.length) - 1]!;
      index += count;
      return [section, { start: first.start, end: last.end }];
    }),
  ) as LaunchSpans;
}

/** The same, as lines a model reads. */
export function launchSectionTimes(
  script: LaunchScript,
  words: LaunchWord[],
): string[] {
  const spans = launchSectionSpans(script, words);
  return LAUNCH_SECTIONS.map(
    (section) =>
      `${section} ${spans[section].start.toFixed(2)}-${spans[section].end.toFixed(2)}s: "${script[section]}"`,
  );
}

function namesBrand(text: string, brand: string): boolean {
  const name = brand.trim();
  if (name.length < 2) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
    "iu",
  ).test(text);
}

/** What is wrong with a script before it is spoken. */
export function launchScriptProblems(
  script: LaunchScript,
  brandName: string,
): string[] {
  const named = LAUNCH_SECTIONS.slice(0, -1).filter((section) =>
    namesBrand(script[section], brandName),
  );
  return named.length
    ? [`The brand is named before the reveal (${named.join(", ")}).`]
    : [];
}

/** When the voice of a film of `seconds` may end. */
export function launchVoiceWindow(seconds: number): {
  earliest: number;
  latest: number;
} {
  return {
    earliest: seconds - LAUNCH_MAX_SILENT_END_SECONDS,
    latest: seconds - LAUNCH_CLOSING_SECONDS,
  };
}

/** What is wrong with a spoken script: it must fill the film and leave the closing card. */
export function launchVoiceProblems(
  script: LaunchScript,
  words: LaunchWord[],
  seconds: number,
): string[] {
  if (!words.length) return ["The voice came back without word timings."];
  const { earliest, latest } = launchVoiceWindow(seconds);
  const end = words.at(-1)!.end;
  if (end >= earliest && end <= latest) return [];
  const rate = words.length / end;
  const off = end > latest ? end - latest : earliest - end;
  // Aim inside the window, not at its edge.
  const count = Math.max(1, Math.ceil((off + 0.8) * rate));
  return [
    end > latest
      ? `Spoken, it runs ${end.toFixed(1)}s; it must end by ${latest.toFixed(1)}s. Cut about ${count} words, from the longest sections first.`
      : `Spoken, it runs only ${end.toFixed(1)}s; the voice must fill the film and end between ${earliest.toFixed(1)}s and ${latest.toFixed(1)}s. Add about ${count} words, to the build up and the convergence first.`,
    ...launchSectionTimes(script, words),
  ];
}

/** What is wrong with a film's scenes. An empty list means they may be rendered. */
export function launchSceneProblems(
  scenes: LaunchScene[],
  seconds: number,
): string[] {
  const found: string[] = [];
  if (!scenes.length) return ["The film has no scenes."];
  const total = scenes.reduce((sum, scene) => sum + scene.durationSec, 0);
  if (Math.abs(total - seconds) > 0.05)
    found.push(`Scenes add up to ${total.toFixed(2)}s, not ${seconds}s.`);
  const footage = scenes
    .filter((scene) => scene.kind === "footage")
    .reduce((sum, scene) => sum + scene.durationSec, 0);
  if (footage > LAUNCH_MAX_FOOTAGE_SECONDS)
    found.push(
      `Footage runs ${footage.toFixed(1)}s (max ${LAUNCH_MAX_FOOTAGE_SECONDS}s).`,
    );
  if (total / scenes.length > LAUNCH_MAX_AVERAGE_SCENE_SECONDS)
    found.push(
      `${scenes.length} scenes average ${(total / scenes.length).toFixed(1)}s each; cut faster (at least ${Math.ceil(seconds / LAUNCH_MAX_AVERAGE_SCENE_SECONDS)} scenes).`,
    );
  for (const [index, scene] of scenes.entries()) {
    const last = index === scenes.length - 1;
    if (!last && scene.durationSec > LAUNCH_MAX_SCENE_SECONDS)
      found.push(
        `${scene.id}: ${scene.durationSec}s is too long (max ${LAUNCH_MAX_SCENE_SECONDS}s before the closing card).`,
      );
    if (Math.round(scene.durationSec * LAUNCH_FPS) < 1)
      found.push(`${scene.id}: shorter than one frame.`);
    if (scene.kind === "html" && !scene.html?.trim())
      found.push(`${scene.id}: an html scene needs html.`);
    if (scene.kind === "footage" && !scene.take)
      found.push(`${scene.id}: a footage scene needs a take.`);
    if (
      scene.kind === "footage" &&
      (scene.takeStartSec ?? 0) + scene.durationSec > LAUNCH_TAKE_SECONDS + 0.01
    )
      found.push(`${scene.id}: runs past the end of the 5s shot.`);
  }
  if (new Set(scenes.map((scene) => scene.id)).size !== scenes.length)
    found.push("Scene ids must be unique.");
  return found;
}

/**
 * Each scene's first frame and frame count. Cuts sit on the frame nearest to
 * their time, so rounding never adds up to a film of the wrong length.
 */
export function launchSceneFrames(
  scenes: LaunchScene[],
): { start: number; frames: number }[] {
  let at = 0;
  return scenes.map((scene) => {
    const start = Math.round(at * LAUNCH_FPS);
    at += scene.durationSec;
    return { start, frames: Math.round(at * LAUNCH_FPS) - start };
  });
}

/**
 * The stored name of what a scene needs rendered before the footage exists:
 * an html scene's video, or a footage scene's transparent overlay. Null for
 * footage without an overlay. The name changes with anything that changes
 * the frames, so a revised scene never reuses an old part.
 */
export function launchPartName(
  scene: LaunchScene,
  frames: number,
): string | null {
  if (!scene.html?.trim()) return null;
  const hash = createHash("sha256")
    .update(JSON.stringify([scene.kind, scene.html, frames, LAUNCH_FPS]))
    .digest("hex")
    .slice(0, 20);
  return scene.kind === "html" ? `part-${hash}.mp4` : `overlay-${hash}.mov`;
}

/** The parts a film's scenes need, in order, without repeats. */
export function launchPartsNeeded(
  scenes: LaunchScene[],
): { scene: LaunchScene; frames: number; name: string }[] {
  const counts = launchSceneFrames(scenes);
  const seen = new Set<string>();
  const needed: { scene: LaunchScene; frames: number; name: string }[] = [];
  for (const [index, scene] of scenes.entries()) {
    const frames = counts[index]!.frames;
    const name = launchPartName(scene, frames);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    needed.push({ scene, frames, name });
  }
  return needed;
}

/** Where a film's script, checkpoint and parts are kept: Blob in production, a folder in the lab. */
export interface LaunchStore {
  get(name: string): Promise<Uint8Array | null>;
  put(name: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Removes one object; a missing one is not an error. */
  delete?(name: string): Promise<void>;
}

export const LAUNCH_STATE_NAME = "state.json";
export const LAUNCH_VOICE_NAME = "voice.mp3";
/** After this long without a ready film the commercial is cut the ordinary way. */
export const LAUNCH_GIVE_UP_MS = 25 * 60_000;
export const LAUNCH_SHEET_NAME = "sheet.jpg";

export async function readLaunchState(
  store: LaunchStore,
): Promise<LaunchState | null> {
  const bytes = await store.get(LAUNCH_STATE_NAME);
  if (!bytes) return null;
  const parsed = launchStateSchema.safeParse(
    JSON.parse(Buffer.from(bytes).toString("utf8")),
  );
  return parsed.success ? parsed.data : null;
}

export async function saveLaunchState(
  store: LaunchStore,
  state: LaunchState,
): Promise<void> {
  state.advancedAt = Date.now();
  await store.put(
    LAUNCH_STATE_NAME,
    Buffer.from(JSON.stringify(state)),
    "application/json",
  );
}

/** Removes a film's checkpoint, voice, preview and parts once nothing reads them any more. */
export async function clearLaunchStore(store: LaunchStore): Promise<void> {
  if (!store.delete) return;
  const state = await readLaunchState(store).catch(() => null);
  const names = new Set([
    ...(state?.rendered ?? []),
    ...(state ? launchPartsNeeded(state.scenes).map((part) => part.name) : []),
    LAUNCH_SHEET_NAME,
    LAUNCH_VOICE_NAME,
    LAUNCH_STATE_NAME,
  ]);
  for (const name of names) await store.delete(name);
}

/** A launch film is made only for a weekly CMO commercial of this shape, and only while switched on. */
export function launchFilmApplies(input: {
  weekly: boolean;
  durationSeconds: number;
  aspectRatio: string;
  switch: "on" | "off";
}): boolean {
  return (
    input.switch === "on" &&
    input.weekly &&
    input.durationSeconds === 30 &&
    input.aspectRatio === "16:9"
  );
}

/** What the writer and the director are told about the film and its brand. */
export function launchBrief(input: {
  seconds: number;
  purpose: string;
  brandName: string;
  /** The brand's address as it closes the film, without scheme. */
  domain: string | null;
  look: string;
  /** One line per file the scenes may load. */
  assets: string[];
  shots: Partial<Record<LaunchTake, string>>;
  /** Words about the brand: the only facts the film may use. */
  facts: string;
}): string {
  return [
    `Film length: exactly ${input.seconds} seconds.`,
    `What the film is for: ${input.purpose}`,
    `Brand: ${input.brandName}${input.domain ? ` (closing card domain: ${input.domain})` : ""}`,
    `Brand look: ${input.look || "unknown"}`,
    `Assets:\n${input.assets.map((asset) => `- ${asset}`).join("\n") || "- none"}`,
    `Footage shots (${LAUNCH_TAKE_SECONDS}s each, silent): ${LAUNCH_TAKES.map((take) => `${take}: ${input.shots[take] ?? ""}`).join(" | ")}`,
    `Words about the brand (the only facts you may use):\n${input.facts.slice(0, 2500)}`,
  ].join("\n\n");
}
