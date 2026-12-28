import { createHash } from "node:crypto";
import { generateText } from "ai";
import { z } from "zod";
import { readStudioBlobToken, studioPut } from "@/lib/image-studio/blob-store";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { reasoningOptions } from "@/lib/soko-bot/reasoning-effort";
import { CREATIVE_HARNESS_MODEL_ID } from "@/services/cmo-creative-harness.service";
import { readStoredAssetBytes } from "@/services/image-studio-assets.service";

/**
 * The public ugcformats.com JSON API: real TikTok and Instagram brand posts
 * with views, save rates, hook types, styles and timed transcripts. It needs
 * no key. Signed out, a query returns its first 24 results, at 60 requests a
 * minute per address (https://www.ugcformats.com/llms.txt).
 */
export const UGC_FORMATS_API_URL = "https://www.ugcformats.com/api/formats";
export const UGC_FORMATS_CACHE_BLOB_PREFIX = "system/ugc-formats-cache-v2/";
const API_TIMEOUT_MS = 12_000;
const API_PAGE_SIZE = 24;
const CACHE_BLOB_READ_TIMEOUT_MS = 4_000;
const CACHE_BLOB_WRITE_TIMEOUT_MS = 6_000;
const SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SEARCH_NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000;
const SEARCH_MEMORY_CACHE_MAX_ENTRIES = 64;
/** References handed to the script writer for one Reel. */
const MAX_LIVE_EXAMPLES = 3;
/** Distinct words an opening line needs to be worth modelling. */
const MIN_OPENING_WORDS = 4;
/** References opened for their timed transcript. */
const MAX_OPENED_EXAMPLES = 2;
/** Posts gathered and offered to the model that picks the fitting ones. */
const MAX_FIT_CANDIDATES = 18;
const FIT_TIMEOUT_MS = 20_000;
/** Share of viewers who saved a post, in percent, that marks it worth modelling. */
const STRONG_SAVE_RATE_PCT = 2;

interface CachedSearchEntry {
  expiresAtMs: number;
  examples: UgcLiveExample[];
}
const searchMemoryCache = new Map<string, CachedSearchEntry>();
const transcriptMemoryCache = new Map<string, string | null>();

export function resetUgcFormatsCacheForTests(): void {
  searchMemoryCache.clear();
  transcriptMemoryCache.clear();
}

export interface UgcFormatBeatBlueprint {
  windowSec: string;
  role: string;
  visualKind:
    | "talking_character_clip"
    | "ai_video_clip"
    | "website_video_clip"
    | "site_capture"
    | "studio_scene"
    | "html_card";
  direction: string;
}

export interface UgcFormatTemplate {
  id: string;
  name: string;
  /** Exact hook type label from ugcformats.com/hooks. */
  hookType: string;
  /** Exact style label from ugcformats.com/styles. */
  style: string;
  /** Observed catalog scale/performance note from ugcformats.com public index. */
  benchmark: string;
  /** Whether this format works best with a persistent Brand Cast character. */
  usesCharacter: boolean;
  /** Hook phrasing formula (brand-agnostic). */
  hookFormula: string;
  /** Snappy 2.0-3.5s beat blueprint matching real Reels/TikTok retention pacing. */
  beats: readonly UgcFormatBeatBlueprint[];
  /** Real posts from the ugcformats.com API to model this Reel on. */
  liveExamples?: readonly UgcLiveExample[];
}

export interface UgcLiveExample {
  slug: string;
  brand: string;
  hook: string;
  hookType?: string;
  style: string;
  title?: string;
  durationSec?: number;
  views?: number;
  viewsPerFollower?: number;
  saveRatePct?: number;
  url: string;
  transcriptExcerpt?: string;
}

/**
 * Baseline catalog modeled directly on ugcformats.com's public taxonomy
 * (hooks: Showcase, Tutorial, Relatable meme, Review, Listicle, Skit,
 * Problem/Solution, Comparison; styles: Talking head, Hook + demo,
 * Voiceover + B-roll, Screen recording, Split screen, Text overlay).
 */
