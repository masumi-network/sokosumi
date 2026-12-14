import { SOKO_BOT_VOICEOVER_VOICES } from "@sokosumi/soko-bot";
import {
  creditsPerShortVideoCents,
  creditsPerTalkingVideoCents,
  SHORT_VIDEO_FORMATS,
  type ShortVideoFormat,
  TALKING_VIDEO_PRICE,
  TALKING_VIDEO_PRICE_VERIFIED_AT,
  TALKING_VIDEO_SCRIPT_MAX_LENGTH,
  TALKING_VIDEO_SCRIPT_MIN_LENGTH,
  type TalkingVideoExtras,
  type TalkingVideoPriceFigures,
  VIDEO_SHAPES,
  type VideoShape,
} from "@sokosumi/utils";

import {
  type SpokenWord,
  TALKING_VIDEO_HOOK_MAX_LENGTH,
} from "./talking-video-edit";
import {
  pictureTopBelowHook,
  VIDEO_LAYOUTS,
  type VideoPicture,
} from "./video-layout";
import type { VideoSettings } from "./video-model";
import { readVoiceoverStory, type VoiceoverStory } from "./voiceover-story";

/**
 * A talking video: a presenter photo speaking a script, edited and captioned.
 *
 * Three provider steps make one. The voice is spoken first, because its length
 * is the video's length, and transcribed for when each word is spoken. The
 * presenter model lip-syncs the photo to the voice. Core then edits the clip
 * itself (`talking-video-edit`): pauses cut, a punch-in per sentence, a hook
 * line and captions, from those word timings.
 *
 * The models are listed by hand, like the video catalog's verified layer:
 * fal's catalog fetch keeps prompt-driven video models only, and these take a
 * photo and a voice instead.
 */

export const VIDEO_REVIEW_FAILED =
  "This video did not pass the final visual review.";

/**
 * Times each spoken word of the voice. The voice model's own timings smear a
 * pause over the words around it, which is too coarse to cut or caption by.
 */
export const TALKING_VIDEO_WORDS_ENDPOINT =
  "fal-ai/elevenlabs/speech-to-text/scribe-v2";

/**
 * Cuts the presenter out of the clip, for standing them over the brand's
 * site. Asked for h264, it returns the clip and its matte as two files.
 */
export const TALKING_VIDEO_CUTOUT_ENDPOINT =
  "veed/video-background-removal/fast";

/** Makes the optional B-roll clip for the hook from a written prompt. */
export const TALKING_VIDEO_BROLL_ENDPOINT =
  "fal-ai/wan-25-preview/text-to-video";
/** Makes the optional instrumental bed. */
export const TALKING_VIDEO_MUSIC_ENDPOINT = "fal-ai/lyria2";

/**
 * Transcribes a video and burns the words in. Used only when the voice's
 * words could not be timed, so Core's own edit has nothing to plan from.
 */
export const TALKING_VIDEO_CAPTION_ENDPOINT =
  "fal-ai/workflow-utilities/auto-subtitle";

/** The only resolution sent. */
export const TALKING_VIDEO_RESOLUTION = "1080p";
export const TALKING_VIDEO_ASPECT_RATIO = "9:16";
const FRAME = { width: 1080, height: 1920 } as const;

export interface TalkingVideoModel {
  id: string;
  label: string;
  description: string;
  endpoint: string;
  price: TalkingVideoPriceFigures & {
    basis: string;
    sourceUrl: string;
    verifiedAt: string;
  };
}

const MODELS: TalkingVideoModel[] = [
  {
    id: "avatar-6-turbo",
    label: "HeyGen Avatar 6 Turbo",
    description: "A presenter speaking your script.",
    endpoint: "heygen/avatar-6/turbo/image-to-video",
    price: {
      ...TALKING_VIDEO_PRICE,
      basis:
        "$0.05 per started second of video at 1080p, as fal's billing events show, plus the voice ($0.08 per 1,000 characters) and timing its words for the captions ($0.008 per minute). Showing the brand's site behind the presenter adds the cut-out (about $0.01 per second, as fal billed a measured clip). Optional: a B-roll clip in the hook ($0.50) and a music bed ($0.10), as fal billed them. The edit itself is made by Core and costs nothing, and so does each other shape (4:5, 1:1, 16:9): Core cuts it from the same voice, presenter, B-roll and music.",
      sourceUrl: "https://fal.ai/models/heygen/avatar-6/turbo/image-to-video",
      verifiedAt: TALKING_VIDEO_PRICE_VERIFIED_AT,
    },
  },
];

