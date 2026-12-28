import sharp from "sharp";
import {
  bareBulletOpenerProblem,
  thirdPartyFirstPersonProblem,
} from "@/lib/social-post-writing";
import type { PieceHarnessMode } from "./poster-archetypes";

export const LOGO_MIN_CONTRAST = 3;
export const DEAD_BOTTOM_UNIFORM_SHARE = 0.85;
export const MOBILE_PREVIEW_WIDTH = 375;
export const MOBILE_BODY_FLOOR_PX = 13;
export const MOBILE_LABEL_FLOOR_PX = 11;
export const MEME_CAPTION_MAX_OVERLAP = 0.55;

/** A capture showing less than this share of its width or height is cut. */
export const CAPTURE_MIN_SHOWN = 0.98;
/** A capture this much taller than wide is a long page, fine to show from its top. */
const LONG_CAPTURE_RATIO = 1.25;
/** A flat band this tall beside a capture inside its frame is empty space. */
export const CAPTURE_FRAME_BAND_MIN_PX = 120;
/** ...or this share of the capture's visible height, whichever is larger. */
const CAPTURE_FRAME_BAND_SHARE = 0.25;
const FLAT_ROW_RANGE = 10;
const FRAME_EDGE_INSET = 8;

/** Text of at least this many characters is read as body copy, not a label. */
const BODY_TEXT_MIN_CHARS = 28;
/** Bare integers up to this are step, slide or list numbers, never a claim. */
const STRUCTURAL_NUMBER_MAX = 12;

export const MECHANICAL_FINDING_CODES = [
  "broken_image",
  "logo_contrast",
  "ungrounded_number",
  "meme_caption_overlap",
  "dead_bottom",
  "mobile_font",
  "outside_frame",
  "term_mismatch",
  "caption_too_long",
  "copy_slop",
  "copy_incomplete",
  "missing_logo",
  "studio_poster_audit",
  "capture_cut",
  "capture_frame_band",
] as const;
export type MechanicalFindingCode = (typeof MECHANICAL_FINDING_CODES)[number];

/** Blocking findings only a new render clears; new words never do. */
export const VISUAL_ONLY_FINDING_CODES: ReadonlySet<MechanicalFindingCode> =
  new Set([
    "broken_image",
    "logo_contrast",
    "studio_poster_audit",
    "capture_cut",
    "capture_frame_band",
  ]);

export interface MechanicalFinding {
  code: MechanicalFindingCode;
  /** `p0` blocks finalize; `warn` is handed to the designer to fix or sign off. */
  severity: "p0" | "warn";
  message: string;
  /** 1-based slide number for a carousel finding. */
  slide?: number;
}

export interface AuditRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AuditTextSize {
  text: string;
  px: number;
}

/** The DOM facts the renderer collects for the audit. */
export interface AuditDomFacts {
  width: number;
  missing: number;
  issues: readonly string[];
  logoRects: readonly AuditRect[];
  textSizes: readonly AuditTextSize[];
  visibleText: string;
  captures?: readonly AuditCaptureView[];
}

/** A placed site capture as the renderer measured it. */
export interface AuditCaptureView {
  name: string;
  naturalWidth: number;
  naturalHeight: number;
  shownWidth: number;
  shownHeight: number;
  cutTop: number;
  /** False when its object-position could not be placed (calc() and the like). */
  exact?: boolean;
  /** A close-up the layout marked with `data-crop="detail"`. */
  detail?: boolean;
  visible: AuditRect;
  frame: AuditRect | null;
}

export interface PieceCopy {
  caption: string;
  firstComment?: string | null;
  headline?: string | null;
  memeTopText?: string | null;
  memeBottomText?: string | null;
  slideCopy?: readonly string[];
}

function channelLuminance(value: number): number {
  const srgb = value / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function luminance(r: number, g: number, b: number): number {
  return (
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b)
  );
}

export function contrastRatio(a: number, b: number): number {
  const [light, dark] = a >= b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * How well a placed logo stands off its surroundings: the contrast between
 * the ring of pixels just outside its box and the logo's own ink (the pixels
 * inside the box that differ from that ring). A logo with no distinguishable
 * ink reads as 1.
 */
