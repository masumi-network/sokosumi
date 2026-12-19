import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  isNeutral,
  normalizeHex,
  SHORT_VIDEO_TEXT_FORMATS,
  type ShortVideoFormat,
  type VideoShape,
} from "@sokosumi/utils";
import { CAPTION_FONT_FAMILY, captionFontsDir, runFfmpeg } from "@/lib/ffmpeg";
import { BrowserBusy } from "@/lib/site-capture";
import { dropJobTempDir, takeJobTempDir } from "@/lib/temp-space";

import { relativeLuminance } from "./palette";
import type { FrameFailure, ReviewMaster } from "./talking-video-review";
import { renderVideoCards, type VideoCardBrand } from "./video-cards";
import {
  fitSubtitleWords,
  pictureTopBelowHook,
  subtitleMargins,
  VIDEO_LAYOUTS,
  type VideoLayout,
  type VideoPicture,
} from "./video-layout";
import { matchesProviderAspect } from "./video-review";
import type { VoiceoverStory } from "./voiceover-story";

export class VideoReviewError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "VideoReviewError";
  }
}

/**
 * The edit every talking video gets after its presenter clip comes back:
 * pauses cut out, a punch-in on every other sentence so each cut reads as a
 * jump cut, a hook line over the first seconds, and word-by-word captions.
 * With a screenshot of the brand's site, the middle sentences show it: the
 * presenter cut out over the page, or the page alone. With the brand's logo,
 * the video ends on a card.
 *
 * All of it is planned from the voice's word timings: the presenter model
 * lip-syncs to that audio, so the clip runs on the same clock.
 *
 * A short has no presenter. The same plan times its shots (the brand's
 * pictures, its site, a text card) per sentence under the voice, or under the
 * music alone when its words are only on screen (`planShortVideo`).
 */

/** A type alias, not an interface: it is stored in the job's JSON settings. */
export type SpokenWord = {
  text: string;
  start: number;
  end: number;
};

/**
 * What a cut shows: the presenter as filmed, the presenter cut out over the
 * brand's page, the page alone, a B-roll clip, one of a short's pictures, or
 * a plain card when a short has neither pictures nor a page.
 */
export type EditShot =
  | "camera"
  | "over-page"
  | "page"
  | "broll"
  | "picture"
  | "card";

/** A stretch of the presenter clip that is kept, and how it is shown. */
export interface EditCut {
  start: number;
  end: number;
  /** How far a camera or page shot is punched in; under 1, a page is inset. */
  zoom: number;
  shot: EditShot;
  /** The picture a short's picture shot shows. */
  picture?: number;
  art?: { text: string; lead?: { file: string; frames: number; text: string } };
  motion?: { index: number; offset: number; duration: number };
  /** How far down the page a short's page shot starts, in pixels. */
  pageFrom?: number;
}

/** Words a short shows one sentence at a time instead of captions. */
export interface ScreenLine {
  start: number;
  end: number;
  text: string;
  style: "Label" | "Number";
}

export interface CaptionEvent {
  start: number;
  end: number;
  words: string[];
  /** Index in `words` of the word being spoken. */
  active: number;
}

export interface TalkingVideoEditPlan {
  cuts: EditCut[];
  /** The sentence each cut belongs to, by index. */
  cutSentence: number[];
  captions: CaptionEvent[];
  lines: ScreenLine[];
  /** Captions sit on a box: a short's shots include pages full of their own text. */
  captionBox: boolean;
  kinetic?: { opening: string; closing: string };
  /** How long the hook line shows. */
  hookSeconds: number;
  /** The cuts' length together, before the end card. */
  speechSeconds: number;
  durationSeconds: number;
  /** Where a launch's date card shows: over the sentence that says when. */
  cardSpan?: { start: number; end: number; text: string };
}

/** The first sentence is the hook and the last the next step: both to camera. */
function sentenceShot(sentence: number, sentences: number): EditShot {
  if (sentence === 0) return "camera";
  if (sentences >= 3 && sentence === sentences - 1) return "camera";
  return sentence % 2 === 1 ? "over-page" : "page";
}

/** Every presenter clip is made, and its photo framed, at this size. */
const PRESENTER_CLIP = { width: 1080, height: 1920 } as const;

/** A silence longer than this between two words is cut out. */
const MAX_PAUSE_SECONDS = 0.3;
const LEAD_SECONDS = 0.06;
const TAIL_SECONDS = 0.1;
/** The last word rings out a little longer than a cut inside the video. */
const FINAL_TAIL_SECONDS = 0.25;
const SENTENCE_ZOOMS = [1, 1.2] as const;
const WORDS_PER_CAPTION = 3;
const HOOK_SECONDS = 2;
/** How long the presenter is seen before the B-roll, and the clip's bounds. */
const BROLL_LEAD_SECONDS = 1;
const BROLL_MIN_SECONDS = 0.8;
const BROLL_MAX_SECONDS = 3;
/** The music bed under the voice, as a share of full volume. */
const MUSIC_VOLUME = 0.3;
const MUSIC_FADE_SECONDS = 0.6;
const LOUDNESS_LUFS = -14;
export const END_CARD_SECONDS = 1.7;
export const TALKING_VIDEO_HOOK_MAX_LENGTH = 48;