export const DEFAULT_TALKING_VIDEO_MODEL_ID = "avatar-6-turbo";

export type TalkingVideoGender = "female" | "male";

export interface TalkingVideoPresenter {
  id: string;
  name: string;
  /** Who this presenter reads as, for choosing one that fits an audience. */
  description: string;
  /** A public 9:16 portrait. Generated: no presenter is a real person. */
  imageUrl: string;
  /** The stock voice that sounds like this presenter, picked with them. */
  voice: TalkingVideoVoice;
  /** Voice gender paired with this presenter so voices never mismatch them. */
  gender: TalkingVideoGender;
}

type TalkingVideoVoice = (typeof SOKO_BOT_VOICEOVER_VOICES)[number];

/** Voice gender for each stock voice, so a stock presenter gets a matching voice. */
export const TALKING_VIDEO_VOICE_GENDERS: Record<
  TalkingVideoVoice,
  TalkingVideoGender | "neutral"
> = {
  Aria: "female",
  Roger: "male",
  Sarah: "female",
  Laura: "female",
  Charlie: "male",
  George: "male",
  Callum: "male",
  River: "neutral",
  Liam: "male",
  Charlotte: "female",
  Alice: "female",
  Matilda: "female",
  Will: "male",
  Jessica: "female",
  Eric: "male",
  Chris: "male",
  Brian: "male",
  Daniel: "male",
  Lily: "female",
  Bill: "male",
};

const PRESENTER_BASE_URL =
  "https://igcd4cnfvuav1zto.public.blob.vercel-storage.com/vendor/talking-video/presenters";

function presenter(
  id: string,
  name: string,
  description: string,
  voice: TalkingVideoVoice,
  gender: TalkingVideoGender,
): TalkingVideoPresenter {
  return {
    id,
    name,
    description,
    imageUrl: `${PRESENTER_BASE_URL}/${id}.jpg`,
    voice,
    gender,
  };
}

export const TALKING_VIDEO_PRESENTERS: TalkingVideoPresenter[] = [
  presenter(
    "maya",
    "Maya",
    "Woman in her late twenties, casual, at home.",
    "Sarah",
    "female",
  ),
  presenter(
    "jonas",
    "Jonas",
    "Man in his thirties, casual, in a home office.",
    "Chris",
    "male",
  ),
  presenter(
    "aisha",
    "Aisha",
    "Woman in her thirties, smart, in an office.",
    "Alice",
    "female",
  ),
  presenter(
    "leo",
    "Leo",
    "Man in his early twenties, relaxed, in a studio.",
    "Liam",
    "male",
  ),
  presenter(
    "elena",
    "Elena",
    "Woman in her forties, warm, in a kitchen.",
    "Matilda",
    "female",
  ),
  presenter(
    "david",
    "David",
    "Man in his fifties, calm, in a workshop.",
    "Brian",
    "male",
  ),
  presenter(
    "mei",
    "Mei",
    "Woman in her twenties, bright, in a café.",
    "Jessica",
    "female",
  ),
  presenter(
    "omar",
    "Omar",
    "Man in his forties, friendly, in a shop.",
    "Eric",
    "male",
  ),
];

export const DEFAULT_TALKING_VIDEO_VOICE =
  "Sarah" satisfies (typeof SOKO_BOT_VOICEOVER_VOICES)[number];

/**
 * Resolves a stock voice for a presenter: stock presenters default to their own
 * paired voice and replace an opposite-gender voice with their paired voice so a
 * male presenter never speaks with a female voice (or vice versa). Neutral
 * voices and owner-photo presenters keep any valid requested voice.
 */
export function resolveTalkingVideoVoice(
  chosen: { kind: "stock"; id: string } | { kind: "file" },
  requestedVoice?: string | null,
): TalkingVideoVoice {
  const validVoice = (SOKO_BOT_VOICEOVER_VOICES as readonly string[]).includes(
    requestedVoice ?? "",
  )
    ? (requestedVoice as TalkingVideoVoice)
    : null;
  if (chosen.kind === "stock") {
    const stock = findTalkingVideoPresenter(chosen.id);
    if (!stock) return validVoice ?? DEFAULT_TALKING_VIDEO_VOICE;
    if (!validVoice) return stock.voice;
    const voiceGender = TALKING_VIDEO_VOICE_GENDERS[validVoice];
    return voiceGender === "neutral" || voiceGender === stock.gender
      ? validVoice
      : stock.voice;
  }
  return validVoice ?? DEFAULT_TALKING_VIDEO_VOICE;
}