export const UGC_FORMAT_CATALOG: readonly UgcFormatTemplate[] = [
  {
    id: "talking_head_problem_solution",
    name: "Talking Head Problem/Solution",
    hookType: "Problem/Solution",
    style: "Talking head",
    benchmark:
      "Talking head: 4,847 posts, 497.3K median views on ugcformats.com",
    usesCharacter: true,
    hookFormula:
      "Call out one painful daily bottleneck straight to camera in under 3 seconds, then cut straight to the real product proving the fix.",
    beats: [
      {
        windowSec: "0.0-3.5s",
        role: "Hook (character to camera)",
        visualKind: "talking_character_clip",
        direction:
          "Brand Cast creator talks straight to camera in natural daylight with a punchy 4-word safe-zone caption naming the frustration.",
      },
      {
        windowSec: "3.5-7.0s",
        role: "Product proof cutaway",
        visualKind: "site_capture",
        direction:
          "Cut to real product capture or website video while the same creator voice keeps explaining what changes.",
      },
      {
        windowSec: "7.0-10.5s",
        role: "Moving B-roll payoff",
        visualKind: "ai_video_clip",
        direction:
          "Dynamic live-action B-roll showing the calmer workflow or tangible outcome in real motion.",
      },
      {
        windowSec: "10.5-14.0s",
        role: "Verdict (back to character)",
        visualKind: "talking_character_clip",
        direction:
          "Cut back to the same creator delivering the grounded takeaway straight to camera.",
      },
      {
        windowSec: "14.0-16.5s",
        role: "CTA close",
        visualKind: "html_card",
        direction:
          "One crisp 2.5s branded end-card with real brand logo and exact URL.",
      },
    ],
  },
  {
    id: "hook_demo_showcase",
    name: "Hook + Demo Showcase",
    hookType: "Showcase",
    style: "Hook + demo",
    benchmark:
      "Showcase: 4,802 posts (1.1x typical views) + Hook + demo (569 posts) on ugcformats.com",
    usesCharacter: true,
    hookFormula:
      "Open on the end result or concrete curiosity hook in camera, then immediately show the real site or workflow doing one job.",
    beats: [
      {
        windowSec: "0.0-3.5s",
        role: "Curiosity hook (character)",
        visualKind: "talking_character_clip",
        direction:
          "Creator leans in on handheld phone camera with a sharp 3-5 word hook.",
      },
      {
        windowSec: "3.5-7.5s",
        role: "Real motion demo",
        visualKind: "website_video_clip",
        direction:
          "Use real website video clip when available (else ai_video_clip) to show active product motion.",
      },
      {
        windowSec: "7.5-11.0s",
        role: "Live screen proof",
        visualKind: "site_capture",
        direction:
          "Show the real product screen with a crisp callout while voiceover continues.",
      },
      {
        windowSec: "11.0-13.5s",
        role: "CTA close",
        visualKind: "html_card",
        direction: "Crisp 2.5s closing card with official logo and exact URL.",
      },
    ],
  },
  {
    id: "relatable_meme_pov",
    name: "Relatable POV / Skit",
    hookType: "Relatable meme",
    style: "Talking head",
    benchmark:
      "Relatable meme: 2,465 posts, 1.8x typical views (highest lift on ugcformats.com)",
    usesCharacter: true,
    hookFormula:
      "POV framing of an absurd universal industry moment the buyer lived this week, followed by the plain-spoken shift.",
    beats: [
      {
        windowSec: "0.0-4.0s",
        role: "POV setup (character)",
        visualKind: "talking_character_clip",
        direction:
          "Creator delivers a deadpan relatable POV line straight to camera with clean top-center POV text.",
      },
      {
        windowSec: "4.0-8.0s",
        role: "Visual contrast B-roll",
        visualKind: "ai_video_clip",
        direction:
          "Real moving cinematic B-roll illustrating the calmer alternative in motion.",
      },
      {
        windowSec: "8.0-12.0s",
        role: "Punchline takeaway (character)",
        visualKind: "talking_character_clip",
        direction:
          "Same creator closes the loop on camera with the crisp practical fix.",
      },
      {
        windowSec: "12.0-14.5s",
        role: "CTA close",
        visualKind: "html_card",
        direction: "Short 2.5s branded CTA card.",
      },
    ],
  },
  {
    id: "voiceover_broll_listicle",
    name: "Voiceover + Moving B-Roll Breakdown",
    hookType: "Listicle",
    style: "Voiceover + B-roll",
    benchmark:
      "Listicle (1,803 posts) + Voiceover + B-roll (1,082 posts) on ugcformats.com",
    usesCharacter: false,
    hookFormula:
      "Open on kinetic real-world motion with a sharp 3-5 word counter-intuitive headline, then cut briskly every 2.5-3.5s across motion, real site proof and CTA.",
    beats: [
      {
        windowSec: "0.0-3.5s",
        role: "Kinetic motion hook",
        visualKind: "ai_video_clip",
        direction:
          "Real moving 9:16 video clip (bfl/flux-3.1-video) with bold 3-5 word safe-zone headline.",
      },
      {
        windowSec: "3.5-7.0s",
        role: "Product proof",
        visualKind: "site_capture",
        direction:
          "Real live site screenshot framed cleanly with a 1-line insight.",
      },
      {
        windowSec: "7.0-10.5s",
        role: "Second motion cutaway",
        visualKind: "ai_video_clip",
        direction:
          "Second distinct moving video clip (or website_video_clip) keeping visual momentum high.",
      },
      {
        windowSec: "10.5-13.0s",
        role: "CTA close",
        visualKind: "html_card",
        direction: "Single crisp 2.5s branded CTA card with real logo and URL.",
      },
    ],
  },
];

