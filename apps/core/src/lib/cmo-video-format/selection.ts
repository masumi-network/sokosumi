import type { CmoVideoFormat } from "@sokosumi/database";
import {
  cmoVideoFormatCardSchema,
  cmoVideoSoundCardSchema,
} from "@/schemas/admin-cmo-video-format.schema";
import { adaptEdit, readStory } from "./adapt";
import { readDirection, referenceTimings } from "./direction";

export type ReferenceRow = Pick<
  CmoVideoFormat,
  | "id"
  | "sourceUrl"
  | "status"
  | "enabled"
  | "kinds"
  | "needsPresenter"
  | "aspectRatio"
  | "durationSec"
  | "cutTimes"
  | "card"
  | "soundCard"
>;

export interface ReferenceBrief {
  brief: string;
  channel?: string;
  brand: string;
  presenter: boolean;
  video: boolean;
  phone: boolean;
  recent: readonly string[];
  budgetUsd: number;
}

const goals: Record<string, RegExp> = {
  product_demo:
    /\b(demo|product|produkt|tutorial|anleitung|how to|screen|workflow|feature|funktion|zeigen)\b/i,
  list: /\b(\d+|steps|schritte|liste?|tipps?|tips?|reasons|gründe)\b/i,
  story: /\b(story|journey|behind|geschichte|founder|gründer|before|vorher)\b/i,
  meme: /\b(meme|pov|joke|funny|witz|humor)\b/i,
  brand_ident: /\b(brand|marke|identity|logo|launch)\b/i,
  hook: /\b(hook|attention|question|frage|myth|mythos)\b/i,
};

function words(text: string) {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
}

function referenceClosing(
  kind: string,
  input: ReferenceBrief,
): "presenter" | "card" | "product" | "footage" {
  if (/presenter|talking.head|to.camera/i.test(kind)) return "presenter";
  if (/card|title|logo|typograph|slate|end.?screen/i.test(kind)) return "card";
  if (input.phone && /screen|website|scroll|site.capture/i.test(kind))
    return "product";
  if (input.video) return "footage";
  if (input.presenter) return "presenter";
  return input.phone ? "product" : "card";
}

function scoreReference(row: ReferenceRow, input: ReferenceBrief) {
  if (
    !row.enabled ||
    row.status !== "READY" ||
    !row.aspectRatio ||
    !/^[1-9]\d{0,4}:[1-9]\d{0,4}$/.test(row.aspectRatio) ||
    row.needsPresenter !== input.presenter ||
    !row.durationSec ||
    row.durationSec < 3 / 24 ||
    !Array.isArray(row.cutTimes) ||
    !row.cutTimes.every((v): v is number => typeof v === "number") ||
    input.budgetUsd < (row.needsPresenter ? 1 : 0.55)
  )
    return null;

  const card = cmoVideoFormatCardSchema.safeParse(row.card).data;
  const soundCard = cmoVideoSoundCardSchema.safeParse(row.soundCard).data;
  if (
    !card ||
    !soundCard ||
    card.beats.length !== row.cutTimes.length + 1 ||
    !soundCard.sections.length ||
    Math.abs(card.durationSec - row.durationSec) > 0.1
  )
    return null;
  let timings;
  try {
    timings = referenceTimings(row.cutTimes, row.durationSec);
  } catch {
    return null;
  }
  if (
    card.beats.some(
      (b, i) =>
        Math.abs(b.startSec - timings[i]!.startSec) > 0.1 ||
        Math.abs(b.durationSec - timings[i]!.durationSec) > 0.1,
    )
  )
    return null;
  const direction = readDirection(row.card);
  if (
    typeof row.card === "object" &&
    row.card &&
    "direction" in row.card &&
    !direction
  )
    return null;
  if (
    direction &&
    (direction.shots.length !== timings.length ||
      direction.shots.some((shot, i) => shot.startSec !== timings[i]?.startSec))
  )
    return null;

  const closing = referenceClosing(card.beats.at(-1)!.kind, input);
  if (closing === "presenter" && !input.presenter) return null;
  const story = readStory(row.card, row.durationSec);
  const tags = row.kinds.filter((kind) => Object.hasOwn(goals, kind));
  if (story?.styles.includes("product_demo") && !tags.includes("product_demo"))
    tags.push("product_demo");
  if (tags.includes("product_demo") && !input.video) return null;
  const edit = adaptEdit({
    card,
    soundCard,
    direction,
    timings,
    story,
    closingCard: closing === "card",
    source: {
      durationSec: row.durationSec,
      aspectRatio: row.aspectRatio,
      cutTimes: row.cutTimes,
    },
  });
  if (!edit.soundCard.sections.length) return null;

  const tagFit = tags.some((kind) => goals[kind]!.test(input.brief));
  const description = words(
    [
      card.summary,
      card.name,
      direction?.idea,
      story?.styles.join(" "),
      story?.moments.map((m) => m.action).join(" "),
      card.palette,
      card.typography,
    ].join(" "),
  );
  const overlap = (text: string) =>
    [...words(text)].filter((word) => description.has(word)).length;
  const goal = tagFit ? 30 : Math.min(24, overlap(input.brief) * 8);
  const material =
    tags.includes("product_demo") || input.presenter
      ? 30
      : input.video || input.phone
        ? 24
        : 12;
  const brand = Math.min(20, overlap(input.brand) * 5);
  const fresh = input.recent.includes(row.id) ? 0 : 10;
  const cost =
    input.video && !input.presenter ? 10 : 2 * (5 - edit.card.beats.length);
  const familiarChannel = story?.channels.some(
    (channel) => channel === input.channel?.toLowerCase(),
  )
    ? 6
    : 0;
  const native = edit.adaptation ? 0 : 4;
  const score =
    goal + material + brand + fresh + cost + familiarChannel + native;
  return {
    id: row.id,
    kinds: tags,
    sourceUrl: row.sourceUrl,
    rawCard: row.card,
    needsPresenter: row.needsPresenter,
    closing,
    ...edit,
    score,
  };
}

export type RankedReference = NonNullable<ReturnType<typeof scoreReference>>;

export function rankReferences(
  rows: readonly ReferenceRow[],
  input: ReferenceBrief,
): RankedReference[] {
  return rows
    .map((row) => scoreReference(row, input))
    .filter((r) => r !== null)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(!!b.direction) - Number(!!a.direction) ||
        a.id.localeCompare(b.id),
    );
}
