import type { CmoCalendarEntry } from "@sokosumi/soko-bot";
import type { CmoBrandPicture } from "./cmo-brand-media.service";

type Treatment = NonNullable<CmoCalendarEntry["imageTreatment"]>;

export const CMO_VISUAL_GROUNDING =
  "Plan the visual before writing the caption. Prefer a relevant captured product photo for a demonstration, or an actual captured section for a short. Generated photos and illustrations give context. Keep claims in the copy grounded in the post's evidence. A page or reference ID is private evidence, never proof that viewers will see a screen. Only describe screenshots in a real site tour. For a carousel refer only to what each slide's headline and supporting text teach. When in doubt, describe the benefit without referring to the image.";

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

const PHOTO_VIEWS = [
  "Make a close environmental portrait of the person doing the work. Catch an unposed expression at eye level.",
  "Follow a customer in a place where the product is used. Show the setting in a wide frame, away from the maker's workspace.",
  "Catch an exchange between two people in a medium shot. Show the reaction of the person receiving the work.",
];

export function feedImageDirection(
  treatment: Treatment,
  piece: Pick<CmoCalendarEntry, "format" | "approach">,
  hasPhoto: boolean,
  {
    carousel = piece.format === "carousel",
    photoIndex = 0,
  }: { carousel?: boolean; photoIndex?: number } = {},
): string {
  if (carousel)
    return "Carousel: outline each slide first. Pair each short title in slideHeadlines with one useful detail in slides at the same position. Give the reader a concrete example, action or reason instead of repeating the title. Make the caption about the shared takeaway.";
  if (hasPhoto && piece.approach === "product-led")
    return "Product demonstration: choose a matching brand photo ID as a reference and build the scene around that real product. If none matches, explain the workflow with a graphic card.";

  switch (treatment) {
    case "photo":
      return `Picture: choose an editorial photograph from the reader's working environment. The headline carries the claim. ${PHOTO_VIEWS[photoIndex % PHOTO_VIEWS.length]} Choose a specific location and light source. For software, show who uses it and where. Avoid staged metaphors, posed desk shots and visible displays. Keep visual wordless and put the supporting copy in feedCopy.`;
    case "card":
      return "Picture: write a short headline and a conversational caption. Use feedCopy for the strongest available evidence: a verified number with context, a choice between two outcomes, a short sequence of actions or an insight with a specific takeaway. Keep visual a wordless scene.";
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
    "One candid magazine photograph on location. Choose a single point of focus, directional available light, true skin tones, and enough depth of field to recognize the setting. Capture a natural expression or work in progress. Keep faces and hands anatomically accurate.",
    visual,
    "Keep the subject above centre and leave the lower third quiet for the headline added later. Anonymous adults only. Turn screens away from the camera. No text, letters, numbers, logos, interfaces, diagrams, signage or watermarks. Omit blank displays, symbolic props and staged reactions.",
  ].join(" ");
}
