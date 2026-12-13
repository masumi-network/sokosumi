import type { CmoCalendarEntry } from "@sokosumi/soko-bot";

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
      return "Picture: give a candid moment with an anonymous founder, operator or builder mid-task in a specific working environment. Describe the action and physical detail. Keep the lower third clear. Supply a short headline separately.";
    case "card":
      return "Picture: supply a self-contained headline. Where natural, put two short labeled comparisons, 2-4 brief bullets or comparable labeled percentages on separate lines of the draft. Only use verified facts. Each slideHeadline must make its point alone. Keep visual a wordless scene.";
    case "template":
      return "Picture: a single concrete visual metaphor in a distinctive composition. No tables, charts or imaginary interfaces. Supply lettering separately.";
  }
}

export function chooseFeedImage(
  preferred: Treatment,
  input: {
    purpose: string | null;
    headline: string | null;
    visualFileIds: string[] | null;
    slideHeadlines: string[] | null;
  },
  format: string,
  slides: number,
): Treatment {
  if (input.visualFileIds?.length || input.purpose === "product")
    return "template";
  const valid = (text: string | null | undefined) =>
    Boolean(text?.trim() && text.length <= 60);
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
    "Candid documentary photograph, 35mm lens, natural window or ambient light. Show an anonymous adult at work in a lived-in workspace, absorbed in a specific action. Preserve natural skin texture, small imperfections and incidental details.",
    visual,
    "Frame the action in the upper two thirds. Leave quiet space below. No posed smiles, eye contact, staged handshakes, neon glow, synthetic renders or real named people. No text, letters, numbers, logos, screens, diagrams, signage or watermarks anywhere.",
  ].join(" ");
}
