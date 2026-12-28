import {
  type CmoCalendarEntry,
  cmoCalendarEntrySchema,
} from "@sokosumi/soko-bot";

type FeedCopy = CmoCalendarEntry["feedCopy"];

// Compare whole figures including currency, decimals and percentages. A new
// caption may have changed a number since the writer proposed the lettering.
const FIGURE = /[\p{Sc}+-]?\p{N}+(?:[.,]\p{N}+)*%?/gu;

function figuresInDraft(lines: string[], draft: string): boolean {
  const source = new Set(draft.match(FIGURE));
  return !lines.some((line) =>
    line.match(FIGURE)?.some((value) => !source.has(value)),
  );
}

export function groundedFeedKicker(
  proposed: FeedCopy | null,
  draft: string | null | undefined,
): string | undefined {
  if (!proposed || !draft?.trim()) return undefined;
  const kicker = cmoCalendarEntrySchema.shape.feedCopy
    .unwrap()
    .shape.kicker.safeParse(proposed.kicker).data;
  return kicker && figuresInDraft([kicker], draft) ? kicker : undefined;
}

export function groundedFeedCopy(
  proposed: FeedCopy | null,
  draft: string | null | undefined,
): FeedCopy {
  if (!proposed || !draft?.trim()) return undefined;
  const copy = cmoCalendarEntrySchema.shape.feedCopy.safeParse(proposed).data;
  if (!copy) return undefined;
  const { kind, items } = copy;
  if (kind === "stat") {
    const value = items[0]?.label;
    if (!value || !/\p{N}/u.test(value) || !draft.includes(value))
      return undefined;
  }
  if (kind === "comparison" && items.length !== 2) return undefined;
  if (kind === "steps" && items.length < 2) return undefined;
  if (kind === "insight" && items.length) return undefined;
  const lines = [
    copy.kicker,
    copy.takeaway,
    ...items.flatMap(({ label, text }) => [label, text]),
  ];
  return figuresInDraft(lines, draft) ? copy : undefined;
}
