export const PIECE_HARNESS_MODES = ["still", "meme", "carousel"] as const;
export type PieceHarnessMode = (typeof PIECE_HARNESS_MODES)[number];

export const POSTER_ARCHETYPE_IDS = [
  "swiss_editorial_poster",
  "metric_data_poster",
  "product_ui_spotlight",
  "split_contrast_poster",
  "architecture_flow_poster",
  "editorial_photo_scrim",
  "editorial_quote_poster",
  "meme_framing",
  "carousel_story_arc",
] as const;
export type PosterArchetypeId = (typeof POSTER_ARCHETYPE_IDS)[number];

/**
 * Soft art direction for one kind of poster: principles the designer follows
 * while still authoring every pixel, never an HTML template.
 */
export interface PosterArchetype {
  id: PosterArchetypeId;
  name: string;
  bestFor: string;
  layout: string;
  grid: string;
  contrast: string;
  focalAnchor: string;
  typography: string;
  maxTextDensity: string;
  avoid: string;
}

export const POSTER_ARCHETYPES: Readonly<
  Record<PosterArchetypeId, PosterArchetype>
> = {
  swiss_editorial_poster: {
    id: "swiss_editorial_poster",
    name: "Swiss editorial poster",
    bestFor: "One bold statement, opinion or takeaway with no number to lead.",
    layout:
      "A typographic poster. The headline owns 55 to 70 percent of the frame, set against one subtle architectural grid or geometric motif drawn in the brand accent.",
    grid: "Outer margin 7.5 percent of the short side. Left-aligned on a 12 column grid, content kept to 8 to 10 columns, one clear baseline rhythm.",
    contrast:
      "One surface colour per poster: dark ink on paper, paper on dark, or ink on accent. Text contrast at least 4.5 to 1. The accent appears once as emphasis.",
    focalAnchor:
      "A takeaway anchor: one underlined or accent-set phrase, or one filled block, that the eye lands on first.",
    typography:
      "Display weight 700 to 900 with tracking between -0.02em and -0.04em and line height 0.95 to 1.05. A small label above and one supporting line at about one fifth of the headline size.",
    maxTextDensity: "Headline up to 9 words, one supporting line up to 16.",
    avoid:
      "Centered filler slogans, more than two type sizes besides the label, decorative shapes that carry no meaning.",
  },
  metric_data_poster: {
    id: "metric_data_poster",
    name: "Metric data poster",
    bestFor: "A post whose proof is one verified number.",
    layout:
      "A hero numeral that is 35 to 42 percent of the short side tall, with its unit beside it and one grounded comparison bar or two-part breakdown beneath.",
    grid: "Numeral in the upper two thirds, comparison in the lower third above the footer. Outer margin 7.5 percent of the short side.",
    contrast:
      "Dark surface with a light numeral, or the reverse. The accent marks only the measured part of the bar.",
    focalAnchor: "The numeral itself. Nothing else competes at that size.",
    typography:
      "Numerals use font-variant-numeric: tabular-nums at weight 900 with tight tracking. The label under the number says exactly what was measured, in the caption's own words.",
    maxTextDensity:
      "One number, one label up to 8 words, one comparison line up to 12.",
    avoid:
      "Any figure that is not in the verified facts or the caption. Invented charts, axes, trend lines or percentages.",
  },
  product_ui_spotlight: {
    id: "product_ui_spotlight",
    name: "Product UI spotlight",
    bestFor: "A post about one concrete product feature or screen.",
    layout:
      "The whole real asset:site-*.png capture at its own aspect ratio (width:100%; height:auto) in a crisp bezel with a hairline border and one soft shadow, as wide as the frame allows.",
    grid: "Headline on top, the capture right under it, footer last. The bezel hugs the capture: never a box sized for a taller picture, never an empty band beside it.",
    contrast:
      "A calm surface behind the capture so the screen is the brightest or the darkest zone. Callouts in the accent with readable ink.",
    focalAnchor:
      "One or two callout annotations with a leader line that point at the exact feature the caption names.",
    typography:
      "Headline weight 700 to 900. Callout labels at least 30px on a 1080px frame, never smaller than the mobile floor.",
    maxTextDensity:
      "Headline up to 8 words and at most two callouts of up to 5 words each.",
    avoid:
      "Drawn or invented interface, fake browser chrome, cropping or zooming the capture (object-fit:cover, negative margins, scale), callouts that name a feature the caption does not. When the capture's words are too small to read at the frame's full width, choose another archetype.",
  },
  split_contrast_poster: {
    id: "split_contrast_poster",
    name: "Split contrast poster",
    bestFor: "Before and after, old way and new way, or two opposing choices.",
    layout:
      "Two stark opposing zones, side by side on a wide frame and stacked on a tall one, joined by one directional badge at the seam.",
    grid: "An even 50 to 50 split, or 45 to 55 when the new way should win. The same inner padding and baseline in both zones.",
    contrast:
      "Opposite polarity: one zone muted or dark, the other in the brand accent or bright paper. Each zone keeps its own readable ink.",
    focalAnchor:
      "The directional badge (an arrow or a short label) that tells the eye which side wins.",
    typography:
      "A short zone label, then one line per zone in the same size so the difference is in the words, not the styling.",
    maxTextDensity: "Each zone: a label up to 3 words and up to 10 words.",
    avoid:
      "Two identical placeholder cards, more than two zones, long lists on either side.",
  },
  architecture_flow_poster: {
    id: "architecture_flow_poster",
    name: "Architecture flow poster",
    bestFor: "How something works, a process, or a sequence of steps.",
    layout:
      "A clean progression of 3 to 4 steps, or one custom directional SVG diagram, read left to right on a wide frame and top to bottom on a tall one.",
    grid: "Steps evenly spaced on one axis with connectors that carry direction. Headline band 25 to 30 percent.",
    contrast:
      "A neutral surface, accent on the connectors and on the step that matters most.",
    focalAnchor: "The final step or the outcome, drawn heavier than the rest.",
    typography:
      "Step names in the caption's exact product terms at weight 700, with an optional number per step. Labels never below the mobile floor.",
    maxTextDensity: "Up to 4 steps with up to 4 words each, one headline.",
    avoid:
      "Generic wireframe boxes, a product term the caption does not use, crossing lines, icons without labels.",
  },
  editorial_photo_scrim: {
    id: "editorial_photo_scrim",
    name: "Editorial photo scrim",
    bestFor:
      "A human, a place or a moment: stories, culture and customer scenes.",
    layout:
      "A full-bleed real asset:photo-*.png, or a strictly wordless generated photograph, with a smooth dark gradient scrim over the bottom 45 to 55 percent that carries the headline.",
    grid: "The subject sits in the upper 55 percent. Headline bottom-left inside the 7.5 percent margin, logo in a clear corner.",
    contrast:
      "The scrim rises from clear to at least 90 percent black so white type clears 4.5 to 1 on any photo. Use the light logo on the scrim.",
    focalAnchor: "The photographed subject, then the headline.",
    typography:
      "Headline weight 700 to 900 in white at about 10 percent of the short side, with one small accent label above.",
    maxTextDensity: "Headline up to 10 words and one label.",
    avoid:
      "Photos that show printed pages, screens, code, signage or any lettering. Text over the busy part of the photo.",
  },
  editorial_quote_poster: {
    id: "editorial_quote_poster",
    name: "Editorial quote poster",
    bestFor: "A real quote, testimonial or one sentence worth repeating.",
    layout:
      "Magazine pull-quote restraint: the quote, an attribution, and generous empty space with a balanced vertical rhythm.",
    grid: "The quote spans 8 of 12 columns, optically centered slightly above the middle. The attribution sits on the baseline grid beneath.",
    contrast:
      "A quiet single surface. The accent appears only in the quote mark or one emphasised phrase.",
    focalAnchor: "An oversized quote mark or the emphasised phrase.",
    typography:
      "At least 2.5 times scale contrast between the quote and the attribution. Quote line height 1.1 to 1.2.",
    maxTextDensity: "A quote up to 28 words and an attribution up to 8.",
    avoid:
      "Invented quotes or names, more than one quote, decorative frames around the text.",
  },
  meme_framing: {
    id: "meme_framing",
    name: "Meme framing",
    bestFor: "Industry humour and relatable reactions.",
    layout:
      "One of three framings: a white top bar over a reaction scene, a two-panel expectation versus reality, or a minimal edge overlay on the scene.",
    grid: "A top bar takes 18 to 24 percent of the height. Panels split evenly. The scene keeps its subject clear of the text.",
    contrast:
      "Black type on a white bar, or white type with a dark outline or scrim on the scene.",
    focalAnchor: "The reaction or the second panel that lands the punchline.",
    typography:
      "Bold sans at weight 700 to 900, sentence case, large enough to read at thumbnail size.",
    maxTextDensity: "Up to 14 words in the image in total.",
    avoid:
      "Repeating the caption's sentences in the image. The punchline lives in the image and the caption adds a distinct riff.",
  },
  carousel_story_arc: {
    id: "carousel_story_arc",
    name: "Carousel story arc",
    bestFor: "A multi-slide post that teaches or argues one idea.",
    layout:
      "Slide 1 is a hook cover. Slides 2 to N-1 each carry one proof with a segmented progress bar and a varied visual rhythm. Slide N is the synthesis with the call to action.",
    grid: "One shared header and footer shell on every slide: the same margins, footer, progress bar position and the one identical logo asset in the same place with the same pill treatment, so the swipe feels continuous. Alternate the surface or the layout between neighbours inside that shell.",
    contrast:
      "The cover uses the boldest surface. Inner slides alternate paper and dark, with the accent kept for the proof.",
    focalAnchor:
      "One proof per slide: a number, a capture, a step or a contrast, never two.",
    typography:
      "Slide headlines in one size across the deck. The cover headline is the largest type in the deck.",
    maxTextDensity: "Each slide: a headline up to 8 words and up to 18 more.",
    avoid:
      "A fact on a slide that the caption and the verified facts do not hold, identical layouts on neighbouring slides, a last slide without the call to action, a logo that changes its asset, position or pill between slides, an inner slide that repeats the caption's opening sentence word for word.",
  },
};