const cachedSearchBlobSchema = z.object({
  expiresAtMs: z.number().finite(),
  examples: z.array(
    z.object({
      slug: z.string(),
      brand: z.string(),
      hook: z.string(),
      hookType: z.string().optional(),
      style: z.string(),
      title: z.string().optional(),
      durationSec: z.number().optional(),
      views: z.number().optional(),
      viewsPerFollower: z.number().optional(),
      saveRatePct: z.number().optional(),
      url: z.string(),
      transcriptExcerpt: z.string().optional(),
    }),
  ),
});

const OFF_TOPIC_OR_UNSAFE_UGC_RE =
  /\b(wet wipes|yellow teeth|bum\b|ass\b|shit|fuck|bitch|dick|pussy|horny|drunk|hangover|boyfriend|girlfriend|cheat on you|cheated on|tinder)\b/i;

/** Filters out NSFW profanity and off-topic relationship drama riding SaaS brand tags. */
export function isCleanRelevantUgcExample(example: {
  hook?: string | null;
  title?: string | null;
  caption?: string | null;
  transcriptExcerpt?: string | null;
}): boolean {
  const combined = [
    example.hook ?? "",
    example.title ?? "",
    example.caption ?? "",
    example.transcriptExcerpt ?? "",
  ].join(" ");
  return !OFF_TOPIC_OR_UNSAFE_UGC_RE.test(combined);
}

export interface UgcAnalogProfile {
  brands: string[];
  industries: string[];
}

/**
 * Analog-brand + industry mapping straight from ugcformats.com's indexed brands
 * and industries (`list_filters`), prioritizing brand description over post brief
 * so consumer/beauty/fitness/ecommerce/SaaS brands don't all collapse into ChatGPT.
 */
export function inferUgcAnalogProfile(brandOrBrief: string): UgcAnalogProfile {
  const lower = brandOrBrief.toLowerCase();
  if (
    /\b(skincare|serum|cleanser|moisturizer|makeup|cosmetic|beauty|haircare|shampoo|fragrance|perfume|nails)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["The Ordinary", "CeraVe", "e.l.f. Cosmetics", "Laneige"],
      industries: ["Beauty"],
    };
  }
  if (
    /\b(fitness|workout|gym|running|marathon|nutrition|calorie|supplement|protein|wellness|sleep|wearable)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Strava", "Oura", "MyFitnessPal", "Cal AI"],
      industries: ["Health & fitness"],
    };
  }
  if (
    /\b(coffee|matcha|beverage|drink|snack|restaurant|recipe|kitchen|food|bakery|meal)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Stanley", "Owala", "Too Good To Go", "Ninja"],
      industries: ["Food & drink"],
    };
  }
  if (
    /\b(nft|nfts|collectible|collectibles|mint|minting|token|tokenized|cardano|blockchain|web3)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Whatnot", "Letterboxd", "Canva", "Vinted"],
      industries: ["Creative tools", "Money & shopping"],
    };
  }
  if (
    /\b(finance|fintech|budget|bank|banking|credit|invest|cashback|shopping|ecommerce|storefront|checkout|payment)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Rocket Money", "Cleo", "Fetch Rewards", "Vinted"],
      industries: ["Money & shopping"],
    };
  }
  if (
    /\b(learn|course|tutor|study|language|school|university|exam|book|reading|flashcard)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Duolingo", "Quizlet", "Kindle", "Headway"],
      industries: ["Education"],
    };
  }
  if (
    /\b(travel|hotel|flight|trip|outdoors|hiking|music|podcast|cinema|movie|game|gaming)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Skyscanner", "AllTrails", "Letterboxd", "Spotify"],
      industries: ["Travel & entertainment"],
    };
  }
  if (
    /\b(ai|marketing|cmo|social|content|calendar|copywriting|agent|automation)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Claude", "ChatGPT", "Canva", "Notion", "CapCut"],
      industries: ["AI & productivity", "Creative tools"],
    };
  }
  if (
    /\b(design|figma|video editing|photo|graphic|creative|studio|illustration)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Figma", "Canva", "CapCut", "DaVinci Resolve"],
      industries: ["Creative tools"],
    };
  }
  if (
    /\b(plan|organize|workflow|productivity|saas|founder|team)\b/i.test(lower)
  ) {
    return {
      brands: ["Notion", "Claude", "Structured", "Tiimo"],
      industries: ["AI & productivity"],
    };
  }
  return {
    brands: ["Claude", "ChatGPT", "Canva", "Notion"],
    industries: ["AI & productivity", "Creative tools"],
  };
}