const SENTENCE_END = /[.!?。！？][\p{Pf}"')\]]*$/u;

/**
 * Cuts the B-roll into the hook: the presenter opens to camera for a second,
 * then the clip plays under their voice for up to three, and they come back
 * if the first cut runs on. A first cut too short for that is left alone.
 */
function showBrollInHook(
  cuts: EditCut[],
  cutSentence: number[],
  words: readonly SpokenWord[],
  wordCut: number[],
): void {
  const first = cuts[0]!;
  if (first.end - first.start < BROLL_LEAD_SECONDS + BROLL_MIN_SECONDS) return;
  const from = first.start + BROLL_LEAD_SECONDS;
  const wanted = from + BROLL_MAX_SECONDS;
  const until = first.end - wanted < BROLL_MIN_SECONDS ? first.end : wanted;
  const pieces: EditCut[] = [
    { ...first, end: from },
    { ...first, start: from, end: until, shot: "broll" },
    ...(until < first.end ? [{ ...first, start: until }] : []),
  ];
  cuts.splice(0, 1, ...pieces);
  cutSentence.splice(0, 1, ...pieces.map(() => 0));
  wordCut.forEach((cut, index) => {
    if (cut > 0) {
      wordCut[index] = cut + pieces.length - 1;
      return;
    }
    const at = words[index]!.start;
    wordCut[index] = at < from ? 0 : at < until ? 1 : 2;
  });
}

export function spokenInCut(
  words: readonly SpokenWord[],
  cut: EditCut,
): string {
  return words
    .filter((word) => word.end > cut.start && word.start < cut.end)
    .map((word) => word.text.trim())
    .join(" ");
}

/**
 * Whether the opening sentence is long enough to show B-roll under it. A
 * clip the edit would leave out is not made, so it is not paid for.
 */
export function plannedBroll(
  spoken: readonly SpokenWord[],
  clipSeconds: number,
): { spokenDuringShot: string; visibleSeconds: number } | null {
  const shot = planTalkingVideoEdit(spoken, clipSeconds, {
    broll: true,
  })?.cuts.find((cut) => cut.shot === "broll");
  if (!shot) return null;
  const spokenDuringShot = spokenInCut(spoken, shot);
  return {
    spokenDuringShot,
    visibleSeconds: Number((shot.end - shot.start).toFixed(3)),
  };
}

/** Plans the cuts and captions for a clip from its spoken words. */
function planSpeech(
  spoken: readonly SpokenWord[],
  clipSeconds: number,
  options: { siteShots?: boolean; endCard?: boolean; broll?: boolean } = {},
): TalkingVideoEditPlan | null {
  const words = spoken.filter(
    (word) => word.text.trim() && word.end > word.start,
  );
  if (
    !words.length ||
    !Number.isFinite(clipSeconds) ||
    words.some(
      (word, index) =>
        word.start < 0 ||
        word.start >= clipSeconds ||
        !Number.isFinite(word.end) ||
        (index > 0 && word.start <= words[index - 1]!.start),
    )
  )
    return null;
  const sentences =
    words.filter((word) => SENTENCE_END.test(word.text.trim())).length +
    (SENTENCE_END.test(words.at(-1)!.text.trim()) ? 0 : 1);

  const cuts: EditCut[] = [];
  const cutSentence: number[] = [];
  const wordCut: number[] = [];
  let sentence = 0;
  const keep = (cut: EditCut) => {
    cuts.push(cut);
    cutSentence.push(sentence);
  };
  let start = Math.max(0, words[0]!.start - LEAD_SECONDS);
  words.forEach((word, index) => {
    wordCut.push(cuts.length);
    const next = words[index + 1];
    const look = {
      zoom: SENTENCE_ZOOMS[sentence % SENTENCE_ZOOMS.length]!,
      shot: options.siteShots
        ? sentenceShot(sentence, sentences)
        : ("camera" as const),
    };
    const endsSentence = SENTENCE_END.test(word.text.trim());
    if (!next) {
      keep({
        start,
        end: Math.min(clipSeconds, word.end + FINAL_TAIL_SECONDS),
        ...look,
      });
      return;
    }
    const gap = next.start - word.end;
    if (gap > MAX_PAUSE_SECONDS) {
      keep({ start, end: word.end + TAIL_SECONDS, ...look });
      start = next.start - LEAD_SECONDS;
    } else if (endsSentence) {
      const boundary = word.end + Math.max(0, gap) / 2;
      keep({ start, end: boundary, ...look });
      start = boundary;
    }
    if (endsSentence) sentence += 1;
  });

  if (cuts.some((cut) => cut.end <= cut.start || cut.end > clipSeconds))
    return null;
  if (options.broll) showBrollInHook(cuts, cutSentence, words, wordCut);

  const offsets: number[] = [];
  let speechSeconds = 0;
  for (const cut of cuts) {
    offsets.push(speechSeconds);
    speechSeconds += cut.end - cut.start;
  }
  const outTime = (cut: number, sourceTime: number) =>
    offsets[cut]! +
    Math.min(
      cuts[cut]!.end - cuts[cut]!.start,
      Math.max(0, sourceTime - cuts[cut]!.start),
    );

  const groups = cuts.map((): SpokenWord[] => []);
  words.forEach((word, index) => {
    const cut = wordCut[index]!;
    const next = words[index + 1];
    groups[cut]!.push({
      text: word.text.trim(),
      start: outTime(cut, word.start - LEAD_SECONDS),
      end: outTime(
        cut,
        next && wordCut[index + 1] === cut
          ? next.start - LEAD_SECONDS
          : cuts[cut]!.end,
      ),
    });
  });
  return {
    cuts,
    cutSentence,
    captions: groups.flatMap(videoCaptions),
    lines: [],
    captionBox: false,
    hookSeconds: Math.min(HOOK_SECONDS, speechSeconds),
    speechSeconds,
    durationSeconds: speechSeconds + (options.endCard ? END_CARD_SECONDS : 0),
  };
}

/** Keep absolute cue times, including silence around a reaction or product reveal. */
export function videoCaptions(words: readonly SpokenWord[]): CaptionEvent[] {
  const captions: CaptionEvent[] = [];
  for (let index = 0; index < words.length; ) {
    const first = words[index]!;
    const group = [first];
    while (group.length < WORDS_PER_CAPTION) {
      const next = words[index + group.length];
      const last = group.at(-1)!;
      if (
        !next ||
        SENTENCE_END.test(last.text) ||
        next.start - last.end > MAX_PAUSE_SECONDS ||
        next.end - first.start > 1.4 ||
        (group.length === 2 &&
          next.end - first.start > 0.55 &&
          !SENTENCE_END.test(next.text)) ||
        [...group, next].map((word) => word.text).join(" ").length > 15
      )
        break;
      group.push(next);
    }
    const text = group.map((word) => word.text.trim());
    group.forEach((word, active) => {
      const end = group[active + 1]?.start ?? word.end;
      if (end > word.start)
        captions.push({ start: word.start, end, words: text, active });
    });
    index += group.length;
  }
  return captions;
}

/** A short cuts to a new shot at least this often, inside a long sentence. */
const SHORT_SHOT_MAX_SECONDS = 2.6;
/** How far down the page each of a short's page shots starts after the last. */
const SHORT_PAGE_STEP = 640;
/** How many points a list numbers. */
const TOP_THREE_POINTS = 3;
/**
 * A website tour shows every other page shot inset, like a screen, over a
 * blurred copy of itself: a punch-in cut the page's text at its sides.
 */
const SHORT_TOUR_INSET = 0.84;

const OPENING_SHOT_SECONDS = 1.6;
const MIN_SHOT_SECONDS = 0.75;

/** Prefer a clause boundary near the cut. Keep the sound and captions continuous. */
function paceCuts(
  plan: TalkingVideoEditPlan,
  words: readonly SpokenWord[],
  maximum = SHORT_SHOT_MAX_SECONDS,
  opening = HOOK_SECONDS,
): Pick<TalkingVideoEditPlan, "cuts" | "cutSentence"> {
  const cuts: EditCut[] = [];
  const cutSentence: number[] = [];
  plan.cuts.forEach((cut, index) => {
    const add = (start: number, end: number) => {
      cuts.push({ ...cut, start, end });
      cutSentence.push(plan.cutSentence[index]!);
    };
    let start = cut.start;
    while (
      cut.shot !== "broll" &&
      cut.end - start > (cuts.length === 0 ? opening : maximum)
    ) {
      const remaining = cut.end - start;
      const target =
        start +
        (cuts.length === 0
          ? OPENING_SHOT_SECONDS
          : remaining / Math.ceil(remaining / maximum));
      let boundary = Math.min(target, cut.end - MIN_SHOT_SECONDS);
      let best = Infinity;
      for (const [i, word] of words.entries()) {
        if (
          word.start < start + MIN_SHOT_SECONDS ||
          word.start > cut.end - MIN_SHOT_SECONDS ||
          word.start - start > (cuts.length === 0 ? opening : maximum) ||
          Math.abs(word.start - target) > 0.45
        )
          continue;
        const score =
          Math.abs(word.start - target) -
          (/[,;:，、]$/.test(words[i - 1]?.text ?? "") ? 0.35 : 0);
        if (score < best) {
          best = score;
          boundary = word.start;
        }
      }
      add(start, boundary);
      start = boundary;
    }
    add(start, cut.end);
  });
  return { cuts, cutSentence };
}

export function planVoiceover(
  words: readonly SpokenWord[],
  seconds: number,
): TalkingVideoEditPlan | null {
  const base = planSpeech(words, seconds, { endCard: true });
  if (!base) return null;
  const { cuts, cutSentence } = paceCuts(base, words, 3, 3);
  const opening = base.cuts
    .filter((_, i) => base.cutSentence[i] === 0)
    .map((cut) => spokenInCut(words, cut))
    .join(" ");
  return {
    ...base,
    kinetic: {
      opening: opening.length <= 78 ? opening : spokenInCut(words, cuts[0]!),
      closing: "",
    },
    hookSeconds: 0,
    cutSentence,
    cuts: cuts.map((cut, picture) => ({
      ...cut,
      shot: "picture",
      picture,
      zoom: 1,
    })),
  };
}

export function planTalkingVideoEdit(
  spoken: readonly SpokenWord[],
  clipSeconds: number,
  options: { siteShots?: boolean; endCard?: boolean; broll?: boolean } = {},
): TalkingVideoEditPlan | null {
  const base = planSpeech(spoken, clipSeconds, options);
  if (!base) return null;
  const { cuts, cutSentence } = paceCuts(base, spoken);
  let pages = 0;
  cuts.forEach((cut, index) => {
    const previous = cuts[index - 1];
    if (
      previous &&
      previous.end === cut.start &&
      cutSentence[index] === cutSentence[index - 1] &&
      previous.shot === cut.shot &&
      cut.shot !== "broll"
    ) {
      if (options.siteShots)
        cut.shot = previous.shot === "page" ? "camera" : "page";
      else cut.zoom = previous.zoom === 1 ? 1.2 : 1;
    }
    if (cut.shot === "page")
      cut.pageFrom = PAGE_PAN_FROM + pages++ * SHORT_PAGE_STEP;
  });
  return {
    ...base,
    cuts,
    cutSentence,
    hookSeconds: Math.min(base.hookSeconds, cuts[0]!.end - cuts[0]!.start),
  };
}

export interface ShortVideoPlanOptions {
  format: ShortVideoFormat;
  /** How many of the brand's pictures the short can show. */
  pictures: number;
  /** A screenshot of the brand's site can be shown. */
  page: boolean;
  endCard: boolean;
}

/**
 * What a short's cut shows. Each format leans on its own source and falls
 * back to the next one the short has: pictures, then the page, then a card.
 */
function shortShot(
  options: ShortVideoPlanOptions,
  index: number,
  sentence: number,
  sentences: number,
): Pick<EditCut, "shot" | "zoom" | "picture" | "pageFrom"> {
  const page = (step: number, zoom = 1) =>
    ({ shot: "page", zoom, pageFrom: step * SHORT_PAGE_STEP }) as const;
  const picture = (step: number) =>
    options.pictures > 0
      ? ({
          shot: "picture",
          zoom: 1,
          picture:
            step < options.pictures || options.pictures < 3
              ? step % options.pictures
              : 1 + ((step - 1) % (options.pictures - 1)),
        } as const)
      : options.page
        ? page(step)
        : ({ shot: "card", zoom: 1 } as const);
  switch (options.format) {
    case "site_tour":
      return options.page
        ? page(index, index % 2 === 1 ? SHORT_TOUR_INSET : 1)
        : picture(index);
    case "top_three":
      return options.page && sentences >= 3 && sentence === sentences - 1
        ? page(0)
        : picture(index);
    case "slideshow":
    case "launch":
      return picture(index);
    case "voiceover": {
      if (!options.page || !options.pictures) return picture(index);
      const beforeSite =
        sentences > 1 || options.pictures > 2 ? options.pictures : 1;
      if (index < beforeSite) return picture(index);
      const step = index - beforeSite;
      return step % 2 === 0
        ? page(step / 2)
        : picture(beforeSite + (step - 1) / 2);
    }
  }
}

/** The text of each sentence, in the order the plan counts them. */
function sentenceTexts(words: readonly SpokenWord[]): string[] {
  const texts: string[][] = [[]];
  for (const word of words) {
    const text = word.text.trim();
    if (!text) continue;
    texts.at(-1)!.push(text);
    if (SENTENCE_END.test(text)) texts.push([]);
  }
  return texts
    .filter((sentence) => sentence.length > 0)
    .map((sentence) => sentence.join(" "));
}

/**
 * Plans a short without a presenter: the voice (or, for words shown on
 * screen, their reading time) is cut like a presenter clip, and each cut
 * shows one of the brand's pictures or its site. A long sentence
 * is split into several shots, so the picture keeps changing in a slideshow.
 * Ordered voiceovers keep the same picture moving through the sentence.
 */
export function planShortVideo(
  spoken: readonly SpokenWord[],
  clipSeconds: number,
  options: ShortVideoPlanOptions,
): TalkingVideoEditPlan | null {
  const base = planSpeech(spoken, clipSeconds, {
    endCard: options.endCard,
  });
  if (!base) return null;
  const onScreen = SHORT_VIDEO_TEXT_FORMATS.includes(options.format);
  const { cuts, cutSentence } = paceCuts(base, spoken);
  const sentences = (cutSentence.at(-1) ?? 0) + 1;
  const spans: { start: number; end: number }[] = [];
  let at = 0;
  const starts = cuts.map((cut, index) => {
    const sentence = cutSentence[index]!;
    const start = at;
    at += cut.end - cut.start;
    spans[sentence] = { start: spans[sentence]?.start ?? start, end: at };
    return start;
  });
  // A pacing cut within a sentence must not spend the next line's proof or restart its motion.
  const ordered =
    options.format === "voiceover" && sentences > 1 && options.pictures > 1;
  let motionIndex = -1;
  const shots = cuts.map(({ start, end }, index): EditCut => {
    const sentence = cutSentence[index]!;
    const shot = shortShot(
      options,
      ordered ? sentence : index,
      sentence,
      sentences,
    );
    const cut: EditCut = { start, end, ...shot };
    if (cut.shot === "picture" || (ordered && cut.shot === "page")) {
      if (
        cut.shot === "picture" &&
        (!ordered || sentence !== cutSentence[index - 1])
      )
        motionIndex++;
      const span = spans[sentence]!;
      cut.motion = {
        index: motionIndex,
        offset: ordered ? starts[index]! - span.start : 0,
        duration: ordered ? span.end - span.start : end - start,
      };
    }
    return cut;
  });
  const texts = sentenceTexts(spoken);
  const lines: ScreenLine[] = [];
  if (onScreen) {
    spans.forEach((span, sentence) => {
      const text = texts[sentence];
      if (span && text) lines.push({ ...span, text, style: "Label" });
    });
  }
  // The first sentence names the list, the next three are its points, and
  // what follows says what to do next.
  if (options.format === "top_three" && sentences === TOP_THREE_POINTS + 2) {
    for (let sentence = 1; sentence <= TOP_THREE_POINTS; sentence += 1) {
      const span = spans[sentence];
      if (span)
        lines.push({ ...span, text: String(sentence), style: "Number" });
    }
  }
  // The second sentence says when, and the hook keeps the first to itself;
  // a launch told in one sentence shows its date over that sentence.
  const dated = sentences > 1 ? 1 : 0;
  const dateSpan = options.format === "launch" ? spans[dated] : undefined;
  const dateText = texts[dated];
  return {
    ...base,
    cuts: shots,
    cutSentence,
    captions: onScreen ? [] : base.captions,
    lines,
    captionBox: true,
    ...(dateSpan && dateText
      ? { cardSpan: { ...dateSpan, text: dateText } }
      : {}),
    // A list's hook names it; a launch's makes way for its date card.
    hookSeconds:
      shots[0]!.shot === "page"
        ? 0
        : Math.min(
            base.hookSeconds,
            ordered ? spans[0]!.end : shots[0]!.end - shots[0]!.start,
          ),
  };
}

/** Seconds a word shown on screen stays, by its length, and a sentence's hold. */
const READ_WORD_SECONDS = 0.22;
const READ_CHARACTER_SECONDS = 0.035;
const READ_SENTENCE_HOLD_SECONDS = 0.5;

/**
 * Times the words of a short that is read, not spoken: as long as a person
 * takes to read them, with a hold after each sentence. A line without an end
 * mark is its own sentence.
 */
export function readingTimings(script: string, seconds?: number): SpokenWord[] {
  const words = script
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const parts = line.split(/\s+/);
      const last = parts.length - 1;
      if (!SENTENCE_END.test(parts[last]!)) parts[last] = `${parts[last]}.`;
      return parts;
    });
  let at = 0;
  const timings = words.map((text) => {
    const start = at;
    at +=
      READ_WORD_SECONDS +
      READ_CHARACTER_SECONDS * text.length +
      (SENTENCE_END.test(text) ? READ_SENTENCE_HOLD_SECONDS : 0);
    return { text, start, end: at };
  });
  if (!seconds || !at) return timings;
  const scale = seconds / at;
  return timings.map(({ text, start, end }) => ({
    text,
    start: start * scale,
    end: end * scale,
  }));
}