export interface PosterArchetypePiece {
  mode: PieceHarnessMode;
  format?: string | null;
  /** The brief, caption and headline, read for what the piece is about. */
  text: string;
}

const STILL_ORDER: readonly PosterArchetypeId[] = [
  "swiss_editorial_poster",
  "metric_data_poster",
  "product_ui_spotlight",
  "split_contrast_poster",
  "architecture_flow_poster",
  "editorial_photo_scrim",
  "editorial_quote_poster",
];

const RECENT_PENALTIES = [4, 3, 2] as const;

const SIGNALS: Readonly<Record<PosterArchetypeId, RegExp | null>> = {
  swiss_editorial_poster: null,
  metric_data_poster:
    /\d[\d.,]*\s?(%|percent|x\b|k\b|m\b)|\b\d{2,}[\d.,]*\b|[$€£]\s?\d/i,
  product_ui_spotlight:
    /\b(feature|dashboard|screen|interface|product|app|tool|platform|setting|button|launch(?:ed|es)?|release[ds]?|demo)\b/i,
  split_contrast_poster:
    /\b(vs\.?|versus|before|after|old way|new way|instead of|used to|not anymore|myth|then and now)\b/i,
  architecture_flow_poster:
    /\b(how it works|how to|steps?|process|workflow|pipeline|flow|first|then|finally|under the hood)\b|→|->/i,
  editorial_photo_scrim:
    /\b(founder|team|customer|people|story|office|behind the scenes|community|event|day in)\b/i,
  editorial_quote_poster:
    /["“”]|\b(said|says|quote|testimonial|in their words)\b/i,
  meme_framing: null,
  carousel_story_arc: null,
};

function stillScores(
  piece: PosterArchetypePiece,
  recentChannelArchetypes: readonly string[],
  availableAssets: readonly string[],
): Map<PosterArchetypeId, number> {
  const hasSite = availableAssets.some((name) => /^site-\d+\.png$/.test(name));
  const hasPhoto = availableAssets.some((name) =>
    /^photo-\d+\.png$/.test(name),
  );
  const scores = new Map<PosterArchetypeId, number>();
  for (const id of STILL_ORDER) {
    if (id === "product_ui_spotlight" && !hasSite) continue;
    let score = id === "swiss_editorial_poster" ? 1 : 0;
    if (SIGNALS[id]?.test(piece.text)) score += 3;
    if (id === "product_ui_spotlight") score += 1;
    if (id === "editorial_photo_scrim" && hasPhoto) score += 1;
    if (id === "editorial_quote_poster" && piece.format === "quote_card") {
      score += 3;
    }
    scores.set(id, score);
  }
  const recent = recentChannelArchetypes.slice(0, RECENT_PENALTIES.length);
  recent.forEach((id, index) => {
    const known = STILL_ORDER.find((candidate) => candidate === id);
    if (known && scores.has(known)) {
      scores.set(known, scores.get(known)! - RECENT_PENALTIES[index]!);
    }
  });
  return scores;
}

/**
 * The two archetypes a piece's competing options are designed in. A meme
 * always leads with `meme_framing` and a carousel with `carousel_story_arc`;
 * the rest is scored on what the piece is about and what real assets exist,
 * minus a penalty for each of the channel's last three archetypes (newest
 * first), so a feed does not repeat one look.
 */
export function matchPosterArchetypes(
  piece: PosterArchetypePiece,
  recentChannelArchetypes: readonly string[],
  availableAssets: readonly string[],
): [PosterArchetype, PosterArchetype] {
  const scores = stillScores(piece, recentChannelArchetypes, availableAssets);
  const ranked = [...scores.entries()]
    .sort(
      (a, b) =>
        b[1] - a[1] || STILL_ORDER.indexOf(a[0]) - STILL_ORDER.indexOf(b[0]),
    )
    .map(([id]) => POSTER_ARCHETYPES[id]);
  const lead =
    piece.mode === "meme"
      ? POSTER_ARCHETYPES.meme_framing
      : piece.mode === "carousel"
        ? POSTER_ARCHETYPES.carousel_story_arc
        : null;
  return lead ? [lead, ranked[0]!] : [ranked[0]!, ranked[1]!];
}

/** One archetype as the designer reads it in the prompt. */
export function posterArchetypeBrief(archetype: PosterArchetype): string {
  return [
    `${archetype.name} (${archetype.id}). Best for: ${archetype.bestFor}`,
    `Layout: ${archetype.layout}`,
    `Grid: ${archetype.grid}`,
    `Contrast: ${archetype.contrast}`,
    `Focal anchor: ${archetype.focalAnchor}`,
    `Typography: ${archetype.typography}`,
    `Text density: ${archetype.maxTextDensity}`,
    `Avoid: ${archetype.avoid}`,
  ].join("\n");
}

/**
 * Compact menu of all poster archetypes so the harness chooses freely instead
 * of being locked into two regex-matched choices. Flags recent channel
 * archetypes to keep the feed varied and notes when a real site capture is
 * required.
 */
export function allPosterArchetypesMenu(
  mode: PieceHarnessMode,
  recentChannelArchetypes: readonly string[],
  availableAssets: readonly string[],
): string {
  const hasSite = availableAssets.some((name) => /^site-\d+\.png$/.test(name));
  const recent = new Set(
    recentChannelArchetypes.slice(0, RECENT_PENALTIES.length),
  );
  const candidates: PosterArchetypeId[] =
    mode === "carousel"
      ? ["carousel_story_arc", ...STILL_ORDER]
      : mode === "meme"
        ? ["meme_framing", ...STILL_ORDER]
        : [...STILL_ORDER];
  const lines = [
    "Available visual archetypes (pick whichever best serves the idea; avoid repeating recent channel looks):",
    ...candidates.map((id) => {
      const archetype = POSTER_ARCHETYPES[id];
      const tags: string[] = [];
      if (recent.has(id))
        tags.push("used recently on this channel, avoid repeating");
      if (id === "product_ui_spotlight" && !hasSite) {
        tags.push("requires real asset:site-*.png, none attached");
      }
      const suffix = tags.length > 0 ? ` [${tags.join("; ")}]` : "";
      return `- ${id} (${archetype.name}): ${archetype.bestFor}${suffix}`;
    }),
  ];
  return lines.join("\n");
}
