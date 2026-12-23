import { z } from "zod";

export const MAX_REFERENCE_SECONDS = 60;
export const MAX_REFERENCE_SHOTS = 48;

const cue = z.string().trim().min(1).max(400);

export const shotDirectionSchema = z.object({
  camera: cue,
  framing: cue,
  light: cue,
  movement: cue,
  transition: cue,
});

export const accentsSchema = z
  .array(z.object({ atSec: z.number().nonnegative(), cue }))
  .max(96);

export const directionSchema = z.object({
  idea: z.string().trim().min(1).max(800),
  invariants: z.array(cue).min(1).max(12),
  shots: z
    .array(
      shotDirectionSchema.extend({
        startSec: z.number().nonnegative(),
        durationSec: z.number().positive(),
      }),
    )
    .min(1)
    .max(MAX_REFERENCE_SHOTS),
  accents: accentsSchema,
});

export type VideoDirection = z.infer<typeof directionSchema>;

export function referenceTimings(
  cutTimes: readonly number[],
  durationSec: number,
) {
  if (!(durationSec > 0 && durationSec <= MAX_REFERENCE_SECONDS))
    throw new Error(
      `The reference must be at most ${MAX_REFERENCE_SECONDS} seconds long.`,
    );
  if (cutTimes.length >= MAX_REFERENCE_SHOTS)
    throw new Error(
      `The reference has more than ${MAX_REFERENCE_SHOTS} shots.`,
    );
  return [0, ...cutTimes].map((startSec, i) => {
    const end = cutTimes[i] ?? durationSec;
    if (
      !(
        end > startSec &&
        end <= durationSec &&
        Math.round(end * 100) / 100 === end
      )
    )
      throw new Error("The reference has invalid cut times.");
    return { startSec, durationSec: Math.round((end - startSec) * 100) / 100 };
  });
}

const directedCard = z.object({
  durationSec: z.number().positive().max(MAX_REFERENCE_SECONDS),
  direction: directionSchema,
});

export function readDirection(card: unknown): VideoDirection | null {
  const parsed = directedCard.safeParse(card);
  if (!parsed.success) return null;
  const { direction, durationSec } = parsed.data;
  let end = 0;
  for (const shot of direction.shots) {
    if (shot.startSec !== end) return null;
    end = Math.round((end + shot.durationSec) * 100) / 100;
  }
  if (end !== durationSec || direction.accents.some((hit) => hit.atSec >= end))
    return null;
  return direction;
}