function normalizeUgcLanguage(language?: string | null): string {
  const raw = (language ?? "").trim().toLowerCase();
  if (!raw) return "en";
  if (raw.startsWith("zh")) return "zh-hans";
  const short = raw.split(/[-_]/)[0] ?? "en";
  return short.length === 2 ? short : "en";
}

function formatTimedTranscript(rawTranscript: unknown): string | undefined {
  if (typeof rawTranscript === "string" && rawTranscript.trim()) {
    return rawTranscript.trim().slice(0, 650);
  }
  if (!Array.isArray(rawTranscript)) return undefined;
  const parts: string[] = [];
  for (const seg of rawTranscript) {
    if (typeof seg === "string" && seg.trim()) {
      parts.push(seg.trim());
      continue;
    }
    if (!seg || typeof seg !== "object") continue;
    const rec = seg as { t?: unknown; text?: unknown };
    const text = typeof rec.text === "string" ? rec.text.trim() : "";
    if (!text) continue;
    const sec = typeof rec.t === "number" ? rec.t : null;
    parts.push(sec !== null ? `[${sec.toFixed(1)}s] ${text}` : text);
  }
  const joined = parts.join(" ").trim();
  return joined ? joined.slice(0, 650) : undefined;
}

function buildSearchCacheKey(input: {
  brands?: readonly string[];
  industries?: readonly string[];
  styles?: readonly string[];
  language?: string;
  speech?: "spoken" | "silent";
  maxDurationSec?: number;
  minSaveRatePct?: number;
}): string {
  const normalized = JSON.stringify({
    b: [...(input.brands ?? [])].sort(),
    i: [...(input.industries ?? [])].sort(),
    s: [...(input.styles ?? [])].sort(),
    l: input.language ?? "en",
    sp: input.speech ?? "",
    d: input.maxDurationSec ?? null,
    sr: input.minSaveRatePct ?? null,
  });
  return createHash("sha256").update(normalized).digest("hex").slice(0, 24);
}

function setSearchMemoryCache(key: string, entry: CachedSearchEntry): void {
  if (searchMemoryCache.has(key)) {
    searchMemoryCache.delete(key);
  }
  while (searchMemoryCache.size >= SEARCH_MEMORY_CACHE_MAX_ENTRIES) {
    const oldestKey = searchMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    searchMemoryCache.delete(oldestKey);
  }
  searchMemoryCache.set(key, entry);
}

function searchCacheBlobPath(cacheKey: string): string {
  const utcDay = new Date().toISOString().slice(0, 10);
  return `${UGC_FORMATS_CACHE_BLOB_PREFIX}${utcDay}/${cacheKey}.json`;
}

async function readCachedUgcSearch(
  cacheKey: string,
  allowBlobCache: boolean,
): Promise<UgcLiveExample[] | null> {
  const now = Date.now();
  const mem = searchMemoryCache.get(cacheKey);
  if (mem) {
    if (mem.expiresAtMs > now) return mem.examples;
    searchMemoryCache.delete(cacheKey);
  }
  if (!allowBlobCache || !readStudioBlobToken()) return null;
  try {
    const raw = await readStoredAssetBytes(
      searchCacheBlobPath(cacheKey),
      65_536,
      { abortSignal: AbortSignal.timeout(CACHE_BLOB_READ_TIMEOUT_MS) },
    );
    if (!raw || raw.byteLength === 0) return null;
    const parsed = cachedSearchBlobSchema.safeParse(
      JSON.parse(Buffer.from(raw).toString("utf8")),
    );
    if (!parsed.success || parsed.data.expiresAtMs <= now) return null;
    setSearchMemoryCache(cacheKey, parsed.data);
    return parsed.data.examples;
  } catch {
    return null;
  }
}

