import { z } from "zod";
import type { VideoFormatCard, VideoSoundCard } from "./cards";
import { referenceTimings, type VideoDirection } from "./direction";

export const storySchema = z.object({
  styles: z
    .array(
      z.enum([
        "ugc",
        "commercial",
        "product_demo",
        "tutorial",
        "sketch",
        "design",
        "story",
      ]),
    )
    .min(1)
    .max(4),
  channels: z
    .array(z.enum(["tiktok", "instagram", "youtube", "linkedin", "ads"]))
    .min(1)
    .max(5),
  narration: z.enum(["on_camera", "voiceover", "silent", "mixed"]),
  moments: z
    .array(
      z.object({
        startSec: z.number().nonnegative(),
        role: z.enum([
          "hook",
          "setup",
          "action",
          "proof",
          "reveal",
          "payoff",
          "close",
        ]),
        action: z.string().trim().min(1).max(250),
      }),
    )
    .min(3)
    .max(5),
});

type Story = z.infer<typeof storySchema>;
type Timing = ReturnType<typeof referenceTimings>[number];
const round = (time: number) => Math.round(time * 100) / 100;

export function readStory(card: unknown, duration: number): Story | null {
  const story = z.object({ story: storySchema }).safeParse(card).data?.story;
  if (!story) return null;
  const moments = story.moments.map((m) => ({
    ...m,
    startSec: round(m.startSec),
  }));
  if (
    moments[0]!.startSec !== 0 ||
    moments.some(
      (m, i) => (moments[i + 1]?.startSec ?? duration) - m.startSec < 0.1,
    )
  )
    return null;
  return { ...story, moments };
}

function sourceWindows(
  timings: Timing[],
  duration: number,
  story: Story | null,
) {
  if (story)
    return referenceTimings(
      story.moments.slice(1).map((m) => m.startSec),
      duration,
    );
  if (
    timings.length >= 3 &&
    timings.length <= 5 &&
    timings.every((t) => t.durationSec >= 0.1)
  )
    return timings;
  // Old cards have no narrative markers. Stay near real cuts when possible,
  // but do not spend the whole edit on a single cluster of flashes.
  const count = duration < 12 ? 3 : duration > 20 || timings.length > 8 ? 5 : 4;
  const step = duration / count;
  const cuts = Array.from({ length: count - 1 }, (_, i) => {
    const ideal = step * (i + 1);
    let at = ideal;
    let distance = step * 0.35;
    for (const shot of timings) {
      const offset = Math.abs(shot.startSec - ideal);
      if (offset < distance) {
        at = shot.startSec;
        distance = offset;
      }
    }
    return round(at);
  });
  return referenceTimings(cuts, duration);
}

// Allocate in hundredths. Each step reserves enough room for both the
// minimum and maximum lengths of the remaining shots.
function targetTimings(
  windows: Timing[],
  duration: number,
  closingCard: boolean,
): Timing[] {
  const max = windows.map((_, i) =>
    closingCard && i === windows.length - 1 ? 350 : 450,
  );
  let available = max.reduce((sum, n) => sum + n, 0);
  let left = Math.min(
    available,
    Math.round((duration > 22.5 ? 15 : Math.max(10, duration)) * 100),
  );
  let start = 0;
  return windows.map(({ startSec, durationSec }, i) => {
    available -= max[i]!;
    const min = Math.max(200, left - available);
    const cap = Math.min(max[i]!, left - 200 * (windows.length - i - 1));
    const length = Math.max(
      min,
      Math.min(cap, Math.round((left * durationSec) / (duration - startSec))),
    );
    const beat = { startSec: start / 100, durationSec: length / 100 };
    left -= length;
    start += length;
    return beat;
  });
}

function primaryIndex(
  window: Timing,
  timings: Timing[],
  i: number,
  count: number,
) {
  if (i === 0) return 0;
  if (i === count - 1) return timings.length - 1;
  const overlap = timings.map(
    (t) =>
      Math.min(
        t.startSec + t.durationSec,
        window.startSec + window.durationSec,
      ) - Math.max(t.startSec, window.startSec),
  );
  return overlap.indexOf(Math.max(...overlap));
}

export function adaptEdit(input: {
  card: VideoFormatCard;
  soundCard: VideoSoundCard;
  direction: VideoDirection | null;
  timings: Timing[];
  source: { durationSec: number; aspectRatio: string; cutTimes: number[] };
  story: Story | null;
  closingCard: boolean;
}) {
  const { card, soundCard, direction, timings, source, story, closingCard } =
    input;
  const exact =
    source.durationSec >= 10 &&
    timings.length >= 3 &&
    timings.length <= 5 &&
    timings.every(
      (t, i) =>
        t.durationSec >= 2 &&
        t.durationSec <= (closingCard && i === timings.length - 1 ? 3.5 : 4.5),
    );
  const samples = exact
    ? timings
    : sourceWindows(timings, source.durationSec, story);
  const targets = exact
    ? timings
    : targetTimings(samples, source.durationSec, closingCard);
  const durationSec = round(
    targets.at(-1)!.startSec + targets.at(-1)!.durationSec,
  );
  const index = samples.map((w, i) =>
    primaryIndex(w, timings, i, samples.length),
  );
  function mapTime(at: number) {
    if (at <= 0) return 0;
    if (at >= source.durationSec) return durationSec;
    const i = samples.findLastIndex((w) => w.startSec <= at);
    const from = samples[i]!,
      to = targets[i]!;
    return round(
      to.startSec + ((at - from.startSec) / from.durationSec) * to.durationSec,
    );
  }
  const beats = targets.map((target, i) => {
    const beat = card.beats[index[i]!]!;
    const moment = !exact && story?.moments[i];
    return {
      ...beat,
      ...target,
      ...(moment
        ? { kind: moment.role, picture: moment.action + " — " + beat.picture }
        : {}),
    };
  });
  const accents = direction?.accents.map((a) => ({
    ...a,
    atSec: Math.min(round(durationSec - 0.01), mapTime(a.atSec)),
  }));
  const editDirection = direction
    ? {
        ...direction,
        shots: targets.map((t, i) => ({
          ...direction.shots[index[i]!]!,
          ...t,
        })),
        accents: accents ?? [],
      }
    : null;
  return {
    source,
    story,
    durationSec,
    adaptation:
      exact && source.aspectRatio === "9:16"
        ? undefined
        : {
            sourceDurationSec: source.durationSec,
            sourceAspectRatio: source.aspectRatio,
            sourceShotCount: timings.length,
          },
    sampleCutTimes: samples.slice(1).map((w) => w.startSec),
    cutTimes: targets.slice(1).map((w) => w.startSec),
    card: { ...card, durationSec, beats },
    direction: editDirection,
    soundCard: exact
      ? soundCard
      : {
          ...soundCard,
          sections: soundCard.sections
            .map((s) => ({
              ...s,
              startSec: mapTime(s.startSec),
              endSec: mapTime(s.endSec),
            }))
            .filter((s) => s.endSec > s.startSec),
        },
  };
}
