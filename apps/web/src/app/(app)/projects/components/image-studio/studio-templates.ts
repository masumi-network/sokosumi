import type { StudioSettings } from "./types";

export interface StudioBrief {
  id?: string;
  aspectRatio: NonNullable<StudioSettings["aspectRatio"]>;
  prompt: string;
}

// These editable prompts are model input. Only their labels are localized.
export const STUDIO_TEMPLATES = [
  {
    id: "story-ad",
    aspectRatio: "9:16",
    prompt:
      "Create a vertical ad for [product, offer or event] aimed at [audience]. Use dramatic directional light and a single focal point. Keep the subject and any approved headline or call to action clear of the top and bottom interface areas. Use only the offer details I provide.",
  },
  {
    id: "social-post",
    aspectRatio: "4:5",
    prompt:
      "Create a lifestyle feed ad for [product] aimed at [audience]. Show the product being used in [setting] with warm natural daylight. Make [benefit] clear through the scene. Leave a quiet area for the headline and use only approved claims.",
  },
  {
    id: "product-announcement",
    aspectRatio: "16:9",
    prompt:
      "Create a launch ad for [product]. Show the product on the right with clean studio lighting and room on the left for [headline]. Keep the reference packaging and logo intact. Use only the launch details and claims I provide.",
  },
  {
    id: "ad",
    aspectRatio: "1:1",
    prompt:
      "Create a square product spotlight ad for [product]. Centre the product on a simple branded backdrop with crisp directional lighting. Keep its packaging and logo intact. Leave room for [call to action] and use only approved claims.",
  },
  {
    id: "banner",
    aspectRatio: "16:9",
    prompt:
      "Create a wide display ad for [product or offer] aimed at [audience]. Keep the subject on the right and the left half clear for a short headline and [call to action]. Use the brand palette and include only approved offer details.",
  },
] as const satisfies readonly ({
  id: string;
} & StudioBrief)[];

export type StudioTemplate = (typeof STUDIO_TEMPLATES)[number];
export type StudioTemplateId = StudioTemplate["id"];

/**
 * The slots a template brief still asks the person to fill, such as
 * "[product]" or "[call to action]", in order and without repeats.
 */
export function unfilledTemplateSlots(prompt: string): string[] {
  return [...new Set(prompt.match(/\[[a-z][a-z ,]*\]/g))];
}

/** The slots the templates use to ask for the product, and nothing else. */
const PRODUCT_SLOT = /\[product(?:, offer or event| or offer)?\]/g;
/** How much text either side of a filled name identifies it later. */
const CONTEXT = 24;

/**
 * A product name the studio wrote into a slot, found again by the text
 * around it, so a later product change renames only what the studio wrote.
 */
export interface FilledProductSlot {
  slot: string;
  before: string;
  after: string;
}

/**
 * Names the product the brief already features in each slot that asks for
 * one, such as "[product]" or "[product or offer]", so a person who picked a
 * product is not asked to type its name again before generating.
 */
export function fillProductSlots(
  prompt: string,
  product: string,
): { prompt: string; filled: FilledProductSlot[] } {
  const spans: { slot: string; start: number }[] = [];
  let shift = 0;
  const text = prompt.replace(PRODUCT_SLOT, (slot, offset: number) => {
    spans.push({ slot, start: offset + shift });
    shift += product.length - slot.length;
    return product;
  });
  const filled = spans.map(({ slot, start }, index) => {
    const end = start + product.length;
    const previousEnd = index ? spans[index - 1].start + product.length : 0;
    const nextStart = spans[index + 1]?.start ?? text.length;
    return {
      slot,
      before: text.slice(Math.max(previousEnd, start - CONTEXT), start),
      after: text.slice(end, Math.min(nextStart, end + CONTEXT)),
    };
  });
  return { prompt: text, filled };
}

/**
 * Renames the product the studio wrote into its slots, or puts the slots back
 * when `to` is null. A span the person has edited no longer matches and is
 * left as they wrote it.
 */
export function renameFilledProduct(
  prompt: string,
  filled: FilledProductSlot[],
  from: string,
  to: string | null,
): { prompt: string; filled: FilledProductSlot[] } {
  let text = prompt;
  const kept: FilledProductSlot[] = [];
  for (const span of filled) {
    const found = `${span.before}${from}${span.after}`;
    const at = text.indexOf(found);
    if (at < 0) continue;
    text =
      text.slice(0, at) +
      `${span.before}${to ?? span.slot}${span.after}` +
      text.slice(at + found.length);
    if (to !== null) kept.push(span);
  }
  return { prompt: text, filled: kept };
}
