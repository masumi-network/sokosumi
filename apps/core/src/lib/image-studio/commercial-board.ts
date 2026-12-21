import { commercialVideoBriefSchema } from "@sokosumi/soko-bot";
import { TALKING_VIDEO_PRICE } from "@sokosumi/utils";
import { z } from "zod";
import { launchPlanSchema } from "./launch-film";
import { launchMusicSchema } from "./launch-film-score";
import { videoModel } from "./video-catalog";
import {
  creditsPerVideo,
  DEFAULT_VIDEO_MODEL_ID,
  HIGH_QUALITY_ANIMATE_MODEL_ID,
  HIGH_QUALITY_VIDEO_MODEL_ID,
} from "./video-model";

const models = {
  hero: HIGH_QUALITY_VIDEO_MODEL_ID,
  obstacle: DEFAULT_VIDEO_MODEL_ID,
  detail: DEFAULT_VIDEO_MODEL_ID,
  payoff: HIGH_QUALITY_ANIMATE_MODEL_ID,
} as const;

export type Take = keyof typeof models;
export type CommercialLength = 15 | 30;
export const FILM_FPS = 24;

export function commercialShots(seconds: CommercialLength) {
  const order: Take[] =
    seconds === 15
      ? ["hero", "obstacle", "payoff"]
      : ["hero", "obstacle", "detail", "payoff"];
  return order.map((name) => {
    const model = videoModel(models[name]);
    const settings = { durationSeconds: 5, resolution: "768P" };
    return { name, model, settings, credits: creditsPerVideo(model, settings) };
  });
}

export function maxCommercialRetakes(seconds: CommercialLength = 15): number {
  return seconds === 15 ? 2 : 3;
}

export function creditsPerCommercialVideo(seconds: CommercialLength = 15) {
  const shots = commercialShots(seconds);
  const retakeReserve = [...shots]
    .map((shot) => shot.credits)
    .sort((a, b) => b - a)
    .slice(0, maxCommercialRetakes(seconds))
    .reduce((sum, credits) => sum + credits, 0);
  return (
    shots.reduce((sum, shot) => sum + shot.credits, 0) +
    retakeReserve +
    audioCredits(seconds, seconds * 12)
  );
}

function audioCredits(seconds: number, characters: number) {
  return Math.ceil(
    100 *
      (TALKING_VIDEO_PRICE.musicUsd +
        (TALKING_VIDEO_PRICE.voicePer1000CharactersUsd * characters) / 1000 +
        (TALKING_VIDEO_PRICE.captionsPerMinuteUsd * seconds) / 60),
  );
}

const line = z.string().trim().min(1);
export const storySchema = z.object({
  person: line.max(180),
  unfinishedJob: line.max(180),
  obstacle: line.max(180),
  result: line.max(180),
  proof: line.max(32),
  motif: line.max(120),
  continuity: line.max(280),
  hook: line.max(38),
  narration: line.max(360),
  languageCode: z.string().regex(/^[a-z]{2}$/),
  cta: line.max(48),
  music: line.max(120),
  actions: z.object({
    hero: line.max(350),
    obstacle: line.max(350),
    detail: line.max(350),
    payoff: line.max(350),
  }),
});
export type Story = z.infer<typeof storySchema>;

export const briefSchema = z.object({
  ...commercialVideoBriefSchema.shape,
  durationSeconds: commercialVideoBriefSchema.shape.durationSeconds.default(15),
  aspectRatio: commercialVideoBriefSchema.shape.aspectRatio.default("9:16"),
  assetIds: commercialVideoBriefSchema.shape.assetIds.default([]),
  maxCredits: z.number().finite().positive().optional(),
});
export type CommercialBrief = z.output<typeof briefSchema>;

export function commercialEdit(seconds: CommercialLength) {
  const cuts: [Take | "demo" | "proof" | "card", number, number][] =
    seconds === 15
      ? [
          ["hero", 42, 0],
          ["obstacle", 42, 12],
          ["hero", 30, 50],
          ["demo", 54, 0],
          ["proof", 54, 0],
          ["payoff", 78, 10],
          ["card", 60, 0],
        ]
      : [
          // A launch film: the problem takes 7.5s, the real product 14s.
          ["hero", 42, 0],
          ["obstacle", 72, 8],
          ["detail", 66, 12],
          ["demo", 180, 0],
          ["proof", 156, 0],
          ["payoff", 108, 6],
          ["card", 96, 0],
        ];
  let end = 0;
  const timeline = cuts.map(([source, frames, inFrame]) => {
    const start = end;
    end += frames;
    if (source in models && inFrame + frames > 5 * FILM_FPS)
      throw new Error("Commercial edit exceeds source");
    return { source, start, end, inFrame, frames };
  });
  if (end !== seconds * FILM_FPS)
    throw new Error("Commercial edit has the wrong length");
  return timeline;
}

const takeSchema = z.object({
  name: z.enum(["hero", "obstacle", "detail", "payoff"]),
  model: line,
  prompt: line,
  credits: z.number().int().positive(),
  seconds: z.literal(5),
  requestId: line.optional(),
  path: line.optional(),
  sheet: line.optional(),
  movingFrames: z.number().optional(),
  defect: line.optional(),
  defectCategory: line.optional(),
  reviewTokens: z.number().optional(),
});