async function writeCachedUgcSearch(
  cacheKey: string,
  examples: UgcLiveExample[],
  allowBlobCache: boolean,
): Promise<void> {
  if (examples.length === 0) {
    // Short in-memory negative cache prevents sparse filters from burning quota repeatedly.
    setSearchMemoryCache(cacheKey, {
      expiresAtMs: Date.now() + SEARCH_NEGATIVE_CACHE_TTL_MS,
      examples: [],
    });
    return;
  }
  const entry: CachedSearchEntry = {
    expiresAtMs: Date.now() + SEARCH_CACHE_TTL_MS,
    examples,
  };
  setSearchMemoryCache(cacheKey, entry);
  if (!allowBlobCache) return;
  const token = readStudioBlobToken();
  if (!token) return;
  try {
    await studioPut(
      searchCacheBlobPath(cacheKey),
      Buffer.from(JSON.stringify(entry), "utf8"),
      {
        access: "private",
        token,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        abortSignal: AbortSignal.timeout(CACHE_BLOB_WRITE_TIMEOUT_MS),
      },
    );
  } catch {
    // Non-fatal: in-memory cache still saves quota on this instance.
  }
}

const apiPostSchema = z.object({
  slug: z.string(),
  title: z.string().nullish(),
  category: z.string().nullish(),
  hookType: z.string().nullish(),
  style: z.string().nullish(),
  durationSec: z.number().nullish(),
  views: z.number().nullish(),
  openingLine: z.string().nullish(),
  source: z
    .object({
      caption: z.string().nullish(),
      transcript: z.array(z.unknown()).nullish(),
      rates: z
        .object({
          save: z.number().nullish(),
          views_per_follower: z.number().nullish(),
        })
        .nullish(),
    })
    .nullish(),
});

async function fetchUgcFormatsJson(
  url: URL,
  signal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(API_TIMEOUT_MS);
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok)
    throw new Error(`ugcformats.com answered ${response.status}`);
  return response.json();
}

/** One page of posts, already checked for profanity and off-topic drama. */
async function listUgcPosts(
  params: Record<string, string>,
  signal?: AbortSignal,
): Promise<UgcLiveExample[]> {
  const url = new URL(UGC_FORMATS_API_URL);
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  const page = (await fetchUgcFormatsJson(url, signal)) as {
    formats?: unknown;
  };
  const rows = Array.isArray(page?.formats) ? page.formats : [];
  return rows.flatMap((row): UgcLiveExample[] => {
    const post = apiPostSchema.safeParse(row);
    if (!post.success) return [];
    const { data } = post;
    // A chant or a one-word opener gives the writer nothing to model.
    const openingWords = new Set(
      (data.openingLine ?? "").toLowerCase().match(/\p{L}{2,}/gu) ?? [],
    );
    if (openingWords.size < MIN_OPENING_WORDS) return [];
    if (
      !isCleanRelevantUgcExample({
        hook: data.openingLine,
        title: data.title,
        caption: data.source?.caption,
      })
    )
      return [];
    const rates = data.source?.rates;
    return [
      {
        slug: data.slug,
        brand: data.category ?? "Unknown",
        hook: data.openingLine!.trim(),
        ...(data.hookType ? { hookType: data.hookType } : {}),
        style: data.style ?? "Talking head",
        ...(data.title ? { title: data.title.trim() } : {}),
        ...(data.durationSec ? { durationSec: data.durationSec } : {}),
        ...(data.views != null ? { views: data.views } : {}),
        ...(rates?.views_per_follower != null
          ? { viewsPerFollower: rates.views_per_follower }
          : {}),
        // The API gives the save rate as a fraction of viewers.
        ...(rates?.save != null ? { saveRatePct: rates.save * 100 } : {}),
        url: `https://www.ugcformats.com/formats/${data.slug}`,
      },
    ];
  });
}