function assTime(seconds: number): string {
  const centiseconds = Math.max(0, Math.round(seconds * 100));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(centiseconds / 360_000)}:${pad(Math.floor(centiseconds / 6000) % 60)}:${pad(Math.floor(centiseconds / 100) % 60)}.${pad(centiseconds % 100)}`;
}

/** Braces and backslashes start ASS override codes; a line break ends the event. */
function assText(text: string): string {
  return text
    .replace(/[{}\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The logo is fitted into this box before it is placed. */
export const END_CARD_LOGO_BOX = { width: 640, height: 320 } as const;
/** Pixels a second the page drifts behind the presenter, and pans alone. */
const OVER_PAGE_DRIFT = 24;
const PAGE_PAN = 70;
/** A page shown alone starts this far down, past what the presenter stood on. */
const PAGE_PAN_FROM = 1000;

const WHITE = "&H00FFFFFF";
const INK = "&H00101010";
/** ASS colours are blue-green-red: this is yellow. */
const SPOKEN = "&H0000E6FF";
/** Relative luminance of `INK` (#101010), for WCAG contrast checks. */
const INK_LUMINANCE = 0.005181516702;
const MIN_ACCENT_CONTRAST = 4.5;

/**
 * Picks the brand's first non-neutral colour with high WCAG contrast (>= 4.5)
 * against the dark caption outline/box (`#101010`), formatted as ASS
 * `&H00BBGGRR`. Returns null when none qualifies so captions keep yellow.
 */
export function talkingVideoCaptionAccent(
  colors: readonly string[],
): string | null {
  for (const raw of colors) {
    const hex = normalizeHex(raw);
    if (!hex || isNeutral(hex)) continue;
    const contrast = (relativeLuminance(hex) + 0.05) / (INK_LUMINANCE + 0.05);
    if (contrast < MIN_ACCENT_CONTRAST) continue;
    const r = hex.slice(1, 3);
    const g = hex.slice(3, 5);
    const b = hex.slice(5, 7);
    return `&H00${b}${g}${r}`.toUpperCase();
  }
  return null;
}