export const filmSchema = z.object({
  brief: briefSchema,
  story: storySchema,
  colors: z.array(z.string()),
  preview: line,
  planningTokens: z.number(),
  reference: line.optional(),
  processing: z.boolean(),
  /** Shots sent again after the provider failed them; one per film. */
  providerRetries: z.number().int().optional(),
  /** Shots rescued via Vercel AI Gateway video fallback; one per film. */
  gatewayFallbacks: z.number().int().optional(),
  takes: z.array(takeSchema).min(1).max(8),
  /** Set by prep when this commercial is to be a launch film; absent, it is the ordinary edit. */
  launch: launchPlanSchema.optional(),
  /** The music a launch film asked for and what it costs; never part of the film's credits. */
  launchMusic: launchMusicSchema.optional(),
  /** Set once the finished film was watched: what held it back from posting, or null. */
  review: z.object({ blocked: z.string().nullable() }).optional(),
});
export type Film = z.infer<typeof filmSchema>;

export function nextTake(
  brief: CommercialBrief,
  story: Story,
  name: Take,
  correction?: string,
): Film["takes"][number] {
  const shot = commercialShots(brief.durationSeconds).find(
    (s) => s.name === name,
  );
  if (!shot) throw new Error("Unexpected shot");
  const subject =
    name === "hero" || name === "payoff"
      ? "Follow the same fictional adult. " + story.person
      : "Macro cutaway. No people, faces or hands.";
  const prompt = [
    story.continuity,
    "Recurring visual detail: " + story.motif,
    subject,
    story.actions[name],
    "One continuous live-action shot. Keep important action centered and upper third clear. No dialogue, text, logos, product, screens, overlays or cuts.",
    ...(correction ? ["Change only this defect: " + correction] : []),
  ].join(" ");
  return {
    name,
    prompt,
    model: shot.model.endpoint,
    seconds: 5,
    credits: shot.credits,
  };
}

export function filmCredits(film: Film) {
  return (
    audioCredits(film.brief.durationSeconds, film.story.narration.length) +
    film.takes.reduce((sum, t) => sum + t.credits, 0)
  );
}

/**
 * The shot to send again after the provider failed it, once per film. It is
 * the same take, never a new one: a failed request made nothing, so the
 * film's credits and its one retake for a defect stay as they were. Null
 * when the film had its second try or is not waiting on a shot.
 */
export function retryFailedShot(film: Film) {
  const take = film.takes.at(-1)!;
  if (film.providerRetries || film.processing || take.path || take.defect)
    return null;
  film.providerRetries = 1;
  return take;
}

/**
 * The waiting shot to rescue via Vercel AI Gateway when fal fails or refuses
 * it (at most once per film, keeping total shots within the original quote).
 */
export function fallbackFailedShotToGateway(film: Film) {
  const take = film.takes.at(-1)!;
  if (film.gatewayFallbacks || film.processing || take.path || take.defect)
    return null;
  film.gatewayFallbacks = 1;
  return take;
}

/**
 * The next shot to send, or null when the film's footage is done. A faulty
 * take gets one retake while the film's retake reserve lasts; after that the
 * shot is skipped and the edit covers it with another accepted take
 * (`withStandIns`), so one stubborn shot never ends the whole commercial.
 */
export function advanceFilm(film: Film) {
  const seconds = film.brief.durationSeconds;
  const shots = commercialShots(seconds);
  const quote = creditsPerCommercialVideo(seconds);
  const last = film.takes.at(-1)!;
  const sameShotDefects = film.takes.filter(
    (t) => t.name === last.name && t.defect,
  ).length;
  const totalDefects = film.takes.filter((t) => t.defect).length;
  const retake =
    last.defect &&
    sameShotDefects <= 1 &&
    totalDefects <= maxCommercialRetakes(seconds)
      ? filmTake(film, last.name, last.defect)
      : null;
  if (retake && filmCredits(film) + retake.credits <= quote) {
    film.takes.push(retake);
    return retake;
  }
  const following = shots[shots.findIndex((s) => s.name === last.name) + 1];
  if (!following) return null;
  const take = filmTake(film, following.name);
  if (filmCredits(film) + take.credits > quote)
    throw new Error("Commercial exceeds quote");
  film.takes.push(take);
  return take;
}

function filmTake(film: Film, name: Take, correction?: string) {
  const take = nextTake(film.brief, film.story, name, correction);
  // The payoff animates the hero's frame; with the hero skipped it is shot from words.
  if (name === "payoff" && !film.reference) {
    const model = videoModel(HIGH_QUALITY_VIDEO_MODEL_ID);
    take.model = model.endpoint;
    const shot = commercialShots(film.brief.durationSeconds).find(
      (s) => s.name === name,
    )!;
    take.credits = creditsPerVideo(model, shot.settings);
  }
  return take;
}

/** For a skipped shot, the accepted take that stands in: never one beside it in the edit. */
const STAND_INS: Record<Take, Take[]> = {
  hero: ["payoff", "detail", "obstacle"],
  obstacle: ["payoff", "hero", "detail"],
  detail: ["hero", "payoff", "obstacle"],
  payoff: ["hero", "obstacle", "detail"],
};

/**
 * The film's footage with every shot of its edit filled: a shot skipped after
 * its retakes borrows another accepted take. With no accepted take it is left
 * as it is, and the edit reports the missing shot.
 */
export function withStandIns<T>(
  seconds: CommercialLength,
  footage: Partial<Record<Take, T>>,
): Partial<Record<Take, T>> {
  const filled = { ...footage };
  for (const { name } of commercialShots(seconds)) {
    if (filled[name]) continue;
    const standIn = STAND_INS[name].find((other) => footage[other]);
    if (standIn) filled[name] = footage[standIn];
  }
  return filled;
}