async function ugcPostTranscript(
  slug: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (transcriptMemoryCache.has(slug))
    return transcriptMemoryCache.get(slug) ?? null;
  const detail = apiPostSchema.safeParse(
    await fetchUgcFormatsJson(
      new URL(`${UGC_FORMATS_API_URL}/${encodeURIComponent(slug)}`),
      signal,
    ),
  );
  const transcript = detail.success
    ? (formatTimedTranscript(detail.data.source?.transcript) ?? null)
    : null;
  transcriptMemoryCache.set(slug, transcript);
  return transcript;
}

const fitSchema = z.object({ slugs: z.array(z.string()).max(6) });

/**
 * The posts whose opening idea this brief's video can borrow, best first. A
 * brand's nearest known brand often sells something else (a marketplace app
 * for a developer tool), so its most saved post can be a routine or a haul
 * that says nothing to this brief's viewer.
 */
async function chooseFittingUgcPosts(
  brief: string,
  posts: readonly UgcLiveExample[],
  signal?: AbortSignal,
): Promise<UgcLiveExample[]> {
  const request = sokoBotModelRequest({
    role: "agent",
    model: CREATIVE_HARNESS_MODEL_ID,
    purpose: "cmo",
  });
  const { text } = await generateText({
    ...request,
    telemetry: { functionId: "cmo-ugc-reference-fit" },
    providerOptions: reasoningOptions(
      CREATIVE_HARNESS_MODEL_ID,
      "low",
      request.providerOptions,
    ),
    system: [
      "You pick reference posts for a short social video. Each candidate is a real post that performed well.",
      "Choose up to three whose opening move would work for THIS brief's product and viewer once the words are swapped: a named problem, a surprising claim, a clear before and after, a direct demonstration.",
      "Leave out a post whose opening only works for its own kind of product (a haul, an unboxing, a routine, a taste test) or depends on the creator's own story.",
      "Prefer three different hook types. Return none when nothing fits.",
      'Return strict JSON: {"slugs": ["..."]}, best first, and nothing else.',
    ].join("\n"),
    prompt: [
      `Brief: ${brief.slice(0, 1_200)}`,
      "Candidates:",
      ...posts.map(
        (post) =>
          `- ${post.slug} | ${post.brand} | ${post.hookType ?? "?"} | ${post.style} | ${post.saveRatePct?.toFixed(1) ?? "?"}% saves | "${post.hook.slice(0, 160)}"`,
      ),
    ].join("\n"),
    maxRetries: 0,
    maxOutputTokens: 400,
    abortSignal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(FIT_TIMEOUT_MS)])
      : AbortSignal.timeout(FIT_TIMEOUT_MS),
  });
  const { slugs } = fitSchema.parse(
    JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, ""),
    ),
  );
  return slugs.flatMap(
    (slug) => posts.find((post) => post.slug === slug) ?? [],
  );
}

/**
 * Real posts to model one Reel on, from the public ugcformats.com API. Looks
 * among the closest brands first, then the industry. Posts this Project already
 * borrowed from are left out, and hook types it used lately go to the back, so
 * the next Reel starts from a different idea. Returns none when the API is
 * down or `signal` ends the lookup.
 */