export interface TalkingVideoCatalog {
  defaultModelId: string;
  models: TalkingVideoModel[];
  presenters: TalkingVideoPresenter[];
  defaultVoice: string;
  voices: readonly string[];
  scriptMinLength: number;
  scriptMaxLength: number;
}

export function getTalkingVideoCatalog(): TalkingVideoCatalog {
  return {
    defaultModelId: DEFAULT_TALKING_VIDEO_MODEL_ID,
    models: MODELS,
    presenters: TALKING_VIDEO_PRESENTERS,
    defaultVoice: DEFAULT_TALKING_VIDEO_VOICE,
    voices: SOKO_BOT_VOICEOVER_VOICES,
    scriptMinLength: TALKING_VIDEO_SCRIPT_MIN_LENGTH,
    scriptMaxLength: TALKING_VIDEO_SCRIPT_MAX_LENGTH,
  };
}

/** The model for an id, or the default when no id is given. */
export function talkingVideoModel(id?: string): TalkingVideoModel {
  const wanted = id ?? DEFAULT_TALKING_VIDEO_MODEL_ID;
  const model = MODELS.find((candidate) => candidate.id === wanted);
  if (!model) throw new Error("Unknown talking video model.");
  return model;
}

/** The model a stored job names, for pricing it again. */
export function talkingVideoModelForEndpoint(
  endpoint: string,
): TalkingVideoModel {
  const model = MODELS.find((candidate) => candidate.endpoint === endpoint);
  if (!model) throw new Error("Unknown talking video model.");
  return model;
}

export function findTalkingVideoPresenter(
  id: string,
): TalkingVideoPresenter | null {
  return (
    TALKING_VIDEO_PRESENTERS.find((candidate) => candidate.id === id) ?? null
  );
}

/** Credits (= cents) for one talking video of this script on this model. */
export function creditsPerTalkingVideo(
  model: TalkingVideoModel,
  script: string,
  extras: TalkingVideoExtras = {},
): number {
  return creditsPerTalkingVideoCents(model.price, script, extras);
}

/**
 * Phrases a customer says about a product they bought or used. A generated
 * presenter saying them is an invented testimonial.
 */