export async function logoContrastRatio(
  png: Uint8Array,
  rect: AuditRect,
): Promise<number> {
  const meta = await sharp(png).metadata();
  const frameWidth = meta.width ?? 0;
  const frameHeight = meta.height ?? 0;
  // A thin ring, so a logo on a compact pill is read against the pill.
  const pad = Math.min(
    4,
    Math.max(2, Math.round(Math.min(rect.width, rect.height) * 0.2)),
  );
  const left = Math.max(0, Math.floor(rect.x - pad));
  const top = Math.max(0, Math.floor(rect.y - pad));
  const right = Math.min(frameWidth, Math.ceil(rect.x + rect.width + pad));
  const bottom = Math.min(frameHeight, Math.ceil(rect.y + rect.height + pad));
  const width = right - left;
  const height = bottom - top;
  if (width < 4 || height < 4) return 1;
  const { data, info } = await sharp(png)
    .extract({ left, top, width, height })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const inside = (x: number, y: number) =>
    x + left >= rect.x &&
    x + left < rect.x + rect.width &&
    y + top >= rect.y &&
    y + top < rect.y + rect.height;
  let ringSum = 0;
  let ringCount = 0;
  const inner: number[] = [];
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const at = (y * info.width + x) * info.channels;
      const lum = luminance(data[at]!, data[at + 1]!, data[at + 2]!);
      if (inside(x, y)) inner.push(lum);
      else {
        ringSum += lum;
        ringCount += 1;
      }
    }
  }
  if (ringCount === 0 || inner.length === 0) return 1;
  const background = ringSum / ringCount;
  const ink = inner
    .map((lum) => contrastRatio(lum, background))
    .filter((ratio) => ratio >= 1.15)
    .sort((a, b) => a - b);
  if (ink.length < inner.length * 0.015) return 1;
  return ink[Math.floor(ink.length * 0.8)]!;
}

/**
 * The share of the band above the footer (62% to 94% of the height) that is
 * one flat colour. Above `DEAD_BOTTOM_UNIFORM_SHARE` the lower third is empty.
 */