export async function searchLiveUgcFormats(input: {
  /** What the video is for: the references are chosen to fit it. */
  brief?: string;
  brands?: readonly string[];
  industries?: readonly string[];
  styles?: readonly string[];
  language?: string | null;
  speech?: "spoken" | "silent";
  maxDurationSec?: number;
  minSaveRatePct?: number;
  excludeSlugs?: readonly string[];
  avoidHookTypes?: readonly string[];
  /** Ends the whole lookup: every request and the fit pick stop with it. */
  signal?: AbortSignal;
}): Promise<UgcLiveExample[]> {
  const { signal } = input;
  const language = normalizeUgcLanguage(input.language);
  const maxDurationSec = input.maxDurationSec ?? 35;
  const cacheKey = buildSearchCacheKey({
    brands: input.brands,
    industries: input.industries,
    styles: input.styles,
    language,
    speech: input.speech,
    maxDurationSec,
    minSaveRatePct: input.minSaveRatePct,
  });
  try {
    let candidates = await readCachedUgcSearch(cacheKey, true);
    if (!candidates) {
      const base: Record<string, string> = {
        type: "video",
        sort: "reach",
        limit: String(API_PAGE_SIZE),
        maxDuration: String(maxDurationSec),
        language,
        ...(input.speech ? { speech: input.speech } : {}),
        ...(input.styles?.length ? { style: input.styles.join(",") } : {}),
      };
      const saves: Record<string, string> =
        input.minSaveRatePct !== undefined
          ? { saves: String(input.minSaveRatePct) }
          : {};
      // Narrowest first; each wider search only runs while the pool is thin.
      const searches: Record<string, string>[] = [
        ...(input.brands?.length
          ? [
              { ...base, ...saves, category: input.brands.join(",") },
              { ...base, category: input.brands.join(",") },
            ]
          : []),
        ...(input.industries?.length
          ? [{ ...base, ...saves, industry: input.industries.join(",") }]
          : []),
        ...(!input.brands?.length && !input.industries?.length
          ? [{ ...base, ...saves }]
          : []),
      ];
      const seen = new Set<string>();
      candidates = [];
      for (const params of searches) {
        if (candidates.length >= MAX_FIT_CANDIDATES) break;
        for (const post of await listUgcPosts(params, signal)) {
          if (seen.has(post.slug)) continue;
          seen.add(post.slug);
          candidates.push(post);
        }
      }
      // Saved posts taught the viewer something: they model a script better
      // than posts that only travelled far.
      candidates.sort((a, b) => (b.saveRatePct ?? 0) - (a.saveRatePct ?? 0));
      await writeCachedUgcSearch(cacheKey, candidates, true);
    }

    const excluded = new Set(input.excludeSlugs ?? []);
    const stale = new Set(input.avoidHookTypes ?? []);
    const unused = candidates.filter((post) => !excluded.has(post.slug));
    // Weakly saved posts only fill in while the well saved ones are too few.
    const strong = unused.filter(
      (post) => (post.saveRatePct ?? 0) >= STRONG_SAVE_RATE_PCT,
    );
    const fresh = strong.length >= MAX_LIVE_EXAMPLES ? strong : unused;
    const ranked = [
      ...fresh.filter((post) => !stale.has(post.hookType ?? "")),
      ...fresh.filter((post) => stale.has(post.hookType ?? "")),
    ];
    // The posts whose idea carries over to this brief lead; then one reference
    // per hook type, so the three differ in idea.
    const fitting =
      input.brief && ranked.length > MAX_LIVE_EXAMPLES
        ? await chooseFittingUgcPosts(
            input.brief,
            ranked.slice(0, MAX_FIT_CANDIDATES),
            signal,
          ).catch(() => [])
        : [];
    const picked: UgcLiveExample[] = fitting.slice(0, MAX_LIVE_EXAMPLES);
    for (const distinct of [true, false]) {
      for (const post of ranked) {
        if (picked.length >= MAX_LIVE_EXAMPLES) break;
        if (picked.includes(post)) continue;
        if (distinct && picked.some((p) => p.hookType === post.hookType))
          continue;
        picked.push(post);
      }
    }

    const examples: UgcLiveExample[] = [];
    for (const [index, post] of picked.entries()) {
      const transcript =
        index < MAX_OPENED_EXAMPLES && !signal?.aborted
          ? await ugcPostTranscript(post.slug, signal).catch(() => null)
          : null;
      if (
        transcript &&
        !isCleanRelevantUgcExample({ transcriptExcerpt: transcript })
      )
        continue;
      examples.push(
        transcript ? { ...post, transcriptExcerpt: transcript } : post,
      );
    }
    return examples;
  } catch {
    return [];
  }
}

/**
 * Picks the blueprint for a short-video brief, away from the formats this
 * Project used last, and adds real posts from ugcformats.com to model it on.
 */
