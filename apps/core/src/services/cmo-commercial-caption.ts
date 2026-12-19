import {
  clipSocialPostText,
  SOCIAL_POST_TEXT_LIMITS,
  type SocialPostProvider,
  socialPostSupportsFirstComment,
  socialPostTextLength,
  socialPostTextLimit,
} from "@sokosumi/utils";
import { filmSchema } from "@/lib/image-studio/commercial-board";
import { launchOutcomeSchema } from "@/lib/image-studio/launch-film";
import { socialPostLinkPlace } from "@/lib/social-post-writing";

/** One caption serves every network, so it fits the shortest limit. */
const CAPTION_MAX = SOCIAL_POST_TEXT_LIMITS.x;
const ENDS_SENTENCE = /[.!?…。！？]["'”’»)\]]*$/u;
/** Languages written without a space between sentences. */
const UNSPACED = new Set(["ja", "zh"]);

function clean(value: string): string {
  return value
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstSentence(text: string, language: string): string {
  const [first] = new Intl.Segmenter(language, {
    granularity: "sentence",
  }).segment(clean(text));
  return first?.segment.trim() ?? "";
}

/** A script line as a sentence: capital first letter, closing mark. */
function sentence(line: string, language: string): string {
  const text = clean(line);
  if (!text) return "";
  const [head = ""] = text;
  const capitalized =
    head.toLocaleUpperCase(language) + text.slice(head.length);
  if (ENDS_SENTENCE.test(capitalized)) return capitalized;
  return capitalized + (UNSPACED.has(language) ? "。" : ".");
}

/**
 * The caption of a weekly commercial, from its own checked script and in the
 * script's language: the sentence that names the problem, then the call to
 * action as a sentence. A launch film gives its problem line (its reveal when
 * that is missing), the ordinary edit the opening of its voiceover. Nothing
 * here is written anew, so the caption claims only what the film says. A pair
 * too long for every network falls back to the hook, then the call to action
 * alone. Null for a job without a stored film.
 */
export function commercialCaption(settings: unknown): string | null {
  const record =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : null;
  const film = filmSchema.safeParse(record?.film).data;
  if (!film) return null;
  const language = film.story.languageCode;
  const launch =
    launchOutcomeSchema.safeParse(record?.launchFilm).data?.delivered === true
      ? film.launch?.script
      : undefined;
  const lead = launch
    ? firstSentence(launch.problem, language) ||
      firstSentence(launch.reveal, language)
    : firstSentence(film.story.narration, language);
  const cta = sentence(film.story.cta, language);
  const gap = UNSPACED.has(language) ? "" : " ";
  for (const opening of [lead, film.story.hook, ""]) {
    const caption = [sentence(opening, language), cta]
      .filter(Boolean)
      .join(gap);
    if (caption && socialPostTextLength("x", caption) <= CAPTION_MAX)
      return caption;
  }
  return null;
}

/**
 * One network's post for the commercial: the caption, and the offer link
 * where that network takes links. X, LinkedIn and Facebook carry it in the
 * first comment, YouTube under the caption, Instagram and TikTok not at all.
 */
export function commercialPostCopy(input: {
  caption: string;
  link: string | null;
  provider: SocialPostProvider;
}): { text: string; firstComment?: string } {
  const text = clipSocialPostText(input.caption, input.provider);
  const link = httpLink(input.link);
  const place = socialPostLinkPlace(input.provider);
  if (!link || place === "none") return { text };
  if (place === "comment") {
    return socialPostSupportsFirstComment(input.provider)
      ? { text, firstComment: link }
      : { text };
  }
  const linked = `${text}\n\n${link}`;
  return {
    text:
      socialPostTextLength(input.provider, linked) <=
      socialPostTextLimit(input.provider)
        ? linked
        : text,
  };
}

function httpLink(value: string | null | undefined): string | null {
  const url = value ? URL.parse(value.trim()) : null;
  return url && (url.protocol === "https:" || url.protocol === "http:")
    ? url.href
    : null;
}