/**
 * The captions and the hook line as an ASS subtitle file. Captions sit just
 * above the bottom of the layout's safe area and wrap inside its sides; the
 * hook line sits at its top.
 */
export function talkingVideoSubtitles(
  plan: TalkingVideoEditPlan,
  hookLine: string | null,
  /** The line under the logo on the end card, and whether the card is dark. */
  endCard: { text: string; dark: boolean } | null = null,
  layout: VideoLayout = VIDEO_LAYOUTS["9:16"],
  /** Spoken-word accent in ASS `&H00BBGGRR` format; defaults to yellow. */
  accentColour: string | null = null,
  repair: readonly { start: number; end: number }[] = [],
): string {
  const spoken = accentColour ?? SPOKEN;
  const { frame, text: sizes } = layout;
  const { top, bottom } = layout.safe;
  const { left, right: rightMargin } = subtitleMargins(layout);
  const style = (
    name: string,
    values: {
      size: number;
      colour: string;
      outlineColour: string;
      borderStyle: 1 | 3;
      outline: number;
      alignment: 2 | 8;
      marginV: number;
    },
  ) =>
    `Style: ${name},${CAPTION_FONT_FAMILY},${values.size},${values.colour},${values.colour},${values.outlineColour},${values.outlineColour},0,0,0,0,100,100,0,0,${values.borderStyle},${values.outline},0,${values.alignment},${left},${rightMargin},${values.marginV},1`;
  const dialogue = (
    name: "Caption" | "Hook" | "Card" | "Label" | "Number",
    size: number,
    { start, end }: { start: number; end: number },
    words: string[],
    active?: number,
  ) => {
    const compact = repair.some((span) => span.start < end && span.end > start);
    const margins = subtitleMargins(layout, compact);
    const fit = fitSubtitleWords(
      words,
      Math.floor(
        (frame.width - margins.left - margins.right) *
          (plan.kinetic ? 0.94 : 1),
      ),
      compact ? Math.floor(size * 0.88) : size,
    );
    const font = fit.size < size ? `{\\fs${fit.size}}` : "";
    const text = fit.words
      .map((rows, index) => {
        const word = rows.join("\\N");
        if (plan.kinetic && index === active && !compact)
          return `{\\c${spoken}&\\fscx106\\fscy106\\t(0,110,\\fscx100\\fscy100)\\shad3}${word}{\\shad0\\fscx100\\fscy100\\c${WHITE}&}`;
        return index === active
          ? `{\\c${compact ? SPOKEN : spoken}&}${word}{\\c${WHITE}&}`
          : word;
      })
      .join(" ");
    const caption = name === "Caption";
    const styleName = compact && caption && !plan.kinetic ? "CaptionBox" : name;
    const override = compact
      ? `${margins.left},${margins.right},${caption || name === "Card" ? 0 : top + 90}`
      : "0,0,0";
    return `Dialogue: ${caption ? 0 : 1},${assTime(start)},${assTime(end)},${styleName},,${override},,${font}${text}`;
  };
  const hook = hookLine ? assText(hookLine) : "";
  const hookEnd = Math.min(
    plan.hookSeconds,
    ...plan.lines.map((line) => line.start),
  );
  const events = [
    ...(hook && hookEnd > 0
      ? [
          dialogue(
            "Hook",
            sizes.hook,
            { start: 0, end: hookEnd },
            hook.split(" "),
          ),
        ]
      : []),
    ...(!plan.kinetic && endCard && assText(endCard.text)
      ? [
          dialogue(
            "Card",
            sizes.card,
            { start: plan.speechSeconds, end: plan.durationSeconds },
            assText(endCard.text).split(" "),
          ),
        ]
      : []),
    ...plan.lines.flatMap((line) =>
      assText(line.text)
        ? [
            dialogue(
              line.style,
              line.style === "Label" ? sizes.label : sizes.number,
              line,
              assText(line.text).split(" "),
            ),
          ]
        : [],
    ),
    ...plan.captions.map((caption) =>
      dialogue(
        "Caption",
        sizes.caption,
        caption,
        caption.words.map(assText),
        caption.active,
      ),
    ),
  ];
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${frame.width}`,
    `PlayResY: ${frame.height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    style("Caption", {
      size: sizes.caption,
      colour: WHITE,
      outlineColour: INK,
      ...(plan.captionBox
        ? { borderStyle: 3, outline: 14 }
        : { borderStyle: 1, outline: 8 }),
      alignment: 2,
      marginV: frame.height - bottom + 30,
    }),
    ...(repair.length
      ? [
          style("CaptionBox", {
            size: sizes.caption,
            colour: WHITE,
            outlineColour: INK,
            borderStyle: 3,
            outline: 14,
            alignment: 2,
            marginV: frame.height - bottom + 70,
          }),
        ]
      : []),
    style("Hook", {
      size: sizes.hook,
      colour: WHITE,
      outlineColour: INK,
      borderStyle: 1,
      outline: 7,
      alignment: 8,
      marginV: top + 50,
    }),
    // A short's own words: a label over a picture, or a list point's number.
    style("Label", {
      size: sizes.label,
      colour: INK,
      outlineColour: WHITE,
      borderStyle: 3,
      outline: 22,
      alignment: 8,
      marginV: top + 50,
    }),
    style("Number", {
      size: sizes.number,
      colour: spoken,
      outlineColour: INK,
      borderStyle: 1,
      outline: 10,
      alignment: 8,
      marginV: top + 20,
    }),
    style("Card", {
      size: sizes.card,
      colour: endCard?.dark === false ? INK : WHITE,
      outlineColour: endCard?.dark === false ? WHITE : INK,
      borderStyle: 1,
      outline: 0,
      alignment: 8,
      marginV: layout.endCard.textTop,
    }),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}

/** A path as a value inside an ffmpeg filter argument. */
export function filterPath(value: string): string {
  return value.replace(/[\\:',[\];]/g, (character) => `\\${character}`);
}

export interface TalkingVideoEditFiles {
  /** The presenter clip, with its sound. A short has none. */
  clip?: string;
  /** A short's voice. A short whose words are only on screen has none. */
  voice?: string;
  subtitles: string;
  fontsDir: string;
  output: string;
  /** A screenshot of the brand's page, at least the frame's width and height. */
  page?: string;
  /** The clip's matte: white where the presenter is. Same frames as `clip`. */
  alpha?: string;
  /** A short's pictures, each the size of the frame. */
  pictures?: string[];
  viewports?: VideoPicture["viewport"][];
  /** The colour of a card with no picture behind it, as `0xRRGGBB`. */
  cardColour?: string;
  /** Present when the video ends on a card. */
  endCard?: { logo: string; dark: boolean };
  /** A clip shown in the hook. */
  broll?: string;
  /** An instrumental bed, looped under the whole video. */
  music?: string;
  /** Designed stills over the cut, each a transparent PNG the frame's size. */
  cards?: { png: string; start: number; end: number }[];
}

/** A card fades in and out over this long. */
const CARD_FADE_SECONDS = 0.25;

/** Music under a voice is a bed; without one, it carries the short. */
const MUSIC_UNDER_WORDS_VOLUME = 0.9;
const STEREO =
  "aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo";

export function videoMusicMix({
  voice,
  music,
  seconds,
  hasVoice,
  volume = hasVoice ? MUSIC_VOLUME : MUSIC_UNDER_WORDS_VOLUME,
}: {
  voice: string;
  music: string;
  seconds: number;
  hasVoice: boolean;
  /** Share of full volume; music mastered loud is laid lower than a bed. */
  volume?: number;
}): string[] {
  const fadeFrom = Math.max(0, seconds - MUSIC_FADE_SECONDS);
  // FFmpeg 6 can hang after muxing a looped input. Loop decoded samples for at most one edit.
  const trim = `aloop=loop=-1:size=${Math.ceil(44100 * seconds)},atrim=duration=${seconds.toFixed(3)},afade=t=out:st=${fadeFrom.toFixed(3)}:d=${MUSIC_FADE_SECONDS}`;
  return [
    `[${music}]${STEREO},volume=${volume},${trim}[${hasVoice ? "score" : "bed"}]`,
    ...(hasVoice
      ? [
          `[${voice}]asplit=2[dialogue][key]`,
          "[score][key]sidechaincompress=threshold=0.025:ratio=4:attack=10:release=240[bed]",
        ]
      : []),
    `[${hasVoice ? "dialogue" : voice}][bed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]`,
  ];
}

/**
 * The shot a cut can show with the files there are. A presenter video falls
 * back to its camera; a short to its pictures, its page, then a card.
 */
function availableShot(cut: EditCut, files: TalkingVideoEditFiles): EditShot {
  const has: Record<EditShot, boolean> = {
    camera: Boolean(files.clip),
    "over-page": Boolean(files.clip && files.alpha && files.page),
    page: Boolean(files.page),
    broll: Boolean(files.broll),
    picture: Boolean(files.pictures?.length),
    card: true,
  };
  if (has[cut.shot]) return cut.shot;
  if (files.clip) return "camera";
  return (["picture", "page", "card"] as const).find((shot) => has[shot])!;
}

/**
 * ffmpeg arguments that cut the clip to the plan and burn the subtitles in.
 * Each cut is its own seeked input, so the cuts decode one after another and
 * nothing waits in memory.
 */
export function talkingVideoEditArgs(
  plan: TalkingVideoEditPlan,
  files: TalkingVideoEditFiles,
  layout: VideoLayout = VIDEO_LAYOUTS["9:16"],
): string[] {
  const { frame, overPage, picturePan } = layout;
  const inputs: string[] = [];
  let inputCount = 0;
  const addInput = (...args: string[]) => {
    inputs.push(...args);
    return inputCount++;
  };
  const size = `${frame.width}:${frame.height}`;
  const graph: string[] = [];
  const parts: string[] = [];
  const pictures = files.pictures ?? [];
  let pictureIndex = 0;
  let cutStart = 0;

  const movingCard = (
    file: string,
    frames: number,
    reverse: boolean,
    label: string,
  ) => {
    const image = addInput("-i", file);
    const ease = `pow(1-on/${Math.max(1, frames - 1)},2)`;
    const t = reverse ? ease : `1-${ease}`;
    graph.push(
      `[${image}:v]format=yuv444p,zoompan=z='1+0.03*(${t})':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)*0.36':s=${frame.width}x${frame.height}:d=${frames}:fps=30,setsar=1[${label}]`,
    );
  };

  plan.cuts.forEach((cut, index) => {
    const underHook = cutStart < plan.hookSeconds;
    cutStart += cut.end - cut.start;
    const seconds = (cut.end - cut.start).toFixed(3);
    const seek = ["-ss", cut.start.toFixed(3), "-t", seconds];
    const still = ["-loop", "1", "-framerate", "30", "-t", seconds];
    const spoken = files.clip ?? files.voice;
    const audio = spoken
      ? addInput(...seek, "-i", spoken)
      : addInput(
          ...["-f", "lavfi", "-t", seconds],
          ...["-i", "anullsrc=r=44100:cl=stereo"],
        );
    const clip = audio;
    const shot = availableShot(cut, files);
    const elapsed = cut.motion?.offset ?? 0;
    const time = elapsed ? `(t+${elapsed.toFixed(3)})` : "t";
    if (shot === "camera" && layout.camera === "pillar") {
      const width = 2 * Math.round(PRESENTER_CLIP.width / cut.zoom / 2);
      const height = 2 * Math.round(PRESENTER_CLIP.height / cut.zoom / 2);
      graph.push(
        `[${clip}:v]scale=${PRESENTER_CLIP.width}:${PRESENTER_CLIP.height},crop=${width}:${height}:(iw-ow)/2:0,split[ca${index}][cf${index}]`,
        `[ca${index}]scale=${size}:force_original_aspect_ratio=increase,crop=${size},boxblur=24,drawbox=c=black@0.25:t=fill,setsar=1[cb${index}]`,
        `[cf${index}]scale=-2:${frame.height}[cp${index}]`,
        `[cb${index}][cp${index}]overlay=(W-w)/2:0,setsar=1,fps=30[v${index}]`,
      );
    } else if (shot === "camera") {
      const width = 2 * Math.round(frame.width / cut.zoom / 2);
      const height = 2 * Math.round(frame.height / cut.zoom / 2);
      // Punched in from the layout's top, where the presenter's face is.
      graph.push(
        `[${clip}:v]scale=${PRESENTER_CLIP.width}:${PRESENTER_CLIP.height},crop=${width}:${height}:(iw-ow)/2:${layout.cameraTop},scale=${size},setsar=1,fps=30[v${index}]`,
      );
    } else if (shot === "broll") {
      const broll = addInput(
        ...(files.clip ? [] : ["-stream_loop", "-1"]),
        ...["-t", seconds, "-i", files.broll!],
      );
      // A vertical clip in a widescreen frame is shown whole, like the presenter.
      graph.push(
        ...(layout.camera === "pillar"
          ? [
              `[${broll}:v]split[ra${index}][rf${index}]`,
              `[ra${index}]scale=${size}:force_original_aspect_ratio=increase,crop=${size},boxblur=24,drawbox=c=black@0.25:t=fill,setsar=1[rb${index}]`,
              `[rf${index}]scale=-2:${frame.height}[rp${index}]`,
              `[rb${index}][rp${index}]overlay=(W-w)/2:0,setsar=1,fps=30[v${index}]`,
            ]
          : [
              `[${broll}:v]scale=${size}:force_original_aspect_ratio=increase,crop=${size},setsar=1,fps=30[v${index}]`,
            ]),
      );
    } else if (shot === "picture" && plan.kinetic) {
      const frames = Math.max(1, Math.floor(Number(seconds) * 30));
      const lead = cut.art?.lead;
      const file = pictures[index]!;
      if (lead) {
        movingCard(lead.file, lead.frames, false, `lead${index}`);
        movingCard(file, frames - lead.frames, true, `stat${index}`);
        graph.push(`[lead${index}][stat${index}]concat=n=2:v=1:a=0[v${index}]`);
      } else movingCard(file, frames, index % 2 === 1, `v${index}`);
    } else if (shot === "picture") {
      const source = (cut.picture ?? index) % pictures.length;
      const picture = addInput(...still, "-i", pictures[source]!);
      let viewport = files.viewports?.[source];
      if (viewport && underHook) {
        const top = Math.max(viewport.top, pictureTopBelowHook(layout));
        viewport = { top, height: viewport.top + viewport.height - top };
      }
      // Every other picture pans up instead of down.
      const motion = cut.motion?.index ?? pictureIndex++;
      const duration = cut.motion?.duration.toFixed(3) ?? seconds;
      const along =
        motion % 4 === 0 ? `${time}/${duration}` : `(1-${time}/${duration})`;
      const pan = `scale=${picturePan.width}:${picturePan.height},crop=${size}:(iw-ow)/2:'(ih-oh)*${along}'`;
      const frames = Math.max(1, Math.round(Number(duration) * 30) - 1);
      const frameAt = elapsed ? `(on+${Math.round(elapsed * 30)})` : "on";
      const progress =
        motion % 4 === 1
          ? `min(1,${frameAt}/${frames})`
          : `max(0,1-${frameAt}/${frames})`;
      const zoom = Math.min(0.08, picturePan.width / frame.width - 1).toFixed(
        3,
      );
      const push = `format=yuv444p,zoompan=z='1+${zoom}*${progress}':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':s=${frame.width}x${frame.height}:d=1:fps=30`;
      if (cut.zoom < 1) {
        const { safe } = layout;
        const width = 2 * Math.floor((safe.right - safe.left) / 2);
        const top = viewport?.top ?? safe.top;
        const height =
          viewport?.height ??
          2 *
            Math.floor((safe.bottom - safe.top - layout.text.caption * 2) / 2);
        graph.push(
          `[${picture}:v]split[pa${index}][pf${index}]`,
          `[pa${index}]${pan},boxblur=24,drawbox=c=black@0.35:t=fill[pb${index}]`,
          `[pf${index}]scale=${width}:${height}:force_original_aspect_ratio=decrease[pt${index}]`,
          `[pb${index}][pt${index}]overlay=${safe.left}+(${width}-w)/2:${top}+(${height}-h)/2,setsar=1,fps=30[v${index}]`,
        );
      } else if (viewport) {
        const { left, right } = layout.safe;
        const progress = `clip((${time}/${duration}-0.1)/0.8,0,1)`;
        graph.push(
          `[${picture}:v]split[pa${index}][pf${index}]`,
          `[pa${index}]scale=${size}:force_original_aspect_ratio=increase,crop=${size},boxblur=38,drawbox=c=black@0.76:t=fill[pb${index}]`,
          `[pf${index}]crop=iw:${viewport.height}:0:'(ih-oh)*${progress}'[pt${index}]`,
          `[pb${index}][pt${index}]overlay=(${left + right}-w)/2:${viewport.top},setsar=1,fps=30[v${index}]`,
        );
      } else
        graph.push(
          `[${picture}:v]${motion % 2 === 0 ? pan : push},setsar=1,fps=30[v${index}]`,
        );
    } else if (shot === "card") {
      const card = addInput(
        ...["-f", "lavfi", "-t", seconds],
        ...[
          "-i",
          `color=c=${files.cardColour ?? "0x101010"}:s=${frame.width}x${frame.height}:r=30`,
        ],
      );
      graph.push(`[${card}:v]setsar=1,fps=30[v${index}]`);
    } else if (
      shot === "page" &&
      (cut.zoom < 1 || layout === VIDEO_LAYOUTS["9:16"])
    ) {
      const page = addInput(...still, "-i", files.page!);
      const vertical = layout === VIDEO_LAYOUTS["9:16"];
      const { safe } = layout;
      const available = safe.bottom - safe.top - 2 * layout.text.caption - 70;
      const width =
        2 *
        Math.round(
          ((vertical ? safe.right - safe.left : frame.width) * cut.zoom) / 2,
        );
      const height =
        2 * Math.round(((vertical ? available : frame.height) * cut.zoom) / 2);
      const offset = vertical
        ? `${safe.left}+${safe.right - safe.left}/2-w/2:${safe.top}+${available}/2-h/2`
        : "(W-w)/2:(H-h)/2";
      graph.push(
        `[${page}:v]split[pa${index}][pf${index}]`,
        `[pa${index}]crop=${size}:0:${cut.pageFrom ?? PAGE_PAN_FROM},boxblur=24,drawbox=c=black@0.35:t=fill,setsar=1[pb${index}]`,
        `[pf${index}]scale=${width}:-2,crop=${width}:${height}:0:'min(ih-oh,${Math.round(((cut.pageFrom ?? PAGE_PAN_FROM) * width) / frame.width)}+${PAGE_PAN}*${time})'[pt${index}]`,
        `[pb${index}][pt${index}]overlay=${offset},setsar=1,fps=30[v${index}]`,
      );
    } else if (shot === "page") {
      const page = addInput(...still, "-i", files.page!);
      const width = 2 * Math.round(frame.width / cut.zoom / 2);
      const height = 2 * Math.round(frame.height / cut.zoom / 2);
      graph.push(
        `[${page}:v]crop=${width}:${height}:(iw-ow)/2:'min(ih-oh,${cut.pageFrom ?? PAGE_PAN_FROM}+${PAGE_PAN}*${time})',scale=${size},setsar=1,fps=30[v${index}]`,
      );
    } else {
      const alpha = addInput(...seek, "-i", files.alpha!);
      const page = addInput(...still, "-i", files.page!);
      const person = `${overPage.presenter.width}:${overPage.presenter.height}`;
      graph.push(
        `[${clip}:v]scale=${person}[p${index}]`,
        `[${alpha}:v]scale=${person},format=gray[m${index}]`,
        `[p${index}][m${index}]alphamerge[c${index}]`,
        `[${page}:v]split[pa${index}][pf${index}]`,
        `[pa${index}]crop=${size}:0:0,boxblur=24,setsar=1[pb${index}]`,
        `[pf${index}]scale=${overPage.page.width}:-2,crop=${overPage.page.width}:${overPage.page.height}:0:'min(ih-oh,${OVER_PAGE_DRIFT}*t)'[pt${index}]`,
        `[pb${index}][pt${index}]overlay=${overPage.pageX}:${overPage.pageY ?? 0}[b${index}]`,
        `[b${index}][c${index}]overlay=${overPage.presenterX}:H-h:shortest=1,setsar=1,fps=30[v${index}]`,
      );
    }
    // Concat pads sound to the longer stream. Round pictures down here and
    // restore 30 fps after joining, or fractional frames cut off the last word.
    const wholeFrames = Math.max(1, Math.floor(Number(seconds) * 30));
    graph.push(
      `[v${index}]trim=end_frame=${wholeFrames}[shot${index}]`,
      `[${audio}:a]${STEREO}[a${index}]`,
    );
    parts.push(`[shot${index}][a${index}]`);
  });

  if (files.endCard) {
    const seconds = END_CARD_SECONDS.toFixed(3);
    if (plan.kinetic)
      movingCard(
        files.endCard.logo,
        Math.round(END_CARD_SECONDS * 30),
        false,
        "vcard",
      );
    else {
      const colour = files.endCard.dark ? "0x101010" : "0xFFFFFF";
      const card = addInput(
        ...["-f", "lavfi", "-t", seconds],
        ...["-i", `color=c=${colour}:s=${frame.width}x${frame.height}:r=30`],
      );
      const logo = addInput(
        ...["-loop", "1", "-framerate", "30", "-t", seconds],
        ...["-i", files.endCard.logo],
      );
      graph.push(
        `[${card}:v][${logo}:v]overlay=${(layout.safe.left + layout.safe.right) / 2}-w/2:${layout.endCard.logoCentre}-h/2:shortest=1,setsar=1,fps=30[vcard]`,
      );
    }
    const silence = addInput(
      ...["-f", "lavfi", "-t", seconds],
      ...["-i", "anullsrc=r=44100:cl=stereo"],
    );
    graph.push(`[${silence}:a]${STEREO}[acard]`);
    parts.push("[vcard][acard]");
  }

  if (files.music) {
    const music = addInput("-i", files.music);
    graph.push(
      `${parts.join("")}concat=n=${parts.length}:v=1:a=1[cut][voice]`,
      ...videoMusicMix({
        voice: "voice",
        music: `${music}:a`,
        seconds: plan.durationSeconds,
        hasVoice: Boolean(files.clip || files.voice),
      }),
    );
  } else {
    graph.push(`${parts.join("")}concat=n=${parts.length}:v=1:a=1[cut][mix]`);
  }
  // As loud as the feeds play their own videos (about -14 LUFS).
  graph.push(
    `[mix]loudnorm=I=${LOUDNESS_LUFS}:TP=-1.5:LRA=11,${STEREO}[audio]`,
  );
  // Each card fades in and out over the cut, under the captions.
  let picture = "cut";
  (files.cards ?? []).forEach((card, index) => {
    // A card shows within the video: never before it starts or after it ends.
    const start = Math.max(0, card.start);
    const end = Math.min(card.end, plan.durationSeconds);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return;
    if (end - start < 2 * CARD_FADE_SECONDS) return;
    const still = addInput(
      ...["-loop", "1", "-framerate", "30", "-t", end.toFixed(3)],
      ...["-i", card.png],
    );
    const fade = Math.min(CARD_FADE_SECONDS, (end - start) / 2).toFixed(3);
    graph.push(
      `[${still}:v]format=rgba,fade=t=in:st=${start.toFixed(3)}:d=${fade}:alpha=1,fade=t=out:st=${(end - Number(fade)).toFixed(3)}:d=${fade}:alpha=1[k${index}]`,
      `[${picture}][k${index}]overlay=0:0:enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'[over${index}]`,
    );
    picture = `over${index}`;
  });
  graph.push(
    `[${picture}]fps=30,ass=${filterPath(files.subtitles)}:fontsdir=${filterPath(files.fontsDir)}[video]`,
  );
  // A retry must reproduce the reviewed MP4 hash regardless of worker CPU count.
  return [
    "-filter_complex_threads",
    "1",
    ...inputs,
    "-filter_complex",
    graph.join(";"),
    ...["-map", "[video]", "-map", "[audio]"],
    ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"],
    ...["-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"],
    ...["-threads", "2", "-fflags", "+bitexact"],
    ...["-flags:v", "+bitexact", "-flags:a", "+bitexact"],
    // Strip x264's build and encoder settings SEI from the new H.264 stream.
    ...["-bsf:v", "filter_units=remove_types=6", "-map_metadata", "-1"],
    ...["-movflags", "+faststart", "-t", plan.durationSeconds.toFixed(3)],
    files.output,
  ];
}

/** Under the settlement lease, with room for the download and the upload. */
const EDIT_TIMEOUT_MS = 110_000;

/** What both kinds of edit can lay over their shots. */
interface EditExtras {
  script?: string;
  withReview?: ReviewMaster;
  /** The shape the video is cut in; vertical when not given. */
  shape?: VideoShape;
  /** A PNG of the logo fitted to `END_CARD_LOGO_BOX`, and the line under it. */
  endCard?: { logo: Uint8Array; dark: boolean; text: string };
  /** A generated clip for the hook. */
  broll?: Uint8Array;
  /** A generated instrumental, laid under the voice. */
  music?: Uint8Array;
  /** Designed stills over the cut (`renderVideoCards`), in the shape's frame. */
  cards?: { png: Uint8Array; start: number; end: number; text?: string }[];
  /** Brand accent for spoken-word captions (`&H00BBGGRR`), else yellow. */
  accentColour?: string;
}

export interface TalkingVideoEditInput extends EditExtras {
  clip: Uint8Array;
  words: readonly SpokenWord[];
  clipSeconds: number;
  hookLine: string | null;
  /** The clip's matte and a screenshot of the brand's page, for site shots. */
  site?: { alpha: Uint8Array; page: Uint8Array };
}

export interface ShortVideoEditInput extends Omit<EditExtras, "broll"> {
  format: ShortVideoFormat;
  storyboard?: {
    story: VoiceoverStory;
    colors: readonly string[];
    brandName: string;
  };
  /** The voice, or none when the short's words are only on screen. */
  voice?: Uint8Array;
  /** When each word is spoken, or shown (`readingTimings`). */
  words: readonly SpokenWord[];
  /** The voice's length, or the words' reading time. */
  seconds: number;
  hookLine: string | null;
  /** The brand's pictures, each a JPEG the size of the shape's frame. */
  pictures: VideoPicture[];
  /** A screenshot of the brand's page, at least the frame's width and height. */
  page?: Uint8Array;
  /** A card with no picture behind it, as `0xRRGGBB`. */
  cardColour?: string;
  /** A launch's date and the brand its card is drawn in. */
  launch?: { date: string; brand: VideoCardBrand };
}

interface EditResult {
  usedBroll: boolean;
  bytes: Uint8Array;
  durationSeconds: number;
}

interface EditSources extends EditExtras {
  storyboard?: ShortVideoEditInput["storyboard"];
  words: readonly SpokenWord[];
  hookLine: string | null;
  clip?: Uint8Array;
  voice?: Uint8Array;
  alpha?: Uint8Array;
  page?: Uint8Array;
  pictures?: VideoPicture[];
  cardColour?: string;
  format?: ShortVideoFormat;
  launch?: ShortVideoEditInput["launch"];
}

function repairCut(
  cut: EditCut,
  cuts: EditCut[],
  failure: FrameFailure,
  sources: EditSources,
): EditCut {
  const { start, end } = cut;
  if (sources.clip && (cut.shot !== "camera" || cut.zoom > 1))
    return { start, end, shot: "camera", zoom: 1 };
  if (cut.shot === "picture" && failure.issue === "framing")
    return { ...cut, zoom: 0.9 };
  const better = cuts[failure.reuse - 1];
  if (
    better &&
    better !== cut &&
    (better.shot === "picture" || better.shot === "page")
  )
    return {
      ...better,
      start,
      end,
      motion: better.motion && {
        index: better.motion.index,
        offset: 0,
        duration: end - start,
      },
    };
  if (
    cut.shot === "picture" &&
    cut.motion &&
    (failure.issue === "continuity" || failure.issue === "defect")
  ) {
    if (cut.motion.duration > end - start + 0.001)
      return {
        ...cut,
        motion: { index: failure.beat - 1, offset: 0, duration: end - start },
      };
    if (
      failure.reuse === 0 &&
      sources.format === "voiceover" &&
      cut.picture !== undefined &&
      !sources.pictures?.[cut.picture]?.viewport
    )
      return {
        ...cut,
        motion: { ...cut.motion, index: cut.motion.index + 1 },
      };
  }
  if (
    cut.shot === "page" &&
    (failure.issue === "framing" ||
      !sources.pictures?.length ||
      sources.format === "site_tour")
  )
    return {
      ...cut,
      zoom: 0.7,
      pageFrom: failure.issue === "framing" ? cut.pageFrom : 0,
    };
  if (
    sources.page &&
    (cut.shot === "camera" ||
      (cut.shot === "picture" && sources.pictures?.length === 1))
  )
    return { start, end, shot: "page", zoom: SHORT_TOUR_INSET, pageFrom: 0 };
  if (sources.pictures?.length) {
    const other = ((cut.picture ?? -1) + 1) % sources.pictures.length;
    return {
      start,
      end,
      shot: "picture",
      picture: other,
      zoom: other === cut.picture ? 0.9 : 1,
    };
  }
  return { ...cut, zoom: 1.1 };
}

/** Writes the edit's files to a scratch folder, runs ffmpeg and reads the video. */
async function renderEdit(
  original: TalkingVideoEditPlan,
  sources: EditSources,
): Promise<EditResult> {
  const layout = VIDEO_LAYOUTS[sources.shape ?? "9:16"];
  const pages = original.cuts.filter((cut) => cut.shot === "page");
  if (sources.page && pages.length) {
    const { default: sharp } = await import("sharp");
    const { height } = await sharp(sources.page).metadata();
    const travel = Math.max(0, height - layout.frame.height);
    let lastStart = 0;
    pages.forEach((cut, i) => {
      const limit = Math.max(
        0,
        travel -
          Math.ceil(
            (PAGE_PAN * (cut.motion?.duration ?? cut.end - cut.start)) /
              Math.min(1, cut.zoom),
          ),
      );
      if (!cut.motion?.offset)
        lastStart = Math.min(
          cut.pageFrom ?? 0,
          Math.round((limit * (i + 1)) / pages.length),
        );
      cut.pageFrom = lastStart;
    });
  }
  const { reviewEdit } = await import("./talking-video-review");
  const frames = original.kinetic ? await import("./voiceover-frames") : null;
  const dir = await takeJobTempDir("talking-video");
  let failures: FrameFailure[] = [];
  try {
    const pictures = original.kinetic
      ? original.cuts.map((_, index) => `beat-${index}.png`)
      : (sources.pictures ?? []).map((_, index) => `picture-${index}.jpg`);
    const named: [string | undefined, Uint8Array | undefined][] = [
      [sources.clip && "clip.mp4", sources.clip],
      [sources.voice && "voice.mp3", sources.voice],
      [sources.alpha && "alpha.mp4", sources.alpha],
      [sources.page && "page.jpg", sources.page],
      [
        !original.kinetic && sources.endCard ? "logo.png" : undefined,
        sources.endCard?.logo,
      ],
      [sources.broll && "broll.mp4", sources.broll],
      [sources.music && "music.wav", sources.music],
      ...(original.kinetic ? [] : pictures).map(
        (name, index) =>
          [name, sources.pictures![index]!.bytes] as [string, Uint8Array],
      ),
      ...(sources.cards ?? []).map(
        (card, index) =>
          [`card-${index}.png`, card.png] as [string, Uint8Array],
      ),
    ];
    await Promise.all(
      named.flatMap(([name, bytes]) =>
        name && bytes ? [writeFile(path.join(dir, name), bytes)] : [],
      ),
    );
    const master = path.join(dir, "edited.mp4");
    for (let attempt = 0; attempt < 2; attempt++) {
      const overlays = failures.filter(
        (f) =>
          f.issue === "overlay" ||
          f.issue === "both" ||
          f.beat > original.cuts.length,
      );
      const overlaps = (
        a: { start: number; end: number },
        b: { start: number; end: number },
      ) => a.start < b.end && b.start < a.end;
      const cards = (sources.cards ?? []).flatMap((card, index) =>
        overlays.some((f) => overlaps(card, f))
          ? []
          : [{ ...card, png: `card-${index}.png` }],
      );
      const span = original.cardSpan;
      const date = sources.launch?.date;
      const lines: ScreenLine[] = [...original.lines];
      if (
        !cards.length &&
        span &&
        date &&
        !span.text.toLowerCase().includes(date.toLowerCase())
      )
        lines.push({ ...span, text: date, style: "Label" });
      // The card says it, so the captions under it and the hook line make way.
      const plan = {
        ...original,
        lines,
        cuts: original.cuts.map((cut, index) => {
          const failure =
            failures.find(
              (f) =>
                f.beat === index + 1 && f.issue !== "overlay" && f.reuse > 0,
            ) ??
            failures.find((f) => f.beat === index + 1 && f.issue !== "overlay");
          return failure && !original.kinetic
            ? repairCut(cut, original.cuts, failure, sources)
            : cut;
        }),
        captions: original.captions.filter(
          (cue) => !cards.some((card) => overlaps(cue, card)),
        ),
        hookSeconds: Math.min(
          original.hookSeconds,
          ...cards.map((card) => card.start),
        ),
      };
      if (frames && sources.storyboard) {
        await frames.writeVoiceoverFrames({
          dir,
          plan,
          words: sources.words,
          pictures: sources.pictures ?? [],
          files: pictures,
          storyboard: sources.storyboard,
          endCard: sources.endCard,
          failures,
        });
      }
      await writeFile(
        path.join(dir, "captions.ass"),
        talkingVideoSubtitles(
          plan,
          sources.hookLine,
          sources.endCard ?? null,
          layout,
          sources.accentColour ?? null,
          overlays,
        ),
      );
      await runFfmpeg(
        talkingVideoEditArgs(
          plan,
          {
            subtitles: "captions.ass",
            fontsDir: await captionFontsDir(),
            output: "edited.mp4",
            ...(sources.clip ? { clip: "clip.mp4" } : {}),
            ...(sources.voice ? { voice: "voice.mp3" } : {}),
            ...(sources.alpha ? { alpha: "alpha.mp4" } : {}),
            ...(sources.page ? { page: "page.jpg" } : {}),
            ...(pictures.length
              ? {
                  pictures,
                  viewports: sources.pictures?.map((p) => p.viewport),
                }
              : {}),
            ...(sources.cardColour ? { cardColour: sources.cardColour } : {}),
            ...(sources.endCard || plan.kinetic
              ? {
                  endCard: {
                    logo: "logo.png",
                    dark: sources.endCard?.dark ?? true,
                  },
                }
              : {}),
            ...(sources.broll ? { broll: "broll.mp4" } : {}),
            ...(sources.music ? { music: "music.wav" } : {}),
            cards,
          },
          layout,
        ),
        { cwd: dir, timeoutMs: EDIT_TIMEOUT_MS },
      );
      try {
        failures = await reviewEdit(master, plan, {
          ...sources,
          cards,
          ...(plan.kinetic ? { endCard: { text: plan.kinetic.closing } } : {}),
        });
      } catch (cause) {
        throw new VideoReviewError("Could not verify the rendered video", {
          cause,
        });
      }
      if (!failures.length)
        return {
          bytes: await readFile(master),
          durationSeconds: plan.durationSeconds,
          usedBroll: plan.cuts.some((cut) => cut.shot === "broll"),
        };
    }
    throw new VideoReviewError(
      "The video still failed visual review after repair",
    );
  } catch (cause) {
    // A browser that never came free is capacity: settlement retries it.
    if (
      failures.length &&
      !(cause instanceof VideoReviewError) &&
      !(cause instanceof BrowserBusy)
    )
      throw new VideoReviewError("Video repair failed", { cause });
    throw cause;
  } finally {
    await dropJobTempDir(dir);
  }
}

/** The edited video, or null when the clip has no word timings to plan from. */
export async function editTalkingVideo(
  input: TalkingVideoEditInput,
): Promise<EditResult | null> {
  const plan = planTalkingVideoEdit(input.words, input.clipSeconds, {
    siteShots: Boolean(input.site),
    endCard: Boolean(input.endCard),
    broll: Boolean(input.broll),
  });
  if (!plan) return null;
  const { site, ...rest } = input;
  return await renderEdit(plan, {
    ...rest,
    ...(site ? { alpha: site.alpha, page: site.page } : {}),
  });
}

/** The short, or null when it has no words to time its shots by. */
export async function editShortVideo(
  input: ShortVideoEditInput,
): Promise<EditResult | null> {
  if (!SHORT_VIDEO_TEXT_FORMATS.includes(input.format) && !input.voice)
    throw new Error("The short is missing its narration.");
  if (
    input.format === "voiceover" &&
    input.storyboard &&
    (input.shape ?? "9:16") === "9:16"
  ) {
    const plan = planVoiceover(input.words, input.seconds);
    if (!plan) return null;
    const { voiceoverAccent } = await import("./voiceover-cards");
    return renderEdit(plan, {
      ...input,
      page: undefined,
      hookLine: null,
      accentColour:
        talkingVideoCaptionAccent([voiceoverAccent(input.storyboard.colors)]) ??
        undefined,
    });
  }
  if (!input.page && !input.pictures.length)
    throw new Error("The short has no real pictures or site to show.");
  const plan = planShortVideo(input.words, input.seconds, {
    format: input.format,
    pictures: input.pictures.length,
    page: Boolean(input.page),
    endCard: Boolean(input.endCard),
  });
  if (!plan) return null;
  const card =
    plan.cardSpan && input.launch
      ? await launchCard(plan.cardSpan, input)
      : null;
  return await renderEdit(plan, card ? { ...input, cards: [card] } : input);
}

/** A launch's date card over the sentence that says when, or null when it could not be drawn. */
async function launchCard(
  span: NonNullable<TalkingVideoEditPlan["cardSpan"]>,
  input: ShortVideoEditInput,
): Promise<{
  png: Uint8Array;
  start: number;
  end: number;
  text: string;
} | null> {
  if (span.end - span.start < 2 * CARD_FADE_SECONDS + 0.5) return null;
  const { date, brand } = input.launch!;
  const saysDate = span.text.toLowerCase().includes(date.toLowerCase());
  const pngs = await renderVideoCards(
    [
      saysDate
        ? { kind: "title", text: span.text }
        : { kind: "date", date, text: span.text },
    ],
    brand,
    input.shape ?? "9:16",
  );
  return pngs?.[0]
    ? {
        png: pngs[0],
        start: span.start,
        end: span.end,
        text: saysDate ? span.text : [date, span.text].join(" "),
      }
    : null;
}
/** A provider fallback has its own frame rate and no cuts. Review it on the original, untrimmed voice clock. */
export async function reviewPresenterFallback(
  clip: Uint8Array,
  {
    words,
    durationSeconds,
  }: { words: readonly SpokenWord[]; durationSeconds: number },
  script: string,
  withReview: ReviewMaster,
  providerCaptions = false,
): Promise<void> {
  const cwd = await takeJobTempDir("presenter-review");
  try {
    await writeFile(path.join(cwd, "provider.mp4"), clip);
    await runFfmpeg(
      [
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-i",
        "provider.mp4",
        "-filter_complex",
        "[0:v]fps=30,scale=270:480:force_original_aspect_ratio=decrease,pad=270:480:(ow-iw)/2:(oh-ih)/2,setsar=1,split[picture][clock];[clock]scale=2:2,format=gray[count]",
        ...["-map", "0:v:0", "-frames:v", "1", "source.png"],
        "-map",
        "[picture]",
        "-map",
        "0:a:0",
        "-c:v",
        "ffv1",
        "-c:a",
        "pcm_s16le",
        "-ac",
        "1",
        "-ar",
        "8000",
        "review.mkv",
        "-map",
        "[count]",
        "-f",
        "rawvideo",
        "count.gray",
      ],
      { cwd, timeoutMs: 40000 },
    );
    const source = await readFile(path.join(cwd, "source.png"));
    if (!(await matchesProviderAspect(source, "9:16")))
      throw new VideoReviewError("Provider video has the wrong aspect ratio");
    const seconds =
      (await readFile(path.join(cwd, "count.gray"))).length / (4 * 30);
    if (!seconds || Math.abs(seconds - durationSeconds) > 1.1)
      throw new VideoReviewError("Incomplete provider video");
    const spoken = words.length ? words : readingTimings(script, seconds);
    const plan = planTalkingVideoEdit(spoken, seconds);
    if (!plan) throw new VideoReviewError("Missing provider review timeline");
    plan.cuts.forEach((cut, i) => {
      if (!i) cut.start = 0;
      cut.end = plan.cuts[i + 1]?.start ?? seconds;
    });
    const { reviewEdit } = await import("./talking-video-review");
    const failures = await reviewEdit(
      path.join(cwd, "review.mkv"),
      {
        ...plan,
        speechSeconds: seconds,
        durationSeconds: seconds,
        captions: [],
      },
      {
        words: spoken,
        script,
        hookLine: null,
        withReview: (_, judge) => withReview(clip, judge),
        providerCaptions,
      },
    );
    if (failures.length)
      throw new VideoReviewError("Provider video failed visual review");
  } finally {
    await dropJobTempDir(cwd);
  }
}
