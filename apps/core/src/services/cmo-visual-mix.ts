import type { CmoCalendarEntry } from "@sokosumi/soko-bot";
import type { CmoBrandPicture } from "./cmo-brand-media.service";

type Treatment = NonNullable<CmoCalendarEntry["imageTreatment"]>;

export const CMO_VISUAL_GROUNDING =
  "Plan the visual before writing the caption. Prefer a relevant captured product photo for a demonstration, or an actual captured section for a short. Generated photos, illustrations and graphic cards are interpretations. A page or reference ID is private evidence, never proof that viewers will see a screen. Only describe screenshots in a real site tour. For a carousel refer only to what the slide headlines actually teach. When in doubt, describe the benefit without referring to the image.";

const RHYTHM = [
  "photo",
  "template",
  "card",
  "template",
  "photo",
  "card",
] as const;

export function planFeedImages(pictures: readonly CmoCalendarEntry[]) {
  const counts = new Map<string, number>();
  const plan = new Map<string, Treatment>();
  const time = (entry: CmoCalendarEntry) =>
    [entry.date, entry.time ?? "", entry.id].join(" ");
  for (const entry of [...pictures].sort((a, b) =>
    time(a).localeCompare(time(b)),
  )) {
    if (
      !["x", "linkedin", "instagram", "facebook"].includes(entry.channel) ||
      entry.status === "skipped" ||
      entry.angle === "industry_humor"
    )
      continue;
    const index = counts.get(entry.channel) ?? 0;
    counts.set(entry.channel, index + 1);
    plan.set(entry.id, RHYTHM[index % RHYTHM.length]!);
  }
  return plan;
}

export function feedImageDirection(
  treatment: Treatment,
  piece: Pick<CmoCalendarEntry, "format" | "approach">,
  hasPhoto: boolean,
): string {
  if (piece.format === "carousel")
    return "Carousel: outline each slide first. Make the caption about the takeaway the cards support.";
  if (hasPhoto && piece.approach === "product-led")
    return "Product demonstration: choose a matching brand photo ID as a reference and build the scene around that real product. If none matches, explain the workflow with a graphic card.";

  switch (treatment) {
    case "photo":
      return "Picture: shoot the instant the reader feels the consequence of this post. What visible detail would disappear if the argument changed? Describe a specific person, place, action and camera position. Show the tension through behaviour between people, not someone looking at a device. Keep every display turned away. Avoid desk stock, isolated hands, blank props and paper stand-ins for software. Keep the focal action above the lower third. The visual is wordless. Put the short headline only in its separate field.";
    case "card":
      return "Picture: supply a self-contained headline. Where natural, put two short labeled comparisons, 2-4 brief bullets or comparable labeled percentages on separate lines of the draft. Only use verified facts. Each slideHeadline must make its point alone. Keep visual a wordless scene.";
    case "template":
      return "Picture: show the choice or consequence in the post through a single focal detail. Avoid generic symbols and icon grids. When a real screen proves the point, name one matching page or section in visualFileIds. Never invent an interface. Supply lettering separately.";
  }
}

export function namedFeedCapture(
  ids: readonly string[],
  pictures: readonly CmoBrandPicture[],
): string | null {
  if (ids.length !== 1) return null;
  const picture = pictures.find((candidate) => candidate.fileId === ids[0]);
  return picture?.kind === "page" || picture?.kind === "section"
    ? picture.fileId
    : null;
}

export function chooseFeedImage(
  preferred: Treatment,
  input: {
    purpose: string | null;
    headline: string | null;
    visualFileIds: string[] | null;
    slideHeadlines: string[] | null;
    brandPictures: readonly CmoBrandPicture[];
  },
  format: string,
  slides: number,
): Treatment {
  const valid = (text: string | null | undefined) =>
    Boolean(text?.trim() && text.length <= 60);
  if (input.visualFileIds?.length)
    return !slides &&
      valid(input.headline) &&
      namedFeedCapture(input.visualFileIds, input.brandPictures)
      ? "card"
      : "template";
  if (input.purpose === "product") return "template";
  if (slides)
    return input.slideHeadlines?.length === slides &&
      input.slideHeadlines.every(valid)
      ? "card"
      : "template";
  if (!valid(input.headline)) return "template";
  if (
    format === "quote_card" ||
    input.purpose === "comparison" ||
    input.purpose === "data"
  )
    return "card";
  if (input.purpose === "people") return "photo";
  if (input.purpose === "quote" && preferred === "template") return "card";
  return preferred;
}

export function editorialScene(visual: string): string {
  return [
    "One unposed editorial photograph. Catch the turning point of this scene in progress. Make the decisive gesture or reaction the first thing the eye finds. Use directional available light, natural skin texture and the wear of a real location.",
    visual,
    "Keep the focal action near the centre of the upper two thirds. Leave a quiet lower third for type added later. Anonymous adults only. Turn screens away from the camera. No text, letters, numbers, logos, interfaces, diagrams, signage or watermarks anywhere.",
  ].join(" ");
}
