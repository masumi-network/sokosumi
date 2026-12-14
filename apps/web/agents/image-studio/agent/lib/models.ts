import type { ModelMessage } from "ai";

import { studioUserBrief } from "./identity";

export const CURATED_EDIT_MODEL_IDS = ["gemini-pro", "ideogram-v3"] as const;
export const CURATED_IMAGE_MODEL_IDS = [
  ...CURATED_EDIT_MODEL_IDS,
  "muse-image",
  "recraft-v4-1-text-to-vector",
] as const;

export const STUDIO_RASTER_MODEL_GUIDANCE =
  "Default to gemini-pro for product heroes, photography, physical materials and editorial ads, including one or two lines of copy. Use gemini-pro when a headline shares the image with reference artwork or a mascot. Use ideogram-v3 for standalone typography-first designs.";

/** Resolve planner choices against the attached artwork and the original request. */
export function studioRasterRouting(
  input: {
    modelId: (typeof CURATED_IMAGE_MODEL_IDS)[number];
    route?: import("@sokosumi/core-client").ImageStudioRoute;
    intent?: { requiredLines?: string[]; noText?: boolean };
    prompt: string;
  },
  hasReference: boolean,
  edit: boolean,
  messages: readonly ModelMessage[],
) {
  // A model the person named is their spend decision: never swap it.
  const chosenByPerson = messages.some((message) =>
    // No word boundaries: "Ideogram3" and "ideo-gram v3" name it too.
    /ideo[\s_-]*gram/i.test(studioUserBrief([message]) ?? ""),
  );
  if (
    !chosenByPerson &&
    input.modelId === "ideogram-v3" &&
    hasReference &&
    !input.intent?.noText &&
    (input.intent?.requiredLines?.length ||
      input.route === "text_heavy" ||
      /\b(?:headline|tagline|typography|lettering)\b/i.test(input.prompt))
  )
    return {
      modelId: "gemini-pro",
      route: edit ? "edit" : "photo_ad",
    } as const;
  return { modelId: input.modelId, route: input.route };
}