export async function bottomBandUniformShare(png: Uint8Array): Promise<number> {
  const meta = await sharp(png).metadata();
  const frameWidth = meta.width ?? 0;
  const frameHeight = meta.height ?? 0;
  const top = Math.floor(frameHeight * 0.62);
  const height = Math.floor(frameHeight * 0.94) - top;
  if (frameWidth < 8 || height < 8) return 0;
  const { data, info } = await sharp(png)
    .extract({ left: 0, top, width: frameWidth, height })
    .resize({ width: 96, height: 32, fit: "fill", kernel: "nearest" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const counts = new Map<number, number>();
  const pixels = info.width * info.height;
  for (let index = 0; index < pixels; index += 1) {
    const at = index * info.channels;
    const key =
      ((data[at]! >> 4) << 8) |
      ((data[at + 1]! >> 4) << 4) |
      (data[at + 2]! >> 4);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Math.max(...counts.values()) / pixels;
}

/**
 * Why a placed capture is cut, or null when all of it shows, it is a marked
 * close-up, or its position could not be measured. A long page shown from
 * below its top only warns: a phone screen anchors it with object-position:top.
 */
export function captureCutProblem(
  view: AuditCaptureView,
): { message: string; blocking: boolean } | null {
  if (view.detail || view.exact === false) return null;
  const long = view.naturalHeight > view.naturalWidth * LONG_CAPTURE_RATIO;
  const sides = view.shownWidth < CAPTURE_MIN_SHOWN;
  const top = view.cutTop > 1 - CAPTURE_MIN_SHOWN;
  const height = top || (!long && view.shownHeight < CAPTURE_MIN_SHOWN);
  if (!sides && !height) return null;
  const cut = [
    sides ? `${Math.round(view.shownWidth * 100)}% of its width` : null,
    height ? `${Math.round(view.shownHeight * 100)}% of its height` : null,
  ].filter(Boolean);
  const fix =
    long && !sides
      ? "Anchor the phone page at its top with object-position:top."
      : 'Show the whole capture at its own aspect ratio (width:100%; height:auto; no object-fit:cover, zoom or negative margins), or mark a deliberate close-up with data-crop="detail". If its words are too small to read at the frame\'s full width, choose a layout without it.';
  return {
    message: `asset:${view.name} is cut off: only ${cut.join(" and ")} shows. ${fix}`,
    blocking: sides || !long,
  };
}

/**
 * The tallest run of flat rows between a capture and the edge of the box it
 * sits in, above or below it: a frame sized for a taller picture.
 */
export async function captureFrameBand(
  png: Uint8Array,
  view: AuditCaptureView,
): Promise<number> {
  const frame = view.frame;
  if (!frame) return 0;
  const meta = await sharp(png).metadata();
  // Inset past the frame's own border and rounded corners.
  const left = Math.max(0, Math.round(frame.x) + FRAME_EDGE_INSET);
  const right = Math.min(
    meta.width ?? 0,
    Math.round(frame.x + frame.width) - FRAME_EDGE_INSET,
  );
  const flatRun = async (top: number, bottom: number, upward: boolean) => {
    const from = Math.max(0, Math.round(top));
    const to = Math.min(meta.height ?? 0, Math.round(bottom));
    if (right - left < 8 || to - from < 1) return 0;
    const { data, info } = await sharp(png)
      .extract({ left, top: from, width: right - left, height: to - from })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let run = 0;
    for (let step = 0; step < info.height; step += 1) {
      const y = upward ? info.height - 1 - step : step;
      const low = [255, 255, 255];
      const high = [0, 0, 0];
      for (let x = 0; x < info.width; x += 2) {
        const at = (y * info.width + x) * info.channels;
        for (let c = 0; c < 3; c += 1) {
          low[c] = Math.min(low[c]!, data[at + c]!);
          high[c] = Math.max(high[c]!, data[at + c]!);
        }
      }
      if (high.some((value, c) => value - low[c]! > FLAT_ROW_RANGE)) break;
      run += 1;
    }
    return run;
  };
  const { visible } = view;
  return Math.max(
    await flatRun(visible.y + visible.height, frame.y + frame.height, false),
    await flatRun(frame.y, visible.y, true),
  );
}

function parseNumber(raw: string, suffix: string): number | null {
  const compact = raw.replace(/,(?=\d{3}\b)/g, "").replace(/,/g, ".");
  const value = Number(compact);
  if (!Number.isFinite(value)) return null;
  const scale =
    suffix === "k"
      ? 1e3
      : suffix === "m"
        ? 1e6
        : suffix === "b" || suffix === "bn"
          ? 1e9
          : 1;
  return value * scale;
}

const MONTH_NAME =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const DAY_OF_MONTH = "(?:3[01]|[12]?\\d)(?:st|nd|rd|th)?";
/** A number ends here: no letter or digit follows, and no further digit group. */
const NUMBER_END = "(?![A-Za-z0-9]|[.,]\\d)";

/**
 * Digits that state no claim: round-the-clock, ordinals, clock times and
 * calendar dates. Months are matched capitalised, so "may 30" stays a claim.
 */
const NON_CLAIM_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9])24\/7(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])\d[\d.,]*(?:st|nd|rd|th)\b/gi,
  /(?<![A-Za-z0-9])\d{1,2}:\d{2}(?::\d{2})?(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])\d{4}-\d{1,2}-\d{1,2}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])\d{1,2}([./])\d{1,2}\1\d{2,4}(?![A-Za-z0-9])/g,
  new RegExp(`\\b${MONTH_NAME}\\.? ${DAY_OF_MONTH}${NUMBER_END}`, "g"),
  new RegExp(
    `(?<![A-Za-z0-9$€£.,])${DAY_OF_MONTH} (?:of )?${MONTH_NAME}\\b`,
    "g",
  ),
];