const CUSTOMER_TESTIMONIAL_PATTERNS = [
  /\bas an? (happy |loyal |long[- ]time |real )?(customer|client|user|patient|buyer)\b/i,
  /\bi(['’]ve| have) been (using|a customer|buying|taking)\b/i,
  /\bi (bought|ordered|purchased|tried|switched to|started using|signed up for)\b/i,
  /\b(since|after|before) i (started|began|tried|bought|switched)\b/i,
  /\b(changed|saved|transformed) my (life|business|skin|sleep|health)\b/i,
  /\bals (kundin|kunde|nutzerin|nutzer)\b/i,
  /\bich (habe|hab) .{0,40}(gekauft|bestellt|ausprobiert|getestet)\b/i,
  /\bseit ich .{0,40}(nutze|benutze|verwende|nehme)\b/i,
  /\bcomo (cliente|usuaria|usuario)\b/i,
  /\b(compré|probé|llevo .{0,20}(usando|tomando))\b/i,
];

/**
 * True when a script speaks as a customer of the product. A talking video
 * shows a generated person, so it may speak for the brand but never give a
 * customer's account of it.
 */
export function posesAsCustomerTestimonial(script: string): boolean {
  return CUSTOMER_TESTIMONIAL_PATTERNS.some((pattern) => pattern.test(script));
}

export const TALKING_VIDEO_TESTIMONIAL_MESSAGE =
  "A talking video shows a generated presenter, so it cannot speak as a customer. Write it in the brand's own voice.";

const sentences = new Intl.Segmenter("und", { granularity: "sentence" });

export function videoOpening(script: string): string {
  return sentences.segment(script.trim()).containing(0)?.segment.trim() ?? "";
}

/** Credits (= cents) for one short of this script in this format. */
export function creditsPerShortVideo(
  script: string,
  format: ShortVideoFormat,
): number {
  return creditsPerShortVideoCents(TALKING_VIDEO_PRICE, script, format);
}

/**
 * A talking video's stored settings: a video's, plus who speaks and how. A
 * short is stored the same way, without a presenter: its `format` is set, its
 * one paid request is its music, and its pictures are copied in.
 */
export interface TalkingVideoSettings extends VideoSettings {
  voice: string;
  /** A stock presenter, or null when the photo is the job's reference File. */
  presenterId: string | null;
  /** ISO 639-1 language of the script. */
  languageCode: string;
  /** When each word of the voice is spoken. Empty when they were not timed. */
  words: SpokenWord[];
  /** A few words shown over the first seconds, or null for none. */
  hookLine: string | null;
  /** The middle sentences show the brand's site. */
  siteShots: boolean;
  /** The site's screenshot in the studio's store, once it is taken. */
  sitePagePathname: string | null;
  /** A generated clip plays in the hook; its provider request, once sent. */
  broll: boolean;
  brollRequestId: string | null;
  /** Generated music plays under the voice; its provider request, once sent. */
  music: boolean;
  musicRequestId: string | null;
  /** A short's format, or null for a video with a presenter. */
  format: ShortVideoFormat | null;
  /** Only new reservations ask for a storyboard, before the music is ordered. */
  storyboardPending?: true;
  storyboard?: VoiceoverStory;
  direction?: string;
  /** A launch's real date, shown on its card. */
  launchDate?: string;
  /** A short's pictures in the studio's store, once copied in. */
  picturePathnames: string[];
  /** The shape this job's video is cut in. */
  shape: VideoShape;
  /**
   * The other shapes wanted. Each is its own job, started once this one is
   * delivered, cut from the same voice, presenter, B-roll and music.
   */
  shapes: VideoShape[];
  /** The job whose paid parts this shape is cut from, or null for the first. */
  sourceJobId: string | null;
  /** The site as a desktop shows it, for a widescreen shape. */
  siteDesktopPagePathname: string | null;
  /** Consecutive failed site captures while preparing an extra video shape. */
  siteCaptureAttempts?: number;
  /** When Core's edit first threw: the clip ships without it once this is old. */
  editFailedAt?: string;
  /**
   * When Core's edit first started. An edit that runs the instance out of
   * memory never throws, so this, not `editFailedAt`, starts its clock then.
   */
  editStartedAt?: string;
  /** The cut-out or caption request was attempted, so it is never sent again. */
  secondStepAttempted?: true;
  /** When the optional second step (cut-out or captions) was submitted, to bound stalls. */
  secondStepStartedAt?: string;
}

function readShape(value: unknown): VideoShape | null {
  return (VIDEO_SHAPES as readonly unknown[]).includes(value)
    ? (value as VideoShape)
    : null;
}

function readSpokenWords(value: unknown): SpokenWord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((word: unknown) => {
    if (typeof word !== "object" || word === null) return [];
    const { text, start, end } = word as Record<string, unknown>;
    return typeof text === "string" &&
      typeof start === "number" &&
      typeof end === "number"
      ? [{ text, start, end }]
      : [];
  });
}

export function readTalkingVideoSettings(value: unknown): TalkingVideoSettings {
  const raw =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const shape = readShape(raw.shape) ?? "9:16";
  const verticalVoiceover = raw.format === "voiceover" && shape === "9:16";
  const storyboard =
    verticalVoiceover && raw.storyboard
      ? readVoiceoverStory(raw.storyboard)
      : undefined;
  return {
    aspectRatio: shape,
    durationSeconds:
      typeof raw.durationSeconds === "number" ? raw.durationSeconds : 0,
    resolution: TALKING_VIDEO_RESOLUTION,
    voice: typeof raw.voice === "string" ? raw.voice : "",
    presenterId: typeof raw.presenterId === "string" ? raw.presenterId : null,
    languageCode:
      typeof raw.languageCode === "string" ? raw.languageCode : "en",
    words: readSpokenWords(raw.words),
    hookLine:
      typeof raw.hookLine === "string" && raw.hookLine.trim()
        ? raw.hookLine.trim().slice(0, TALKING_VIDEO_HOOK_MAX_LENGTH)
        : null,
    siteShots: raw.siteShots === true,
    sitePagePathname:
      typeof raw.sitePagePathname === "string" ? raw.sitePagePathname : null,
    broll: raw.broll === true,
    brollRequestId:
      typeof raw.brollRequestId === "string" ? raw.brollRequestId : null,
    music: raw.music === true,
    musicRequestId:
      typeof raw.musicRequestId === "string" ? raw.musicRequestId : null,
    format: (SHORT_VIDEO_FORMATS as readonly unknown[]).includes(raw.format)
      ? (raw.format as ShortVideoFormat)
      : null,
    ...(verticalVoiceover && raw.storyboardPending === true && !storyboard
      ? { storyboardPending: true }
      : {}),
    ...(storyboard ? { storyboard } : {}),
    ...(verticalVoiceover &&
    typeof raw.direction === "string" &&
    raw.direction.trim()
      ? { direction: raw.direction.trim() }
      : {}),
    ...(typeof raw.launchDate === "string" && raw.launchDate.trim()
      ? { launchDate: raw.launchDate.trim() }
      : {}),
    picturePathnames: Array.isArray(raw.picturePathnames)
      ? raw.picturePathnames.filter(
          (pathname): pathname is string => typeof pathname === "string",
        )
      : [],
    shape,
    shapes: Array.isArray(raw.shapes)
      ? raw.shapes.flatMap((value) => {
          const each = readShape(value);
          return each && each !== shape ? [each] : [];
        })
      : [],
    sourceJobId: typeof raw.sourceJobId === "string" ? raw.sourceJobId : null,
    siteDesktopPagePathname:
      typeof raw.siteDesktopPagePathname === "string"
        ? raw.siteDesktopPagePathname
        : null,
    ...(typeof raw.siteCaptureAttempts === "number" &&
    Number.isFinite(raw.siteCaptureAttempts) &&
    raw.siteCaptureAttempts > 0
      ? { siteCaptureAttempts: Math.floor(raw.siteCaptureAttempts) }
      : {}),
    ...(typeof raw.editFailedAt === "string"
      ? { editFailedAt: raw.editFailedAt }
      : {}),
    ...(typeof raw.editStartedAt === "string"
      ? { editStartedAt: raw.editStartedAt }
      : {}),
    ...(raw.secondStepAttempted === true || raw.secondStepRefused === true
      ? { secondStepAttempted: true }
      : {}),
    ...(typeof raw.secondStepStartedAt === "string"
      ? { secondStepStartedAt: raw.secondStepStartedAt }
      : {}),
  };
}

/**
 * One of a short's pictures fitted to a shape's frame. A picture of about the
 * frame's shape, or any picture in a vertical frame, is cropped around what
 * draws the eye, except when that would remove the sides of a wide photo
 * in a vertical feed. One far off it (a portrait in a widescreen frame) is shown
 * whole over a blurred copy, so no head or product is cut away.
 */
export async function fitVideoPicture(
  bytes: Uint8Array,
  shape: VideoShape,
  voiceover?: { opening: boolean },
): Promise<VideoPicture> {
  const { frame, safe, text, picturePan } = VIDEO_LAYOUTS[shape];
  const { width, height } = frame;
  const { default: sharp } = await import("sharp");
  const source = sharp(bytes).autoOrient();
  const { autoOrient } = await source.metadata();
  const pictureAspect = autoOrient.width / autoOrient.height;
  const ratio = pictureAspect / (width / height);
  // Vertical keeps the crop shorts have always had for pictures near the frame's shape.
  const inset = shape === "9:16";
  const retained = Math.min(ratio, 1 / ratio);
  if (inset ? retained >= 0.94 : ratio > 0.65 && ratio < 1.55) {
    return {
      bytes: await source
        .resize(width, height, { fit: "cover", position: "attention" })
        .jpeg({ quality: 92 })
        .toBuffer(),
    };
  }
  // Invert the editor's centre crop and both limits of the moving vertical crop.
  // Leave room for two lines plus the subtitle box and its vertical margin.
  const top =
    voiceover?.opening === false
      ? safe.top
      : pictureTopBelowHook(VIDEO_LAYOUTS[shape]);
  const bottom = safe.bottom - 2 * text.caption - 48;
  const panX = (picturePan.width - width) / 2;
  const panY = picturePan.height - height;
  const fit = inset
    ? {
        width: Math.floor(
          ((safe.right - safe.left) * width) / picturePan.width,
        ),
        height: Math.floor(
          ((bottom - top - panY) * height) / picturePan.height,
        ),
      }
    : frame;
  const viewport = { top, height: bottom - top };
  // Read a tall screenshot from top to bottom instead of shrinking the type to fit.
  if (inset && voiceover && fit.width / pictureAspect > viewport.height) {
    const bytes = await source
      .resize({
        width: safe.right - safe.left,
        height: Math.floor(viewport.height * 1.5),
        fit: "inside",
      })
      .jpeg({ quality: 92 })
      .toBuffer();
    return { bytes, viewport };
  }
  const [backdrop, whole] = await Promise.all([
    source
      .clone()
      .resize(width, height, { fit: "cover" })
      .blur(40)
      .modulate({ brightness: inset ? 0.24 : 0.8 })
      .toBuffer(),
    source
      .clone()
      .resize({ ...fit, fit: "inside" })
      .toBuffer({ resolveWithObject: true }),
  ]);
  const centreX = inset
    ? (((safe.left + safe.right) / 2 + panX) * width) / picturePan.width
    : width / 2;
  const centreY = inset
    ? (((top + bottom + panY) / 2) * height) / picturePan.height
    : height / 2;
  return {
    bytes: await sharp(backdrop)
      .composite([
        {
          input: whole.data,
          left: Math.round(centreX - whole.info.width / 2),
          top: Math.round(centreY - whole.info.height / 2),
        },
      ])
      .jpeg({ quality: 92 })
      .toBuffer(),
  };
}

/** A picture kept as it was taken, only made small enough for any frame. */
export async function keepVideoPicture(bytes: Uint8Array): Promise<Uint8Array> {
  const { default: sharp } = await import("sharp");
  return await sharp(bytes)
    .rotate()
    .resize(2160, 2160, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * A person's own photo, cut to the 9:16 frame the video is made in. The
 * presenter model follows its photo's shape, and a landscape selfie would
 * otherwise come back as a landscape video.
 */
export async function frameTalkingVideoPresenter(
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const { default: sharp } = await import("sharp");
  return await sharp(bytes)
    .rotate()
    .resize(FRAME.width, FRAME.height, { fit: "cover", position: "attention" })
    .jpeg({ quality: 92 })
    .toBuffer();
}

export function buildTalkingVideoInput(input: {
  imageUrl: string;
  audioUrl: string;
}): Record<string, unknown> {
  return {
    image_url: input.imageUrl,
    audio_url: input.audioUrl,
    resolution: TALKING_VIDEO_RESOLUTION,
  };
}

/**
 * Bold white words, two at a time, the spoken one in yellow. On this endpoint a
 * positive `y_offset` lifts bottom captions and 200 is its most: about three
 * quarters of the frame's height, which is still below TikTok's safe area.
 * Core's own edit places them inside it; this is the fallback's best.
 */
/** A five-second vertical clip with nothing written in it. */
export function buildTalkingVideoBrollInput(input: {
  prompt: string;
}): Record<string, unknown> {
  return {
    prompt: input.prompt,
    aspect_ratio: TALKING_VIDEO_ASPECT_RATIO,
    resolution: "720p",
    duration: "5",
    enable_prompt_expansion: false,
    negative_prompt:
      "captions, subtitles, text, logos, watermark, cartoon, low quality",
  };
}

/** One bed for every video: light, instrumental, out of the voice's way. */
export function buildTalkingVideoMusicInput(): Record<string, unknown> {
  return {
    prompt:
      "Light, upbeat lo-fi pop instrumental for a short social video, 110 bpm, plucky synth, soft claps, warm bass, friendly and modern, no vocals",
    negative_prompt: "vocals, singing, speech, low quality",
  };
}

export function buildTalkingVideoCutoutInput(input: {
  videoUrl: string;
}): Record<string, unknown> {
  return { video_url: input.videoUrl, output_codec: "h264" };
}

export function buildTalkingVideoCaptionInput(input: {
  videoUrl: string;
  languageCode: string;
}): Record<string, unknown> {
  return {
    video_url: input.videoUrl,
    language: input.languageCode,
    font_name: "Montserrat",
    font_weight: "black",
    font_size: 64,
    font_color: "white",
    highlight_color: "yellow",
    stroke_color: "black",
    stroke_width: 4,
    position: "bottom",
    y_offset: 200,
    words_per_subtitle: 2,
  };
}