export async function resolveUgcFormatForPiece(input: {
  brief: string;
  brandContext?: string | null;
  language?: string | null;
  hasCharacter: boolean;
  hasWebsiteVideo: boolean;
  recentFormatIds?: readonly string[];
  /** Hook types of the references this Project's last Reels were modelled on. */
  recentHookTypes?: readonly string[];
  /** Posts this Project's last Reels already borrowed from. */
  recentExampleSlugs?: readonly string[];
  /** Ends the search for real posts; the blueprint is still returned. */
  signal?: AbortSignal;
}): Promise<UgcFormatTemplate> {
  const lower = input.brief.toLowerCase();
  const candidates = UGC_FORMAT_CATALOG.filter((fmt) =>
    input.hasCharacter ? true : !fmt.usesCharacter,
  );
  const pool = candidates.length > 0 ? candidates : UGC_FORMAT_CATALOG;
  const recent = new Set(input.recentFormatIds ?? []);
  const fresh = pool.filter((fmt) => !recent.has(fmt.id));
  const eligible = fresh.length > 0 ? fresh : pool;

  let picked: UgcFormatTemplate;
  if (
    input.hasCharacter &&
    /(meme|pov|joke|absurd|everyone approved|nobody|offline|final)/i.test(lower)
  ) {
    picked =
      eligible.find((f) => f.id === "relatable_meme_pov") ?? eligible[0]!;
  } else if (
    input.hasCharacter &&
    (input.hasWebsiteVideo ||
      /(walkthrough|demo|scroll|upload|preview|studio|show)/i.test(lower))
  ) {
    picked =
      eligible.find((f) => f.id === "hook_demo_showcase") ?? eligible[0]!;
  } else if (input.hasCharacter) {
    picked =
      eligible.find((f) => f.id === "talking_head_problem_solution") ??
      eligible[0]!;
  } else {
    picked =
      eligible.find((f) => f.id === "voiceover_broll_listicle") ?? eligible[0]!;
  }

  // Match analog brands/industries against the brand's actual product context
  // first so a beauty/fitness/food brand isn't misrouted by post-brief words like "video".
  const analogSource = input.brandContext?.trim() || input.brief;
  const analog = inferUgcAnalogProfile(analogSource);
  const liveExamples = await searchLiveUgcFormats({
    brief: [input.brief, input.brandContext].filter(Boolean).join("\n"),
    brands: analog.brands,
    industries: analog.industries,
    styles: [picked.style],
    language: input.language,
    ...(picked.usesCharacter ? { speech: "spoken" as const } : {}),
    maxDurationSec: 35,
    minSaveRatePct: 0.5,
    excludeSlugs: input.recentExampleSlugs,
    avoidHookTypes: input.recentHookTypes,
    signal: input.signal,
  });

  return liveExamples.length > 0 ? { ...picked, liveExamples } : picked;
}

/** Compact prompt guidance block describing the chosen ugcformats.com structure. */
export function formatUgcGuidance(format: UgcFormatTemplate): string {
  const beatLines = format.beats.map(
    (b, i) =>
      `  ${i + 1}. ${b.windowSec} [${b.visualKind}] ${b.role}: ${b.direction}`,
  );
  const liveLines =
    format.liveExamples && format.liveExamples.length > 0
      ? [
          `Real posts to model this Reel on. Open the way the first one does${format.liveExamples[0]?.hookType ? ` (a ${format.liveExamples[0].hookType} hook)` : ""}, with this brand's own facts and product. Mirror hook pacing and beat rhythm only; never copy a brand, a claim or a sentence:`,
          ...format.liveExamples.map((ex) => {
            const stats = [
              ex.durationSec ? `${Math.round(ex.durationSec)}s` : null,
              ex.views ? `${ex.views.toLocaleString()} views` : null,
              ex.viewsPerFollower
                ? `${Math.round(ex.viewsPerFollower)}x followers`
                : null,
              ex.saveRatePct ? `${ex.saveRatePct.toFixed(1)}% saves` : null,
            ]
              .filter(Boolean)
              .join(", ");
            return `  - ${ex.brand} (${ex.style}${ex.hookType ? ` / ${ex.hookType}` : ""}${stats ? `, ${stats}` : ""}) | hook: "${ex.hook}" | ${ex.url}${ex.transcriptExcerpt ? ` | timed transcript: "${ex.transcriptExcerpt}"` : ""}`;
          }),
        ]
      : [];
  const frameLines =
    liveLines.length > 0
      ? [
          "FRAME: the first real post is the frame for this Reel, not only its opening. Before writing, name what that post GIVES its viewer in one line (for example: a walkthrough of one real workflow, three things most people miss, one result with its number, a mistake and its fix). Give this brand's viewer the same kind of thing, built only from the brief and the verified facts: the same promise in the hook, the same number of steps, the payoff in the same place. A Reel that only says what the product is and where to find it does not fit any frame. When the facts cannot fill the first post's frame honestly, use the next post's. The beat arc above then yields to the frame: keep its kinds of beats, order and count them as the frame needs.",
        ]
      : [];
  return [
    `UGC FORMAT BLUEPRINT (from ugcformats.com): ${format.name}`,
    `Hook type: ${format.hookType} | Style: ${format.style} | Benchmark: ${format.benchmark}`,
    `Hook formula: ${format.hookFormula}`,
    "Recommended snappy beat arc:",
    ...beatLines,
    ...liveLines,
    ...frameLines,
  ].join("\n");
}