const CLAIM_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(?<!\\d[.,])([$€£])?\\s?(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?)\\s?(%|percent\\b|bn\\b|[kmbx]\\b)?${NUMBER_END}`,
  "gi",
);

/** What a number counts: money, a share, a multiple, or things. */
function unitClass(currency: string | undefined, suffix: string): string {
  if (currency) return currency;
  if (suffix === "%" || suffix === "percent") return "%";
  return suffix === "x" ? "x" : "count";
}

/**
 * Numbers a text states as claims, keyed by unit and value, so `130,000` and
 * `130k` are one claim while `40 customers`, `40%`, `$40` and `40x` are four.
 * A number inside a word (`B2B`, `v2.0`), step and slide numbers (bare
 * integers up to 12), calendar years and `NON_CLAIM_PATTERNS` are left out.
 */
export function claimedNumbers(text: string): Map<string, string> {
  const found = new Map<string, string>();
  const claims = NON_CLAIM_PATTERNS.reduce(
    (rest, pattern) => rest.replace(pattern, " "),
    text,
  );
  for (const match of claims.matchAll(CLAIM_PATTERN)) {
    const [whole, currency, digits, rawSuffix] = match;
    const suffix = (rawSuffix ?? "").toLowerCase();
    const value = parseNumber(digits!, suffix);
    if (value === null) continue;
    const marked = Boolean(currency) || suffix !== "";
    const bare = /^\d+$/.test(digits!);
    if (!marked && bare && value <= STRUCTURAL_NUMBER_MAX) continue;
    if (!marked && bare && value >= 1900 && value <= 2100) continue;
    const key = `${unitClass(currency, suffix)}:${Number(value.toPrecision(12))}`;
    if (!found.has(key)) found.set(key, whole.trim());
  }
  return found;
}

/** Numbers in `text` that none of `sources` states. */
export function ungroundedNumbers(
  text: string,
  sources: readonly string[],
): string[] {
  const grounded = claimedNumbers(sources.join("\n"));
  return [...claimedNumbers(text)]
    .filter(([key]) => !grounded.has(key))
    .map(([, shown]) => shown);
}

/**
 * Product-like terms on the visual that the copy and the verified facts
 * never use in those words: an acronym or a word with a digit, read with the
 * capitalised word beside it (a feature name such as two words of a product).
 * A term is fine when it stands in the sources with either neighbour.
 */
export function unmatchedTerms(
  text: string,
  sources: readonly string[],
): string[] {
  const haystack = sources.join("\n").toLowerCase().replace(/\s+/g, " ");
  const terms = new Set<string>();
  const runs = /\b[A-Z][A-Za-z0-9]*(?: [A-Z][A-Za-z0-9]*)+\b/g;
  for (const [run] of text.replace(/[ \t]+/g, " ").matchAll(runs)) {
    const parts = run.split(" ");
    parts.forEach((word, index) => {
      if (!/^[A-Z]{2,}s?$/.test(word) && !/\d/.test(word)) return;
      const pairs = [
        index > 0 ? `${parts[index - 1]} ${word}` : null,
        index < parts.length - 1 ? `${word} ${parts[index + 1]}` : null,
      ].filter((pair): pair is string => pair !== null);
      if (!pairs.some((pair) => haystack.includes(pair.toLowerCase()))) {
        terms.add(pairs[0]!);
      }
    });
  }
  return [...terms].slice(0, 4);
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2);
}

/**
 * How much a meme's printed text repeats its caption, 0 to 1: the larger of
 * the word-set Jaccard overlap and, when a bar of three words or more stands
 * verbatim in the caption, 1.
 */
export function memeCaptionOverlap(
  memeTexts: readonly (string | null | undefined)[],
  caption: string,
): number {
  const bars = memeTexts
    .map((text) => words(text ?? ""))
    .filter((bar) => bar.length > 0);
  const captionWords = words(caption);
  if (bars.length === 0 || captionWords.length === 0) return 0;
  const captionLine = ` ${captionWords.join(" ")} `;
  if (
    bars.some(
      (bar) => bar.length >= 3 && captionLine.includes(` ${bar.join(" ")} `),
    )
  ) {
    return 1;
  }
  const meme = new Set(bars.flat());
  const captionSet = new Set(captionWords);
  let shared = 0;
  for (const word of meme) if (captionSet.has(word)) shared += 1;
  return shared / (meme.size + captionSet.size - shared);
}

const SLOP_PATTERNS: readonly [RegExp, string][] = [
  [/[—–]/, "an em dash or en dash"],
  [/;/, "a semicolon"],
  [
    /\b(game[- ]chang\w+|unlock\w*|supercharge\w*|revolutioni[sz]\w+|seamless\w*|cutting[- ]edge|elevate\w*|delve\w*|in today's (?:fast[- ]paced )?world|let's dive in)\b/i,
    "a stock marketing phrase",
  ],
];

/** Problems in the words alone, before anything is rendered. */
export function auditPieceCopy(input: {
  mode: PieceHarnessMode;
  copy: PieceCopy;
  verifiedFacts: readonly string[];
  /** Most characters the caption may have on its network, when known. */
  captionLimit?: number | null;
  captionLength?: (text: string) => number;
  /** Optional brand site URL so external citations are distinguished from own links. */
  brandWebsiteUrl?: string | null;
  angle?: string | null;
}): MechanicalFinding[] {
  const { copy, mode } = input;
  const findings: MechanicalFinding[] = [];
  const measure = input.captionLength ?? ((text: string) => text.length);
  if (input.captionLimit && measure(copy.caption) > input.captionLimit) {
    findings.push({
      code: "caption_too_long",
      severity: "p0",
      message: `The caption is ${measure(copy.caption)} characters; this network takes ${input.captionLimit}. Shorten it.`,
    });
  }
  const written = [
    copy.caption,
    copy.firstComment,
    copy.headline,
    copy.memeTopText,
    copy.memeBottomText,
    ...(copy.slideCopy ?? []),
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join("\n");
  for (const [pattern, name] of SLOP_PATTERNS) {
    if (pattern.test(written)) {
      findings.push({
        code: "copy_slop",
        severity: "p0",
        message: `The copy uses ${name}. Rewrite that line in plain words.`,
      });
    }
  }
  const bareBullets = bareBulletOpenerProblem(copy.caption);
  if (bareBullets) {
    findings.push({
      code: "copy_slop",
      severity: "p0",
      message: `The caption ${bareBullets}.`,
    });
  }
  const thirdPartyOur = thirdPartyFirstPersonProblem({
    text: copy.caption,
    headline: copy.headline,
    firstComment: copy.firstComment,
    brandWebsiteUrl: input.brandWebsiteUrl,
    angle: input.angle,
  });
  if (thirdPartyOur) {
    findings.push({
      code: "copy_slop",
      severity: "p0",
      message: `The copy ${thirdPartyOur}.`,
    });
  }
  const loose = ungroundedNumbers(written, input.verifiedFacts);
  if (loose.length > 0) {
    findings.push({
      code: "ungrounded_number",
      severity: "p0",
      message: `The copy states ${loose.join(", ")}, which the verified facts do not hold. Use only numbers from the verified facts, or leave the number out.`,
    });
  }
  if (mode === "meme") {
    const overlap = memeCaptionOverlap(
      [copy.memeTopText, copy.memeBottomText],
      copy.caption,
    );
    if (overlap >= MEME_CAPTION_MAX_OVERLAP) {
      findings.push({
        code: "meme_caption_overlap",
        severity: "p0",
        message: `The caption repeats the text printed in the meme (overlap ${overlap.toFixed(2)}, limit ${MEME_CAPTION_MAX_OVERLAP}). Keep the punchline in the image and write a distinct riff in the caption.`,
      });
    }
  }
  return findings;
}

/**
 * The capture checks for one placed capture. They fail open: a measure that
 * throws gives no finding, and a cut capture only warns on the last render,
 * so a measuring mistake never costs the piece.
 */
async function captureFindings(
  png: Uint8Array,
  view: AuditCaptureView,
  lastRender: boolean,
): Promise<MechanicalFinding[]> {
  try {
    const findings: MechanicalFinding[] = [];
    const cut = captureCutProblem(view);
    if (cut) {
      findings.push({
        code: "capture_cut",
        severity: cut.blocking && !lastRender ? "p0" : "warn",
        message: cut.message,
      });
    }
    const band = await captureFrameBand(png, view);
    if (
      band >=
      Math.max(
        CAPTURE_FRAME_BAND_MIN_PX,
        view.visible.height * CAPTURE_FRAME_BAND_SHARE,
      )
    ) {
      findings.push({
        code: "capture_frame_band",
        severity: "warn",
        message: `asset:${view.name} sits in a box with a ${band}px empty band beside it. Size the box to the capture (height:auto) or give the space to the headline.`,
      });
    }
    return findings;
  } catch {
    return [];
  }
}

/** Pixel and DOM checks on one rendered frame, read against its copy. */
export async function auditRenderedFrame(input: {
  png: Uint8Array;
  dom: AuditDomFacts;
  copy: PieceCopy | null;
  verifiedFacts: readonly string[];
  requireLogo?: boolean;
  /** No render is left after this one: a cut capture only warns. */
  lastRender?: boolean;
  slide?: number;
}): Promise<MechanicalFinding[]> {
  const { dom, copy } = input;
  const at = input.slide ? { slide: input.slide } : {};
  const findings: MechanicalFinding[] = [];
  if (dom.missing > 0) {
    findings.push({
      ...at,
      code: "broken_image",
      severity: "p0",
      message: `${dom.missing} image did not load. Use a registered asset:filename.png.`,
    });
  }
  for (const issue of dom.issues) {
    findings.push({
      ...at,
      code: "outside_frame",
      severity: "p0",
      message: issue,
    });
  }
  if (input.requireLogo && dom.logoRects.length === 0) {
    findings.push({
      ...at,
      code: "missing_logo",
      severity: "warn",
      message:
        'No official brand logo was placed in the layout. Place <img src="asset:logo-dark.png"> or <img src="asset:logo-light.png"> cleanly in a calm corner.',
    });
  }
  for (const rect of dom.logoRects) {
    const ratio = await logoContrastRatio(input.png, rect);
    if (ratio < LOGO_MIN_CONTRAST) {
      findings.push({
        ...at,
        code: "logo_contrast",
        severity: "p0",
        message: `The logo at ${Math.round(rect.x)},${Math.round(rect.y)} has a contrast of ${ratio.toFixed(1)} to 1 against what is behind it (minimum ${LOGO_MIN_CONTRAST} to 1). Switch between asset:logo-light.png and asset:logo-dark.png, or set the logo on a clean pill.`,
      });
    }
  }
  for (const view of dom.captures ?? []) {
    const found = await captureFindings(
      input.png,
      view,
      input.lastRender === true,
    );
    findings.push(...found.map((finding) => ({ ...at, ...finding })));
  }
  const scale = MOBILE_PREVIEW_WIDTH / dom.width;
  const small = dom.textSizes.filter(({ text, px }) => {
    const floor =
      text.trim().length >= BODY_TEXT_MIN_CHARS
        ? MOBILE_BODY_FLOOR_PX
        : MOBILE_LABEL_FLOOR_PX;
    return px * scale < floor;
  });
  if (small.length > 0) {
    const worst = small.reduce((a, b) => (a.px <= b.px ? a : b));
    findings.push({
      ...at,
      code: "mobile_font",
      severity: "warn",
      message: `${small.length} text ${small.length === 1 ? "block is" : "blocks are"} too small on a phone: "${worst.text.trim().slice(0, 50)}" is ${(worst.px * scale).toFixed(1)}px at ${MOBILE_PREVIEW_WIDTH}px wide. Body text needs ${MOBILE_BODY_FLOOR_PX}px there (${Math.ceil(MOBILE_BODY_FLOOR_PX / scale)}px on this artboard) and labels ${MOBILE_LABEL_FLOOR_PX}px (${Math.ceil(MOBILE_LABEL_FLOOR_PX / scale)}px).`,
    });
  }
  const share = await bottomBandUniformShare(input.png);
  if (share > DEAD_BOTTOM_UNIFORM_SHARE) {
    findings.push({
      ...at,
      code: "dead_bottom",
      severity: "warn",
      message: `${Math.round(share * 100)}% of the lower third above the footer is one flat colour. Rebalance the layout so the bottom carries content, or shorten the frame's empty band.`,
    });
  }
  const sources = [
    ...input.verifiedFacts,
    ...(copy
      ? [
          copy.caption,
          copy.firstComment ?? "",
          copy.headline ?? "",
          ...(copy.slideCopy ?? []),
        ]
      : []),
  ];
  const loose = ungroundedNumbers(dom.visibleText, sources);
  if (loose.length > 0) {
    findings.push({
      ...at,
      code: "ungrounded_number",
      severity: "p0",
      message: `The visual shows ${loose.join(", ")}, which neither the caption nor the verified facts state. Remove it or use a number they hold.`,
    });
  }
  const terms = unmatchedTerms(dom.visibleText, sources);
  if (terms.length > 0) {
    findings.push({
      ...at,
      code: "term_mismatch",
      severity: "warn",
      message: `The visual names ${terms.map((term) => `"${term}"`).join(", ")}, which the caption never says in those words. Use the caption's exact product terms.`,
    });
  }
  return findings;
}

export function blockingFindings(
  findings: readonly MechanicalFinding[],
): MechanicalFinding[] {
  return findings.filter((finding) => finding.severity === "p0");
}
