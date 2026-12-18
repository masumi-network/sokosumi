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
      "Create a launch ad for [product]. Show the launch subject on the right with directional light and room on the left for [headline]. Preserve identifying details from any supplied reference. Use only the launch details and claims I provide.",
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

/**
 * Names the product a request is for in each slot that asks for one, such as
 * "[product]" or "[product or offer]". The brief keeps the slot, so the same
 * brief serves a product change or every product of a batch; only the prompt
 * sent for one product carries its name.
 */
export function fillProductSlots(prompt: string, product: string): string {
  return prompt.replace(PRODUCT_SLOT, () => product);
}
