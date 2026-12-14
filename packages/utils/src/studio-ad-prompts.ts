import { studioBriefExcludesText } from "./studio-image-intent.js";

const AD_VARIATION_SUFFIXES = [
  "Frame the product from the front. If the brief calls for copy, lead with its main benefit.",
  "Place the product off-center with open space. If the brief calls for copy, lead with the customer's need.",
  "Use a close-up that highlights a recognizable detail. If the brief calls for copy, lead with a product feature.",
  "Use a strong diagonal composition. If the brief calls for copy, lead with an action.",
  "Frame the product in a wide scene. If the brief calls for copy, lead with an occasion for using it.",
  "Use a tight, balanced composition. If the brief calls for copy, lead with an approved selling point.",
  "Arrange the layout in two clear zones. If the brief calls for copy, explain what the product does.",
  "Frame the product with shapes drawn from its surroundings. If the brief calls for copy, lead with the experience of using it.",
  "Use an overhead or near-overhead view. If the brief calls for copy, lead with a practical use.",
  "Frame the product at an angle with depth. If the brief calls for copy, lead with the outcome described in the brief.",
  "Put the product in the lower half of the composition. If the brief calls for copy, ask a question relevant to the audience.",
  "Use a bold crop with the product still identifiable. If the brief calls for copy, put the product name first.",
].map(
  (angle) =>
    `\n\nAd variation: ${angle} Follow the brief and creative direction first, keep any exact wording, and use only supplied claims.`,
);

const FRAMINGS = [
  "Center the subject against quiet negative space.",
  "Use an asymmetric composition.",
  "Crop closely around one defining detail.",
  "Use a diagonal to guide the eye.",
  "Establish the setting in a wide view.",
  "Use balanced, tight framing.",
  "Separate the action and its result into two zones.",
  "Frame the subject through its surroundings.",
  "Use an elevated viewpoint.",
  "Layer foreground and background for depth.",
  "Place the focal action below center.",
  "Use a bold edge crop.",
];
const SUBJECTS = {
  digital:
    "Feature one recognizable workflow or service outcome. Avoid fictional screens and invented interface text.",
  scene:
    "Choose one identifiable focal subject grounded in the brief, with a quiet supporting setting.",
  lifestyle:
    "Focus on one person in a believable moment, with a specific gesture and setting.",
  product:
    "Feature one recognizable product, with side lighting that reveals its shape and material.",
};
function variationSuffix(subject: string, index: number) {
  return `\n\nArt direction: ${subject} ${FRAMINGS[index]} Use one light source, a restrained palette and a clear visual hierarchy. Follow supplied copy exactly.`;
}
const suffixes = Object.values(SUBJECTS).flatMap((subject) =>
  FRAMINGS.map((_, i) => variationSuffix(subject, i)),
);
const ctaDirection =
  "\n\nFor the finished ad, include one clear call to action. Preserve supplied action wording or choose a short action relevant to the offer. Use a crisp brand-styled pill or action line with contrasting type and generous padding. An existing action headline counts. Respect any copy exclusions and preserve unchanged lettering on edits.";

function withoutStudioAdCta(brief: string) {
  return brief.endsWith(ctaDirection)
    ? brief.slice(0, -ctaDirection.length)
    : brief;
}

export function withStudioAdCta(brief: string, maxLength: number): string {
  if (
    brief.endsWith(ctaDirection) ||
    brief.length + ctaDirection.length > maxLength ||
    studioBriefExcludesText(brief) ||
    /\b(?:no[- ](?:added |extra |other |additional )?(?:text|copy|words|letters)|or other copy|exact[- ]copy[- ]only|headline[- ]only)\b/i.test(
      brief,
    ) ||
    /\b(?:no|without|omit) (?:a |the )?(?:cta|call[- ]to[- ]action)\b/i.test(
      brief,
    ) ||
    /\b(?:pure (?:product|visual)(?: shot| scene)?|(?:product|visual)[- ]only)\b/i.test(
      brief,
    ) ||
    /\b(?:only (?:the |this )?(?:supplied |approved |exact )?(?:copy|headline)|(?:keep|preserve) (?:the )?existing (?:copy|lettering))\b/i.test(
      brief,
    )
  )
    return brief;
  return brief + ctaDirection;
}

const knownSuffixes = [...AD_VARIATION_SUFFIXES, ...suffixes];

export function enrichStudioAdBrief(brief: string, index: number): string {
  const subjectBrief =
    brief.split(/\n\n(?:Creative direction:|Feature one product:)/)[0] ?? brief;
  const subject =
    /\b(?:saas|software|services?|app|features?(?! one product)|dashboard|workflow|platform|consulting)\b/i.test(
      subjectBrief,
    )
      ? SUBJECTS.digital
      : /\b(?:lifestyle|retreat|fitness|travel|event|class|festival)\b/i.test(
            subjectBrief,
          )
        ? SUBJECTS.lifestyle
        : /\b(?:product|coffee|shoe|bottle|tin|bag|mug|vase|packaging|packshot|serum|drink|cosmetics|furniture)\b/i.test(
              brief,
            )
          ? SUBJECTS.product
          : SUBJECTS.scene;
  const original = withoutStudioAdCta(brief);
  return withStudioAdCta(
    original + variationSuffix(subject, index % FRAMINGS.length),
    Number.POSITIVE_INFINITY,
  );
}

export function studioAdVariationIndex(prompt: string): number | undefined {
  const source = withoutStudioAdCta(prompt);
  const index = knownSuffixes.findIndex((suffix) => source.endsWith(suffix));
  return index < 0 ? undefined : index % FRAMINGS.length;
}

export function studioAdCopyPrompts(
  prompt: string,
  copies: number,
  maxLength: number,
): string[] {
  const source = withoutStudioAdCta(prompt);
  const previous = knownSuffixes.find((suffix) => source.includes(suffix));
  const brief = previous ? source.replace(previous, "") : source;
  if (copies === 1 && previous) return [prompt];
  return Array.from({ length: copies }, (_, index) => {
    if (copies === 1 && brief.length > 240)
      return withStudioAdCta(prompt, maxLength);
    const enriched = enrichStudioAdBrief(brief, index);
    return enriched.length <= maxLength ? enriched : brief;
  });
}

/** Recover the brief only when Studio appended a known variation suffix. */
export function studioAdBrief(prompt: string): string {
  const source = withoutStudioAdCta(prompt);
  const suffix = knownSuffixes.find((candidate) => source.endsWith(candidate));
  return suffix ? source.slice(0, -suffix.length) : source;
}
