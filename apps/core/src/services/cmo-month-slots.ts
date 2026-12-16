import type {
  CmoCalendarEntry,
  CmoPostAngle,
  MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import {
  CMO_CHANNELS,
  CMO_NETWORK_VOLUME,
  CMO_PIECE_CREDITS,
  type CmoVolumeLevel,
  cmoMonthPieceBudget,
  cmoMonthTargets,
  cmoPieceCredits,
  cmoShapedVideoTarget,
  cmoShortVideoFormat,
  isCmoShortVideoFormat,
  isCmoTalkingFormat,
} from "@sokosumi/utils";

/**
 * The month Core writes for a cmo-v22 strategy, before any words: every
 * post's day, time, network, format, pillar, approach and funnel step.
 * Core decides them, so the month holds the plan's rates and its pillar and
 * mix shares by construction; the model only writes what each post says.
 */

type Approach = NonNullable<CmoCalendarEntry["approach"]>;
type Stage = NonNullable<CmoCalendarEntry["stage"]>;

export interface CmoMonthSlot {
  id: string;
  date: string;
  time: string;
  channel: string;
  format: string;
  alsoOn?: string[];
  pillar: string;
  approach: Approach;
  stage: Stage;
  /** Editorial framing angle assigned deterministically per slot. */
  angle?: CmoPostAngle;
  /** Live Trend Radar format mechanic bound when `angle` is `trend_adapted`. */
  trendFormat?: string;
  /** Campaign id from `plan.campaigns` when this slot falls in its window. */
  campaignId?: string;
  /** Structured research item id (e.g. "i42") when the seed rests on Industry Research. */
  seedId?: string;
  /** What the post builds on: a research item or a Brand Brain fact. */
  seed?: string;
}

/** One live Trend Radar format winning on a platform, dynamically bound to `trend_adapted` slots. */
export interface CmoTrendSlotFormat {
  platform: string;
  label: string;
}

/** Minimal Brand Brain voice shape used to scale editorial angles safely to brand tone. */
export interface CmoVoiceProfileInput {
  tone?: string | null;
  style?: string | null;
  personality?: string | null;
  dont?: readonly string[] | null;
}

export type CmoVoiceProfile = "formal" | "bold" | "balanced";

const HARD_FORMAL_VOICE_RE =
  /\b(formal|conservative|institutional|clinical|legal|medical|regulatory|regulated|sober|academic|enterprise-serious)\b/i;
const ABSOLUTE_NO_HUMOR_RE =
  /\b(strictly\s+no\s+humor|zero\s+humor|never\s+(?:use\s+)?(?:humor|memes?|jokes?|sarcasm)|no\s+humor\s+ever|strictly\s+formal)\b/i;
const BOLD_VOICE_RE =
  /\b(bold|playful|witty|irreverent|opinionated|sharp|punchy|contrarian|founder-led|candid|spicy|humorous|direct|casual|conversational|unfiltered)\b/i;

/** Classifies a Brand Brain's voice into formal, bold, or balanced for angle weighting. */
export function classifyCmoVoiceProfile(
  voice: CmoVoiceProfileInput | null | undefined,
): CmoVoiceProfile {
  if (!voice) return "balanced";
  const positive = [voice.tone, voice.style, voice.personality]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" ");
  const donts = (voice.dont ?? []).join(" ");
  if (HARD_FORMAL_VOICE_RE.test(positive) || ABSOLUTE_NO_HUMOR_RE.test(donts)) {
    return "formal";
  }
  if (BOLD_VOICE_RE.test(positive)) {
    return "bold";
  }
  return "balanced";
}

const FAST_SOCIAL_CHANNELS = new Set(["x", "tiktok", "instagram"]);
const TREND_ADAPTED_SHARE = 0.18;

type TimelessAngle = Exclude<
  CmoPostAngle,
  "trend_adapted" | "news_share" | "breaking_news"
>;

function angleWeightsFor(
  approach: Approach,
  channel: string,
  voiceProfile: CmoVoiceProfile,
): Record<string, number> {
  const net = channel.toLowerCase();
  if (approach === "promotional") {
    return { walkthrough: 45, receipt: 30, founder_pov: 25 };
  }
  if (approach === "social-proof") {
    return { receipt: 45, founder_pov: 35, teardown: 20 };
  }
  if (approach === "product-led") {
    return { walkthrough: 35, teardown: 30, receipt: 20, founder_pov: 15 };
  }
  if (
    approach === "entertainment" ||
    approach === "community-led" ||
    approach === "people-led"
  ) {
    if (voiceProfile === "formal") {
      return { founder_pov: 40, contrarian: 25, myth_buster: 20, receipt: 15 };
    }
    if (approach === "entertainment") {
      return voiceProfile === "bold"
        ? {
            industry_humor: 45,
            relatable_hook: 25,
            contrarian: 15,
            founder_pov: 15,
          }
        : {
            industry_humor: 35,
            relatable_hook: 25,
            founder_pov: 20,
            contrarian: 20,
          };
    }
    if (voiceProfile === "bold") {
      return {
        relatable_hook: 25,
        industry_humor: 20,
        contrarian: 20,
        founder_pov: 20,
        myth_buster: 15,
      };
    }
    return {
      founder_pov: 25,
      relatable_hook: 25,
      industry_humor: 15,
      contrarian: 20,
      myth_buster: 15,
    };
  }
  if (net === "newsletter") {
    return { founder_pov: 30, teardown: 30, receipt: 20, contrarian: 20 };
  }
  if (FAST_SOCIAL_CHANNELS.has(net)) {
    if (voiceProfile === "formal") {
      return {
        teardown: 30,
        receipt: 25,
        myth_buster: 20,
        contrarian: 15,
        founder_pov: 10,
      };
    }
    if (voiceProfile === "bold") {
      return {
        contrarian: 19,
        industry_humor: 18,
        relatable_hook: 16,
        teardown: 16,
        myth_buster: 13,
        receipt: 9,
        founder_pov: 9,
      };
    }
    return {
      teardown: 19,
      contrarian: 17,
      myth_buster: 15,
      industry_humor: 14,
      receipt: 13,
      founder_pov: 12,
      relatable_hook: 10,
    };
  }
  // LinkedIn, YouTube, Facebook
  if (voiceProfile === "formal") {
    return {
      teardown: 32,
      receipt: 26,
      founder_pov: 20,
      myth_buster: 12,
      contrarian: 10,
    };
  }
  if (voiceProfile === "bold") {
    return {
      contrarian: 21,
      founder_pov: 20,
      teardown: 19,
      industry_humor: 15,
      receipt: 12,
      myth_buster: 7,
      relatable_hook: 6,
    };
  }
  return {
    teardown: 23,
    founder_pov: 19,
    receipt: 15,
    contrarian: 13,
    industry_humor: 12,
    myth_buster: 10,
    relatable_hook: 8,
  };
}

/**
 * Deterministically binds ~18% of eligible slots on platforms with live Trend
 * Radar patterns to `angle: "trend_adapted"` + the live format mechanic, spaced
 * evenly across the month and rotating through distinct patterns.
 */
function applyLiveTrendAngles(
  slots: CmoMonthSlot[],
  trendFormats: readonly CmoTrendSlotFormat[],
): CmoMonthSlot[] {
  if (trendFormats.length === 0) return slots;
  const byPlatform = new Map<string, string[]>();
  for (const item of trendFormats) {
    const platform = item.platform.trim().toLowerCase();
    const label = item.label.trim().slice(0, 160);
    if (!platform || !label) continue;
    const list = byPlatform.get(platform) ?? [];
    if (!list.includes(label)) list.push(label);
    byPlatform.set(platform, list);
  }
  if (byPlatform.size === 0) return slots;

  const byNetwork = new Map<string, number[]>();
  slots.forEach((slot, idx) => {
    const net = slot.channel.toLowerCase();
    const list = byNetwork.get(net) ?? [];
    list.push(idx);
    byNetwork.set(net, list);
  });

  const formatTurn = new Map<string, number>();
  for (const indices of byNetwork.values()) {
    const eligible = indices.filter((idx) => {
      const slot = slots[idx]!;
      if (slot.approach === "promotional" || slot.approach === "social-proof") {
        return false;
      }
      return cmoSlotNetworks(slot).some((net) =>
        byPlatform.has(net.toLowerCase()),
      );
    });
    if (eligible.length === 0) continue;
    const count = Math.max(
      1,
      Math.round(eligible.length * TREND_ADAPTED_SHARE),
    );
    for (let turn = 0; turn < count; turn++) {
      const pickPos = Math.floor(((turn + 0.5) * eligible.length) / count);
      const slotIdx = eligible[pickPos]!;
      const slot = slots[slotIdx]!;
      const matchedPlatform = cmoSlotNetworks(slot)
        .map((net) => net.toLowerCase())
        .find((net) => byPlatform.has(net));
      if (!matchedPlatform) continue;
      const pool = byPlatform.get(matchedPlatform)!;
      const cursor = formatTurn.get(matchedPlatform) ?? 0;
      const chosen = pool[cursor % pool.length]!;
      formatTurn.set(matchedPlatform, cursor + 1);
      slots[slotIdx] = {
        ...slot,
        angle: "trend_adapted",
        trendFormat: chosen,
      };
    }
  }
  return slots;
}

/** One distinct industry angle from the deep research pool, ready to spread across the month. */
export interface CmoIndustryAngleSeed {
  id: string;
  seed: string;
  bucket?: string;
  pillars?: readonly string[];
}

/** Approaches whose posts draw fresh industry angles rather than product/offer copy. */
export const CMO_INDUSTRY_APPROACHES: ReadonlySet<Approach> = new Set([
  "educational",
  "thought-leadership",
  "problem-solution",
  "research-led",
  "community-led",
  "people-led",
  "entertainment",
]);

const SEED_STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "over",
  "more",
  "most",
  "than",
  "your",
  "their",
  "they",
  "have",
  "are",
  "was",
  "will",
  "can",
  "about",
  "und",
  "der",
  "die",
  "das",
  "mit",
  "fur",
  "von",
  "auf",
]);

export function seedTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "");
  for (const match of normalized.matchAll(/[\p{L}\p{N}]+/gu)) {
    const token = match[0];
    if (token.length >= 3 && !SEED_STOP_WORDS.has(token)) {
      tokens.add(token);
    }
  }
  return tokens;
}

export function seedTokenSimilarity(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  return shared / (a.size + b.size - shared);
}

/** Extracts research item id (`i42`) from a formatted seed or calendar brief. */
export function cmoSeedItemId(text: string | undefined): string | null {
  if (!text) return null;
  const leading = /^\s*(i\d+)\b/.exec(text);
  if (leading) return leading[1]!;
  const cited = /\b(i\d+)\b/.exec(text);
  return cited ? cited[1]! : null;
}

/**
 * Stateful distributor that spreads unique industry angles across Days 1-28
 * with global-first uniqueness, per-channel deduplication, same-week avoidance,
 * bucket rotation, and recent-angle semantic deduplication.
 */
export function createCmoIndustrySeedDistributor(
  pool: readonly CmoIndustryAngleSeed[],
  start: string,
  existing: readonly Pick<
    CmoCalendarEntry,
    "channel" | "date" | "brief" | "sourceIds" | "status"
  >[] = [],
) {
  const indexed = pool.map((item, order) => ({
    item,
    order,
    tokens: seedTokens(item.seed),
    pillarSet: new Set(
      (item.pillars ?? []).map((name) => name.trim().toLowerCase()),
    ),
  }));
  const monthCount = new Map<string, number>();
  const channelCount = new Map<string, Map<string, number>>();
  const channelWeekUsed = new Map<string, Set<string>>();
  const channelLastBucket = new Map<string, string>();
  const channelBucketCount = new Map<string, Map<string, number>>();
  const channelRecentTokens = new Map<string, ReadonlySet<string>[]>();

  const record = (
    channel: string,
    date: string,
    itemId: string,
    bucket?: string,
    tokens?: ReadonlySet<string>,
  ) => {
    const net = channel.toLowerCase();
    monthCount.set(itemId, (monthCount.get(itemId) ?? 0) + 1);
    const perChannel = channelCount.get(net) ?? new Map<string, number>();
    perChannel.set(itemId, (perChannel.get(itemId) ?? 0) + 1);
    channelCount.set(net, perChannel);
    const week = Math.floor(dayIndex(start, date) / 7);
    const weekKey = `${net}:${week}`;
    const inWeek = channelWeekUsed.get(weekKey) ?? new Set<string>();
    inWeek.add(itemId);
    channelWeekUsed.set(weekKey, inWeek);
    if (bucket) {
      channelLastBucket.set(net, bucket);
      const buckets = channelBucketCount.get(net) ?? new Map<string, number>();
      buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
      channelBucketCount.set(net, buckets);
    }
    if (tokens) {
      const recent = channelRecentTokens.get(net) ?? [];
      recent.push(tokens);
      if (recent.length > 4) recent.shift();
      channelRecentTokens.set(net, recent);
    }
  };

  for (const entry of existing) {
    if (entry.status === "skipped") continue;
    const ids =
      entry.sourceIds && entry.sourceIds.length > 0
        ? entry.sourceIds
        : (() => {
            const cited = cmoSeedItemId(entry.brief);
            return cited ? [cited] : [];
          })();
    for (const id of ids) {
      const match = indexed.find((candidate) => candidate.item.id === id);
      record(entry.channel, entry.date, id, match?.item.bucket, match?.tokens);
    }
  }

  return {
    pick(input: {
      channel: string;
      date: string;
      pillar: string;
      excludeIds?: ReadonlySet<string>;
    }): CmoIndustryAngleSeed | null {
      if (indexed.length === 0) return null;
      const net = input.channel.toLowerCase();
      const pillarKey = input.pillar.trim().toLowerCase();
      const week = Math.floor(dayIndex(start, input.date) / 7);
      const inWeek = channelWeekUsed.get(`${net}:${week}`);
      const perChannel = channelCount.get(net);
      const lastBucket = channelLastBucket.get(net);
      const perChannelBuckets = channelBucketCount.get(net);
      const recentTokens = channelRecentTokens.get(net) ?? [];

      const candidates =
        input.excludeIds && input.excludeIds.size > 0
          ? indexed.filter(
              (candidate) => !input.excludeIds!.has(candidate.item.id),
            )
          : indexed;
      const active = candidates.length > 0 ? candidates : indexed;

      let best = active[0]!;
      let bestScore: number[] | null = null;

      for (const candidate of active) {
        const usedMonth = monthCount.get(candidate.item.id) ?? 0;
        const usedChannel = perChannel?.get(candidate.item.id) ?? 0;
        const sameWeek = inWeek?.has(candidate.item.id) ? 1 : 0;
        const pillarMiss = candidate.pillarSet.has(pillarKey) ? 0 : 1;
        const sameBucket =
          lastBucket && candidate.item.bucket === lastBucket ? 1 : 0;
        const bucketUsesOnChannel = candidate.item.bucket
          ? (perChannelBuckets?.get(candidate.item.bucket) ?? 0)
          : 0;
        const semanticClash = recentTokens.some(
          (prev) => seedTokenSimilarity(prev, candidate.tokens) >= 0.45,
        )
          ? 1
          : 0;

        // Tier 0: globally unused + matches pillar; Tier 1: globally unused;
        // Tier 2: unused on this channel + matches pillar; Tier 3: unused on channel;
        // Tier 4: reuse with lowest global & channel count, avoiding same-week repeats.
        const tier =
          usedMonth === 0 && pillarMiss === 0
            ? 0
            : usedMonth === 0
              ? 1
              : usedChannel === 0 && pillarMiss === 0
                ? 2
                : usedChannel === 0
                  ? 3
                  : 4;

        const score = [
          tier,
          sameWeek,
          usedMonth,
          usedChannel,
          semanticClash,
          sameBucket,
          bucketUsesOnChannel,
          pillarMiss,
          candidate.order,
        ];
        if (!bestScore || compareTuple(score, bestScore) < 0) {
          bestScore = score;
          best = candidate;
        }
      }

      record(net, input.date, best.item.id, best.item.bucket, best.tokens);
      return best.item;
    },
  };
}

function compareTuple(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** A month is four weeks: what a plan's rates are counted over. */
export const CMO_MONTH_DAYS = 28;
/**
 * One short video in this many is a talking video; a strategy without short
 * videos turns one post in this many of its lead network.
 */
export const CMO_TALKING_EVERY_SHORT = 4;
export const CMO_TALKING_EVERY_LEAD_POST = 3;

const DAY_MS = 86_400_000;

/**
 * Each network's picture-led formats in turn: X one in two with a picture
 * (cmo-v14 asks at least 0.4), LinkedIn at most one in four words only.
 */
const FORMAT_TURNS: Record<string, readonly string[]> = {
  x: ["image", "post", "image", "reply", "image", "post"],
  linkedin: ["image", "images", "post", "image"],
  facebook: ["image", "link", "image", "image"],
  instagram: ["carousel", "image", "quote_card", "image"],
};

/** A network's weekly video beside its pictures, when it has no short-video slot. */
const WEEKLY_VIDEO: Partial<Record<string, string>> = { facebook: "reel" };

/** Where a network's audience reads, in the owner's time: a few slots a day. */
const TIMES: Record<string, readonly string[]> = {
  x: ["08:30", "10:30", "12:30", "15:00", "17:30", "20:00", "07:30", "13:30"],
  linkedin: ["09:00", "12:00"],
  facebook: ["11:00", "18:30", "14:00"],
  instagram: ["12:00", "19:00", "09:00"],
  short: [
    "07:00",
    "09:30",
    "11:30",
    "13:30",
    "16:00",
    "18:00",
    "20:30",
    "08:30",
    "15:00",
  ],
};

/** The networks a talking video leads on, first planned first. */
const TALKING_LEADS: readonly string[] = [
  "linkedin",
  "instagram",
  "facebook",
  "youtube",
  "tiktok",
];

/**
 * The funnel steps each approach serves (cmo-v20: every network carries
 * every step; most posts help people find out and look, fewer ask).
 */
const STAGE_WEIGHTS: Record<Approach, Partial<Record<Stage, number>>> = {
  educational: { awareness: 6, interest: 4 },
  "thought-leadership": { awareness: 7, interest: 3 },
  "problem-solution": { awareness: 4, interest: 6 },
  "product-led": { interest: 6, desire: 4 },
  "social-proof": { desire: 1 },
  "people-led": { awareness: 6, interest: 4 },
  "community-led": { awareness: 7, interest: 3 },
  entertainment: { awareness: 1 },
  "research-led": { awareness: 6, interest: 4 },
  promotional: { action: 1 },
};

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function dayIndex(start: string, date: string): number {
  return Math.round((Date.parse(date) - Date.parse(start)) / DAY_MS);
}

function formatsOf(channel: string): Record<string, { video?: boolean }> {
  return (
    (
      CMO_CHANNELS as Record<
        string,
        { formats: Record<string, { video?: boolean }> }
      >
    )[channel]?.formats ?? {}
  );
}

/**
 * Exact counts for `total` items from weights, by largest remainder, after
 * what `have` already holds: the shares come out whole and add up.
 */
export function cmoQuota(
  weights: ReadonlyMap<string, number>,
  total: number,
  have: ReadonlyMap<string, number> = new Map(),
): Map<string, number> {
  const sum = [...weights.values()].reduce((left, right) => left + right, 0);
  const quota = new Map<string, number>();
  if (sum <= 0 || total <= 0) return quota;
  const whole = total + [...have.values()].reduce((a, b) => a + b, 0);
  const exact = [...weights].map(([key, weight]) => {
    const target = (weight / sum) * whole - (have.get(key) ?? 0);
    return { key, target: Math.max(0, target) };
  });
  const scale = exact.reduce((acc, item) => acc + item.target, 0);
  const wanted = exact.map((item) => ({
    key: item.key,
    target: scale > 0 ? (item.target / scale) * total : total / exact.length,
  }));
  let left = total;
  for (const item of wanted) {
    const count = Math.floor(item.target);
    quota.set(item.key, count);
    left -= count;
  }
  for (const item of wanted
    .toSorted(
      (a, b) =>
        b.target - Math.floor(b.target) - (a.target - Math.floor(a.target)),
    )
    .slice(0, left))
    quota.set(item.key, (quota.get(item.key) ?? 0) + 1);
  return quota;
}

/**
 * Hands out keys by their quotas in an even order (smooth weighted
 * round-robin), so a pillar's posts spread over the weeks instead of
 * landing in a block.
 */
export function cmoSpread(quota: ReadonlyMap<string, number>): string[] {
  const keys = [...quota].filter(([, count]) => count > 0);
  const total = keys.reduce((sum, [, count]) => sum + count, 0);
  const current = new Map(keys.map(([key]) => [key, 0]));
  const left = new Map(keys);
  const order: string[] = [];
  for (let index = 0; index < total; index++) {
    let best: string | null = null;
    for (const [key, count] of keys) {
      if ((left.get(key) ?? 0) <= 0) continue;
      current.set(key, (current.get(key) ?? 0) + count);
      if (best === null || (current.get(key) ?? 0) > (current.get(best) ?? 0))
        best = key;
    }
    if (best === null) break;
    current.set(best, (current.get(best) ?? 0) - total);
    left.set(best, (left.get(best) ?? 0) - 1);
    order.push(best);
  }
  return order;
}

/** Where a calendar entry counts: its network's posts, or the shared short videos. */
function bucketNetwork(entry: Pick<CmoCalendarEntry, "channel" | "format">) {
  const channel = entry.channel.toLowerCase();
  const rate = (
    CMO_NETWORK_VOLUME.all_in as Record<string, { videos?: number }>
  )[channel];
  const video = Boolean(formatsOf(channel)[entry.format]?.video);
  if (video && rate?.videos !== undefined) return "short";
  return channel;
}

type Position = Omit<CmoMonthSlot, "id" | "pillar" | "approach" | "stage">;
type UntimedPosition = Omit<Position, "time"> & {
  preferred: readonly string[];
};

const QUIET_DAY_RE =
  /\b(stay quiet|(?:keep|leave)\b[^!?\n;]{0,40}\bquiet|no posts?|do not post|don't post|post nothing|pause posting|quiet day)\b/i;

const MONTH_NUMBERS: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  januar: 1,
  feb: 2,
  february: 2,
  februar: 2,
  mar: 3,
  march: 3,
  mär: 3,
  märz: 3,
  maerz: 3,
  apr: 4,
  april: 4,
  may: 5,
  mai: 5,
  jun: 6,
  june: 6,
  juni: 6,
  jul: 7,
  july: 7,
  juli: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  okt: 10,
  oktober: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
  dez: 12,
  dezember: 12,
};

function resolveMonthDay(
  month: number,
  day: number,
  start: string,
  end: string,
): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const years = [
    ...new Set([Number(start.slice(0, 4)), Number(end.slice(0, 4))]),
  ];
  for (const year of years) {
    const candidate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const parsed = new Date(`${candidate}T00:00:00Z`);
    if (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() + 1 === month &&
      parsed.getUTCDate() === day &&
      candidate >= start &&
      candidate <= end
    ) {
      return candidate;
    }
  }
  return null;
}

const MONTH_NAMES_PATTERN = Object.keys(MONTH_NUMBERS).join("|");
const ABBREV_MONTH_END_RE = new RegExp(
  `\\b(?:${MONTH_NAMES_PATTERN})\\.$`,
  "i",
);
const NON_SENTENCE_ABBREV_END_RE =
  /(?:\b(?:U\.S|U\.K|E\.U|St|Dr|Mr|Mrs|Ms)|(?:^|\s)[A-Z]\.[A-Z])\.$/i;
const ORDINAL_DAY_END_RE = /\b\d{1,2}\.$/;
const MONTH_DAY_END_RE = new RegExp(
  `\\b(?:${MONTH_NAMES_PATTERN})\\.?\\s+\\d{1,2}\\.$`,
  "i",
);
const STARTS_WITH_MONTH_ONLY_RE = new RegExp(
  `^(?:${MONTH_NAMES_PATTERN})\\b(?!\\.?\\s+\\d{1,2}\\b)`,
  "i",
);

function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  for (const line of text.split(/\r?\n+/)) {
    const raw = line
      .split(/(?<=[.!?])\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    const withAbbrevs: string[] = [];
    for (const part of raw) {
      const prev = withAbbrevs.at(-1);
      if (
        prev !== undefined &&
        ((ABBREV_MONTH_END_RE.test(prev) &&
          /^(?:\d{1,2}|\d{4})\b/.test(part)) ||
          NON_SENTENCE_ABBREV_END_RE.test(prev))
      ) {
        withAbbrevs[withAbbrevs.length - 1] = `${prev} ${part}`;
      } else {
        withAbbrevs.push(part);
      }
    }
    const merged: string[] = [];
    for (const part of withAbbrevs) {
      const prev = merged.at(-1);
      if (
        prev !== undefined &&
        ORDINAL_DAY_END_RE.test(prev) &&
        !MONTH_DAY_END_RE.test(prev) &&
        STARTS_WITH_MONTH_ONLY_RE.test(part)
      ) {
        merged[merged.length - 1] = `${prev} ${part}`;
      } else {
        merged.push(part);
      }
    }
    sentences.push(...merged);
  }
  return sentences;
}

function splitClauses(text: string): string[] {
  return splitSentences(text).flatMap((sentence) =>
    sentence
      .split(/\s*;\s*/)
      .map((clause) => clause.trim())
      .filter(Boolean),
  );
}

function datesInClause(clause: string, start: string, end: string): string[] {
  const found = new Set<string>();
  for (const match of clause.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)) {
    const date = match[1]!;
    if (date >= start && date <= end) found.add(date);
  }
  const monthFirst = new RegExp(
    `\\b(${MONTH_NAMES_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`,
    "gi",
  );
  for (const match of clause.matchAll(monthFirst)) {
    const month = MONTH_NUMBERS[match[1]!.toLowerCase()];
    const day = Number(match[2]);
    const resolved = month ? resolveMonthDay(month, day, start, end) : null;
    if (resolved) found.add(resolved);
  }
  const dayFirst = new RegExp(
    `\\b(\\d{1,2})(?:\\.|st|nd|rd|th)?\\s+(${MONTH_NAMES_PATTERN})\\b`,
    "gi",
  );
  for (const match of clause.matchAll(dayFirst)) {
    const day = Number(match[1]);
    const month = MONTH_NUMBERS[match[2]!.toLowerCase()];
    const resolved = month ? resolveMonthDay(month, day, start, end) : null;
    if (resolved) found.add(resolved);
  }
  return [...found];
}

const ACTION_OR_DEADLINE_CLAUSE_RE =
  /\b(?:prep(?:are|aring|ped)?|launch(?:ing|ed)?|publish(?:ing|ed)?|ship(?:ping|ped)?|deliver(?:y|ing|ed)?|draft(?:ing|ed)?|write|writing|send(?:ing)?|schedule|review|finalize|submit|start(?:ing)?|begin(?:ning)?|go\s+live|due|deadline|by)\b/i;

const STARTS_WITH_DATE_RE = new RegExp(
  `^(?:\\d{4}-\\d{2}-\\d{2}|(?:${MONTH_NAMES_PATTERN})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:\\.|st|nd|rd|th)?\\s+(?:${MONTH_NAMES_PATTERN}))\\b`,
  "i",
);

const RECURRING_SCHEDULE_RE =
  /\b(?:weekends?|weekdays?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|every\s+\w+|weekly|daily)\b/i;

const ANAPHORIC_QUIET_REF_RE =
  /\b(?:the\s+day|that\s+day|this\s+day|those\s+days|both\s+days|the\s+date|that\s+date|the\s+holiday|that\s+holiday|leave\s+it|keep\s+it|on\s+it)\b/i;

const BARE_QUIET_CLAUSE_RE =
  /^(?:please\s+)?(?:stay\s+quiet|keep\s+quiet|leave\s+quiet|go\s+quiet|no\s+posts?(?:\s+at\s+all)?|no\s+posting|do\s+not\s+post|don't\s+post|pause\s+posting|hold\s+posts?)[.!]?$/i;

/**
 * Only carry a previous clause's date into a following dateless quiet clause
 * when the previous clause is a date-labeled header/holiday note (e.g.
 * "Nov 26: U.S. Thanksgiving.") rather than a prep/launch/deadline action.
 */
function isCarryableDateHeader(clause: string): boolean {
  if (ACTION_OR_DEADLINE_CLAUSE_RE.test(clause)) return false;
  return (
    STARTS_WITH_DATE_RE.test(clause) ||
    /[:—–-]|\b(?:is|falls\s+on)\b/i.test(clause)
  );
}

/**
 * Only inherit `prevDates` when the dateless quiet clause refers back to the
 * previously named day ("Leave the day quiet.", "Keep it quiet.", "Stay quiet.")
 * rather than naming a separate schedule ("No posts on weekends.") or holiday
 * ("Keep U.S. Thanksgiving quiet.").
 */
function isAnaphoricQuietClause(clause: string): boolean {
  if (RECURRING_SCHEDULE_RE.test(clause)) return false;
  return (
    ANAPHORIC_QUIET_REF_RE.test(clause) ||
    BARE_QUIET_CLAUSE_RE.test(clause.trim())
  );
}

/**
 * Quiet holiday dates inside the 28-day month window, read from `plan.start`
 * notes ("Dec 8: Immaculate Conception, stay quiet", "Nov 26: U.S.
 * Thanksgiving. Leave the day quiet.") and `plan.weeks` tasks ("Keep US
 * Thanksgiving quiet"). Resolves the holiday date independently from a task's
 * preparation deadline (`task.due`).
 */
export function cmoQuietDates(
  plan: Pick<Partial<MarketingStrategyPlan>, "start" | "weeks">,
  start: string,
): Set<string> {
  const end = addDays(start, CMO_MONTH_DAYS - 1);
  const quiet = new Set<string>();
  for (const point of plan.start?.working ?? []) {
    let prevDates: string[] = [];
    for (const clause of splitClauses(point.text)) {
      const found = datesInClause(clause, start, end);
      if (QUIET_DAY_RE.test(clause)) {
        const targets =
          found.length > 0
            ? found
            : isAnaphoricQuietClause(clause)
              ? prevDates
              : [];
        for (const date of targets) quiet.add(date);
      }
      prevDates =
        found.length > 0 && isCarryableDateHeader(clause) ? found : [];
    }
  }
  for (const week of plan.weeks ?? []) {
    for (const task of week.tasks ?? []) {
      let prevDates: string[] = [];
      let explicitQuietFound = false;
      let hasUnresolvedQuiet = false;
      const nonQuietDates = new Set<string>();
      for (const clause of splitClauses(task.task)) {
        const found = datesInClause(clause, start, end);
        if (QUIET_DAY_RE.test(clause)) {
          const targets =
            found.length > 0
              ? found
              : isAnaphoricQuietClause(clause)
                ? prevDates
                : [];
          if (targets.length > 0) {
            explicitQuietFound = true;
            for (const date of targets) quiet.add(date);
          } else if (!RECURRING_SCHEDULE_RE.test(clause)) {
            hasUnresolvedQuiet = true;
          }
        } else {
          for (const date of found) nonQuietDates.add(date);
        }
        prevDates =
          found.length > 0 && isCarryableDateHeader(clause) ? found : [];
      }
      if (
        hasUnresolvedQuiet &&
        !explicitQuietFound &&
        task.due &&
        task.due >= start &&
        task.due <= end &&
        !nonQuietDates.has(task.due)
      ) {
        quiet.add(task.due);
      }
    }
  }
  return quiet;
}

/**
 * How many social posts a month cannot place because owner quiet holidays
 * close daily-rate days (or whole weeks) under the plan's daily/weekly caps.
 */
export function cmoQuietDayShortfall(
  plan: Pick<Partial<MarketingStrategyPlan>, "channels" | "start" | "weeks">,
  level: CmoVolumeLevel,
  start: string,
): number {
  const channels = plan.channels ?? [];
  const quiet = cmoQuietDates(plan, start);
  if (quiet.size === 0 || channels.length === 0) return 0;
  const targets = cmoMonthTargets(channels, level);
  const openCountInWeek = (week: number) => {
    let open = 0;
    for (let day = 0; day < 7; day++) {
      if (!quiet.has(addDays(start, week * 7 + day))) open += 1;
    }
    return open;
  };
  let shortfall = 0;
  for (const target of targets.networks) {
    if (target.per === "day") {
      for (let day = 0; day < CMO_MONTH_DAYS; day++) {
        if (quiet.has(addDays(start, day))) shortfall += target.rate;
      }
      continue;
    }
    const levelRate = CMO_NETWORK_VOLUME[level][target.network];
    const maxPerDay =
      level !== "all_in" && levelRate?.per === "day"
        ? levelRate.posts
        : Number.POSITIVE_INFINITY;
    for (let week = 0; week < 4; week++) {
      const open = openCountInWeek(week);
      const cap =
        open === 0
          ? 0
          : Number.isFinite(maxPerDay)
            ? open * maxPerDay
            : target.rate;
      shortfall += Math.max(0, target.rate - cap);
    }
  }
  if (targets.shortNetworks.length > 0 && targets.shortVideosPerWeek > 0) {
    for (let week = 0; week < 4; week++) {
      if (openCountInWeek(week) === 0) {
        shortfall += targets.shortVideosPerWeek * targets.shortNetworks.length;
      }
    }
  }
  return shortfall;
}

/** Real calendar weekday of an ISO date (0 = Sun, 1 = Mon, ..., 6 = Sat). */
function utcWeekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Deterministic FNV-1a 32-bit hash for organic minute jitter. */
function slotHash(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Non-robotic minute offsets (+3..+24) that never land on :00 or :30. */
const ORGANIC_MINUTE_OFFSETS = [
  3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19, 21, 22, 23, 24,
] as const;

function parseClockMinutes(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function formatClockMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMinutes));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * Applies deterministic organic minute jitter to a base grid time (avoiding
 * robotic :00 / :30 endings on newly assigned slots while staying within the
 * same publishing window).
 */
export function jitterPublishTime(
  channel: string,
  date: string,
  baseTime: string,
): string {
  const baseMinutes = parseClockMinutes(baseTime);
  if (baseMinutes === null) return baseTime;
  const offset =
    ORGANIC_MINUTE_OFFSETS[
      slotHash(`${channel}:${date}:${baseTime}`) % ORGANIC_MINUTE_OFFSETS.length
    ]!;
  let candidate = Math.min(23 * 60 + 59, baseMinutes + offset);
  if (candidate % 30 === 0) {
    candidate = candidate < 23 * 60 + 59 ? candidate + 1 : candidate - 1;
  }
  return formatClockMinutes(candidate);
}

/**
 * LinkedIn / newsletter weekday preference: Tue/Wed/Thu first, then Mon/Fri,
 * avoiding Sat/Sun unless target exceeds available weekdays.
 */
function linkedinWeekdayTier(dow: number): number {
  if (dow === 2 || dow === 3 || dow === 4) return 0; // Tue, Wed, Thu
  if (dow === 1 || dow === 5) return 1; // Mon, Fri
  return 2; // Sat, Sun
}

/** `count` days of a week, spread evenly across non-quiet days. */
function weekDays(
  count: number,
  quietDays: ReadonlySet<number> = new Set(),
  options?: {
    weekStart?: string;
    network?: string;
    heldOnDay?: (day: number) => number;
    maxPerDay?: number;
  },
): number[] {
  const open = [0, 1, 2, 3, 4, 5, 6].filter((day) => !quietDays.has(day));
  if (open.length === 0 || count <= 0) return [];
  const maxPerDay = options?.maxPerDay ?? Number.POSITIVE_INFINITY;
  const heldOnDay = options?.heldOnDay ?? (() => 0);
  const net = options?.network?.toLowerCase() ?? "";
  const weekStart = options?.weekStart;
  const weekdayAware =
    Boolean(weekStart) && (net === "linkedin" || net === "newsletter");

  const used = new Map<number, number>(
    open.map((day) => [day, heldOnDay(day)]),
  );
  const picked: number[] = [];

  for (let step = 0; step < count; step += 1) {
    const eligible = open.filter((day) => (used.get(day) ?? 0) < maxPerDay);
    if (eligible.length === 0) break;

    const occupied = open.filter((day) => (used.get(day) ?? 0) > 0);
    const minOccupancy = Math.min(...eligible.map((day) => used.get(day) ?? 0));
    const leastBusy = eligible.filter(
      (day) => (used.get(day) ?? 0) === minOccupancy,
    );

    let candidates = leastBusy;
    if (weekdayAware && weekStart) {
      // Prefer Mon-Fri (tiers 0 and 1) before ever spilling onto Sat/Sun (tier 2),
      // even if a weekday is already occupied? No: if unoccupied weekdays exist,
      // prefer them; if all weekdays have 1 post and we need <= 5 posts, we never
      // hit this unless existing posts crowded weekdays. Only touch Sat/Sun when
      // NO weekday has capacity at minOccupancy (or target > open weekdays).
      const weekdays = eligible.filter(
        (day) => linkedinWeekdayTier(utcWeekday(addDays(weekStart, day))) < 2,
      );
      if (weekdays.length > 0) {
        const minWeekdayOcc = Math.min(
          ...weekdays.map((day) => used.get(day) ?? 0),
        );
        // Only spill onto weekend when weekdays are already at least 1 post each
        // AND the week needs more than the open weekdays (or weekdays are full).
        const totalWeekdayCapacityUsed = weekdays.every(
          (day) => (used.get(day) ?? 0) >= 1,
        );
        if (!totalWeekdayCapacityUsed) {
          candidates = weekdays.filter(
            (day) => (used.get(day) ?? 0) === minWeekdayOcc,
          );
        }
      }
    }

    let bestDay = candidates[0]!;
    let bestScore = -Infinity;
    for (const day of candidates) {
      const tierPenalty =
        weekdayAware && weekStart
          ? linkedinWeekdayTier(utcWeekday(addDays(weekStart, day))) * -1.2
          : 0;
      const spacingScore =
        occupied.length === 0
          ? weekdayAware
            ? 0
            : // When no days are occupied yet, anchor evenly from start of week.
              -day * 0.01
          : Math.min(
              ...occupied.map((other) => {
                const diff = Math.abs(day - other);
                return Math.min(diff, 7 - diff);
              }),
            );
      // Slight preference for chronological order on exact ties.
      const tieBreak = -day * 0.001;
      const score = spacingScore * 2.0 + tierPenalty + tieBreak;
      if (score > bestScore) {
        bestScore = score;
        bestDay = day;
      }
    }

    picked.push(bestDay);
    used.set(bestDay, (used.get(bestDay) ?? 0) + 1);
  }

  return picked.sort((a, b) => a - b);
}

/** Spreads up to `count` slots across non-quiet days without exceeding `maxPerDay` (including `heldOnDay`). */
function cappedWeekDays(
  count: number,
  quietDays: ReadonlySet<number>,
  maxPerDay: number,
  heldOnDay: (day: number) => number,
  options?: { weekStart?: string; network?: string },
): number[] {
  return weekDays(count, quietDays, {
    ...options,
    heldOnDay,
    maxPerDay,
  });
}

/** Fallback 20-minute publish grid when quiet-day compression exceeds a network's preferred TIMES table. */
const EXTRA_PUBLISH_TIMES: readonly string[] = Array.from(
  { length: 48 },
  (_, index) => {
    const minutes = 6 * 60 + index * 20;
    const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
    const mm = String(minutes % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  },
);

/** Issues over a four-week month for a planned newsletter channel (clamped 1..4). */
function newsletterIssuesPerMonth(cadence: string | undefined): number {
  const text = (cadence ?? "").trim().toLowerCase();
  if (!text) return 4;
  if (
    /\b(bi-?weekly|fortnight(?:ly)?|every\s*(?:2|two|other)\s*weeks?|twice\s*(?:a|per|each)\s*month)\b/.test(
      text,
    )
  )
    return 2;
  if (/\bonce\s*(?:a|per|each)\s*month\b/.test(text)) return 1;
  const monthly = text.match(
    /(\d+)\s*x?\s*(?:issues?|emails?|posts?)?\s*(?:a|per|each|\/)\s*month/,
  );
  if (monthly) return Math.min(4, Math.max(1, Number(monthly[1])));
  if (/\bmonthly\b/.test(text)) return 1;
  if (/\bonce\s*(?:a|per|each)\s*week\b/.test(text)) return 4;
  const weekly = text.match(
    /(\d+)\s*x?\s*(?:issues?|emails?|posts?)?\s*(?:a|per|each|\/)\s*week/,
  );
  if (weekly) return Math.min(4, Math.max(1, Number(weekly[1]) * 4));
  return 4;
}

/**
 * The posts the month still needs, where and when: each network at its
 * rate, the short videos shared by TikTok, Reels and Shorts, a weekly
 * talking video on every network that takes one, plus newsletter issues when
 * planned. Quiet holiday dates are skipped. What the calendar holds already
 * (the strategy's examples, a month written before) fills its own place first.
 */
export function cmoMonthPositions(input: {
  channels: MarketingStrategyPlan["channels"];
  level: CmoVolumeLevel;
  start: string;
  existing: readonly Pick<
    CmoCalendarEntry,
    "date" | "time" | "channel" | "format" | "status" | "alsoOn"
  >[];
  quietDates?: ReadonlySet<string>;
}): Position[] {
  const { start, level } = input;
  const quiet = input.quietDates ?? new Set<string>();
  const quietInWeek = (week: number) => {
    const days = new Set<number>();
    for (let day = 0; day < 7; day++) {
      if (quiet.has(addDays(start, week * 7 + day))) days.add(day);
    }
    return days;
  };
  const targets = cmoMonthTargets(input.channels, level);
  const live = input.existing.filter((entry) => {
    const day = dayIndex(start, entry.date);
    return entry.status !== "skipped" && day >= 0 && day < CMO_MONTH_DAYS;
  });
  const held = (network: string, from: number, days: number) =>
    live.filter((entry) => {
      const day = dayIndex(start, entry.date);
      // A talking video's Reel on Facebook stands in for a Facebook post.
      const counts =
        bucketNetwork(entry) === network ||
        (network === "facebook" &&
          isCmoTalkingFormat(entry.channel.toLowerCase(), entry.format) &&
          Boolean(entry.alsoOn?.includes("facebook")));
      return counts && day >= from && day < from + days;
    }).length;
  const positions: UntimedPosition[] = [];
  const usedTimes = new Set<string>();
  const usedMinutesByChannelDay = new Map<string, number[]>();
  function reserve(
    channels: readonly string[],
    date: string,
    time: string,
  ): string {
    const minutes = parseClockMinutes(time);
    for (const channel of channels) {
      usedTimes.add(`${channel}:${date}:${time}`);
      if (minutes !== null) {
        const key = `${channel}:${date}`;
        const list = usedMinutesByChannelDay.get(key) ?? [];
        list.push(minutes);
        usedMinutesByChannelDay.set(key, list);
      }
    }
    return time;
  }
  for (const entry of live) {
    const channels = [entry.channel, ...(entry.alsoOn ?? [])].map(
      (name) =>
        cmoShapedVideoTarget(name.toLowerCase())?.channel ?? name.toLowerCase(),
    );
    reserve(channels, entry.date, entry.time ?? "09:00");
  }
  const pickUniqueTime = (
    channels: readonly string[],
    date: string,
    preferred: readonly string[],
  ): string => {
    const leadChannel = channels[0] ?? "social";
    const isExactFree = (time: string) =>
      channels.every((channel) => !usedTimes.has(`${channel}:${date}:${time}`));
    const isWindowFree = (baseTime: string, candidateTime: string) => {
      if (!isExactFree(candidateTime)) return false;
      const baseMin = parseClockMinutes(baseTime);
      const candMin = parseClockMinutes(candidateTime);
      if (baseMin === null || candMin === null) return true;
      return channels.every((channel) => {
        const existing = usedMinutesByChannelDay.get(`${channel}:${date}`);
        if (!existing) return true;
        return existing.every(
          (taken) =>
            Math.abs(taken - baseMin) >= 25 && Math.abs(taken - candMin) >= 25,
        );
      });
    };
    for (const baseTime of preferred) {
      const candidate = jitterPublishTime(leadChannel, date, baseTime);
      if (isWindowFree(baseTime, candidate)) {
        return reserve(channels, date, candidate);
      }
    }
    for (const baseTime of EXTRA_PUBLISH_TIMES) {
      const candidate = jitterPublishTime(leadChannel, date, baseTime);
      if (isExactFree(candidate)) return reserve(channels, date, candidate);
    }
    for (let minute = 0; minute < 24 * 60; minute++) {
      if (minute % 30 === 0) continue;
      const time = formatClockMinutes(minute);
      if (isExactFree(time)) return reserve(channels, date, time);
    }
    for (let minute = 0; minute < 24 * 60; minute++) {
      const time = formatClockMinutes(minute);
      if (isExactFree(time)) return reserve(channels, date, time);
    }
    throw new Error(
      `No free publishing time on ${date} for ${channels.join(", ")}`,
    );
  };
  const turn = new Map<string, number>();
  const nextFormat = (network: string) => {
    const turns = FORMAT_TURNS[network] ?? ["post"];
    const index = turn.get(network) ?? 0;
    turn.set(network, index + 1);
    return turns[index % turns.length]!;
  };
  for (const target of targets.networks) {
    const { network } = target;
    const times = TIMES[network] ?? ["10:00"];
    if (target.per === "day") {
      for (let day = 0; day < CMO_MONTH_DAYS; day++) {
        const date = addDays(start, day);
        if (quiet.has(date)) continue;
        const missing = target.rate - held(network, day, 1);
        for (let slot = 0; slot < missing; slot++)
          positions.push({
            date,
            preferred: times,
            channel: network,
            format: nextFormat(network),
          });
      }
      continue;
    }
    // Respect the level's underlying daily cap (e.g. X on steady/active) even
    // when an owner cadence expresses the quota per week, so every planned slot
    // passes cmoMonthAtLevel in production.
    const levelRate = CMO_NETWORK_VOLUME[level][network];
    const maxPerDay =
      level !== "all_in" && levelRate?.per === "day"
        ? levelRate.posts
        : Number.POSITIVE_INFINITY;
    for (let week = 0; week < 4; week++) {
      const missing = Math.max(0, target.rate - held(network, week * 7, 7));
      const weekStart = addDays(start, week * 7);
      const days = cappedWeekDays(
        missing,
        quietInWeek(week),
        maxPerDay,
        (day) => held(network, week * 7 + day, 1),
        { weekStart, network },
      );
      const video = WEEKLY_VIDEO[network];
      days.forEach((day, index) => {
        const date = addDays(start, week * 7 + day);
        positions.push({
          date,
          preferred: times,
          channel: network,
          format: video && index === 0 ? video : nextFormat(network),
        });
      });
    }
  }
  const shortNetworks = targets.shortNetworks;
  if (shortNetworks.length > 0 && targets.shortVideosPerWeek > 0) {
    let lead = 0;
    for (let week = 0; week < 4; week++) {
      const missing = Math.max(
        0,
        targets.shortVideosPerWeek - held("short", week * 7, 7),
      );
      const weekStart = addDays(start, week * 7);
      const days = weekDays(missing, quietInWeek(week), {
        weekStart,
        network: "short",
        heldOnDay: (day) => held("short", week * 7 + day, 1),
      });
      days.forEach((day) => {
        const network = shortNetworks[lead % shortNetworks.length]!;
        lead += 1;
        const others = shortNetworks.filter((other) => other !== network);
        const date = addDays(start, week * 7 + day);
        positions.push({
          date,
          preferred: TIMES.short!,
          channel: network,
          format: cmoShortVideoFormat(network)!,
          ...(others.length > 0 ? { alsoOn: [...others] } : {}),
        });
      });
    }
  }
  const newsletter = input.channels.find(
    (channel) => channel.channel.toLowerCase() === "newsletter",
  );
  if (newsletter) {
    const wanted = newsletterIssuesPerMonth(newsletter.cadence);
    const existingCount = held("newsletter", 0, CMO_MONTH_DAYS);
    const missing = Math.max(0, wanted - existingCount);
    const candidateWeeks = Array.from({ length: wanted }, (_, index) =>
      Math.floor((index * 4) / wanted),
    );
    const orderedWeeks = [
      ...candidateWeeks,
      ...[0, 1, 2, 3].filter((week) => !candidateWeeks.includes(week)),
    ];
    const availableWeeks = orderedWeeks.filter(
      (week) => weekDays(1, quietInWeek(week)).length > 0,
    );
    const openWeeks = availableWeeks.filter(
      (week) => held("newsletter", week * 7, 7) === 0,
    );
    const weekIndexes = (
      openWeeks.length >= missing
        ? openWeeks
        : [
            ...openWeeks,
            ...availableWeeks.filter((week) => !openWeeks.includes(week)),
          ]
    ).slice(0, missing);
    for (const week of weekIndexes) {
      const weekStart = addDays(start, week * 7);
      const days = weekDays(1, quietInWeek(week), {
        weekStart,
        network: "newsletter",
        heldOnDay: (day) => held("newsletter", week * 7 + day, 1),
      });
      if (days.length === 0) continue;
      positions.push({
        date: addDays(start, week * 7 + days[0]!),
        preferred: ["09:00"],
        channel: "newsletter",
        format: "issue",
      });
    }
  }
  return withTalkingVideos(positions, {
    channels: input.channels,
    level,
    start,
    existing: live,
  }).map(({ preferred, ...position }) => ({
    ...position,
    time: pickUniqueTime(cmoSlotNetworks(position), position.date, preferred),
  }));
}

/**
 * How many talking videos a month holds: a share of its short videos (or of
 * its lead network's posts), and never more than the plan's credits pay for
 * beside the month's other pieces.
 */
export function cmoTalkingVideoCount(input: {
  level: CmoVolumeLevel;
  /** The month's short videos, or its lead network's posts, talking ones included. */
  slots: number;
  fromShorts: boolean;
  /** Talking videos the month holds already. */
  held: number;
  /** What the whole month costs as it stands, in credits. */
  credits: number;
}): number {
  const share = Math.floor(
    input.slots /
      (input.fromShorts
        ? CMO_TALKING_EVERY_SHORT
        : CMO_TALKING_EVERY_LEAD_POST),
  );
  const affordable = Math.floor(
    Math.max(0, cmoMonthPieceBudget(input.level) - input.credits) /
      CMO_PIECE_CREDITS.talkingVideo,
  );
  return Math.max(input.held, Math.min(share, input.held + affordable));
}

/**
 * Turns short videos (or, without them, lead-network posts) into talking
 * videos, spread evenly over the month, each on its slot's own network so
 * it counts where the slot did. One a week also goes out on LinkedIn,
 * which stays slow; up to half of Facebook's posts are talking Reels in
 * place of its own; all go out on the short-video networks.
 */
function withTalkingVideos(
  positions: UntimedPosition[],
  input: {
    channels: MarketingStrategyPlan["channels"];
    level: CmoVolumeLevel;
    start: string;
    existing: readonly Pick<
      CmoCalendarEntry,
      "date" | "channel" | "format" | "alsoOn"
    >[];
  },
): UntimedPosition[] {
  const planned = input.channels.map((channel) =>
    channel.channel.toLowerCase(),
  );
  const takes = planned.filter((key) =>
    Object.keys(formatsOf(key)).includes("talking_video"),
  );
  const lead = TALKING_LEADS.find((key) => takes.includes(key));
  if (!lead) return positions;
  const month = [...positions, ...input.existing];
  const isTalking = (entry: { channel: string; format: string }) =>
    isCmoTalkingFormat(entry.channel.toLowerCase(), entry.format);
  const fromShorts = month.some((entry) =>
    isCmoShortVideoFormat(entry.channel.toLowerCase(), entry.format),
  );
  const isSlot = (entry: { channel: string; format: string }) => {
    const channel = entry.channel.toLowerCase();
    return fromShorts
      ? isCmoShortVideoFormat(channel, entry.format)
      : channel === lead && !isTalking(entry);
  };
  const talking = input.existing.filter(isTalking);
  const open = positions.flatMap((position, index) =>
    isSlot(position) ? [index] : [],
  );
  const total = cmoTalkingVideoCount({
    level: input.level,
    slots: open.length + input.existing.filter(isSlot).length + talking.length,
    fromShorts,
    held: talking.length,
    credits: month.reduce(
      (sum, entry) => sum + cmoPieceCredits(entry.channel, entry.format),
      0,
    ),
  });
  const left = Math.min(open.length, total - talking.length);
  const weekOf = (date: string) => Math.floor(dayIndex(input.start, date) / 7);
  const widelyShared = new Set(
    talking
      .filter((entry) => {
        const reaches = cmoSlotNetworks(entry);
        return takes.every(
          (key) => key === "facebook" || reaches.includes(key),
        );
      })
      .map((entry) => weekOf(entry.date)),
  );
  for (let turn = 0; turn < left; turn++) {
    const at = open[Math.floor(((turn + 0.5) * open.length) / left)]!;
    const position = positions[at]!;
    const week = weekOf(position.date);
    const everywhere = !widelyShared.has(week);
    if (everywhere) widelyShared.add(week);
    const channel = position.channel.toLowerCase();
    const networks = everywhere
      ? takes.filter((key) => key !== "facebook")
      : cmoSlotNetworks(position).filter((key) => takes.includes(key));
    const alsoOn = networks.filter((key) => key !== channel);
    const { alsoOn: _, ...rest } = position;
    positions[at] = {
      ...rest,
      channel,
      format: "talking_video",
      ...(alsoOn.length > 0 ? { alsoOn } : {}),
    };
  }
  return takes.includes("facebook")
    ? onFacebookToo(positions, input.start, input.existing)
    : positions;
}

/** Facebook's own formats, the first given up for a talking video's Reel. */
const FACEBOOK_GIVES_UP = ["link", "reel", "post"];

/** At most this share of Facebook's posts in a month are talking Reels. */
export const CMO_FACEBOOK_TALKING_SHARE = 0.5;

/**
 * Sends talking videos out on Facebook as Reels too, each in place of one of
 * Facebook's own posts that week, so Facebook keeps its pace: a link post or
 * its weekly Reel first, a picture post only when none is left. At most half
 * of Facebook's month is talking Reels (owner, 2026-11-25), spread evenly;
 * the others stay on the short-video networks.
 */
function onFacebookToo(
  positions: UntimedPosition[],
  start: string,
  existing: readonly Pick<CmoCalendarEntry, "channel" | "format" | "alsoOn">[],
): UntimedPosition[] {
  const weekOf = (date: string) => Math.floor(dayIndex(start, date) / 7);
  const onFacebook = (entry: { format: string; alsoOn?: string[] }) =>
    entry.format === "talking_video" &&
    Boolean(entry.alsoOn?.includes("facebook"));
  const facebookPosts =
    positions.filter((position) => position.channel === "facebook").length +
    existing.filter(
      (entry) =>
        entry.channel.toLowerCase() === "facebook" || onFacebook(entry),
    ).length;
  const room =
    Math.floor(facebookPosts * CMO_FACEBOOK_TALKING_SHARE) -
    existing.filter(onFacebook).length;
  const talking = positions
    .flatMap((position, at) =>
      position.format === "talking_video" &&
      position.channel !== "facebook" &&
      !onFacebook(position)
        ? [at]
        : [],
    )
    .sort((a, b) => positions[a]!.date.localeCompare(positions[b]!.date));
  const count = Math.min(Math.max(0, room), talking.length);
  const chosen = Array.from(
    { length: count },
    (_, turn) => talking[Math.floor(((turn + 0.5) * talking.length) / count)]!,
  );
  const given = new Set<number>();
  const order = (format: string) => {
    const rank = FACEBOOK_GIVES_UP.indexOf(format);
    return rank < 0 ? FACEBOOK_GIVES_UP.length : rank;
  };
  for (const index of chosen) {
    const position = positions[index]!;
    const week = weekOf(position.date);
    const own = positions
      .map((other, at) => ({ other, at }))
      .filter(
        ({ other, at }) =>
          !given.has(at) &&
          other.channel === "facebook" &&
          other.format !== "talking_video" &&
          weekOf(other.date) === week,
      )
      .sort(
        (a, b) =>
          order(a.other.format) - order(b.other.format) ||
          Math.abs(dayIndex(position.date, a.other.date)) -
            Math.abs(dayIndex(position.date, b.other.date)),
      )[0];
    if (!own) continue;
    given.add(own.at);
    positions[index] = {
      ...position,
      alsoOn: [...(position.alsoOn ?? []), "facebook"],
    };
  }
  return positions.filter((_, at) => !given.has(at));
}

/** A Core-written entry's id: its network, day and place in the day. */
function slotId(position: Position, taken: Set<string>): string {
  const base = `m-${position.channel}-${position.date.replaceAll("-", "")}`;
  for (let n = 1; ; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
}

/**
 * Distributes pillar inventory across `ordered` slots so every format bucket
 * receives the proportional pillar mix without locking into periodic format
 * phase, while avoiding back-to-back repeats within a format or channel and
 * spreading every pillar evenly across the month's weeks.
 */
export function spreadByFormat(
  ordered: readonly { format: string }[],
  inventory: readonly string[],
  existingByFormat?: ReadonlyMap<string, ReadonlyMap<string, number>>,
): string[] {
  if (ordered.length === 0 || inventory.length === 0) return [];
  const totalQuota = new Map<string, number>();
  const remaining = new Map<string, number>();
  const names: string[] = [];
  for (const name of inventory) {
    if (!totalQuota.has(name)) names.push(name);
    totalQuota.set(name, (totalQuota.get(name) ?? 0) + 1);
    remaining.set(name, (remaining.get(name) ?? 0) + 1);
  }
  const existingCountsByName = new Map<string, number>();
  let existingGrandTotal = 0;
  if (existingByFormat) {
    for (const counts of existingByFormat.values()) {
      for (const [name, count] of counts) {
        existingCountsByName.set(
          name,
          (existingCountsByName.get(name) ?? 0) + count,
        );
        existingGrandTotal += count;
      }
    }
  }
  const grandTotal = inventory.length + existingGrandTotal;

  interface FormatRow {
    size: number;
    assigned: number;
    used: Map<string, number>;
    last: string | null;
  }
  const rows = new Map<string, FormatRow>();
  for (const slot of ordered) {
    const key = slot.format.toLowerCase();
    const row = rows.get(key);
    if (row) {
      row.size += 1;
    } else {
      const existing = existingByFormat?.get(key);
      const used = new Map<string, number>();
      let existingSize = 0;
      if (existing) {
        for (const [name, count] of existing) {
          used.set(name, count);
          existingSize += count;
        }
      }
      rows.set(key, {
        size: existingSize + 1,
        assigned: existingSize,
        used,
        last: null,
      });
    }
  }

  const assigned: string[] = [];
  let prevChannelPillar: string | null = null;
  const channelUsed = new Map<string, number>();

  for (let index = 0; index < ordered.length; index += 1) {
    const slot = ordered[index]!;
    const row = rows.get(slot.format.toLowerCase())!;
    const formatStep = row.assigned + 1;
    const channelStep = index + 1;
    let bestName: string | null = null;
    let bestScore = -Infinity;

    for (const name of names) {
      const left = remaining.get(name) ?? 0;
      if (left <= 0) continue;
      const count = totalQuota.get(name) ?? 0;
      const share =
        (count + (existingCountsByName.get(name) ?? 0)) /
        Math.max(1, grandTotal);
      // Format-local deficit at current progress (converges to row.size * share - used at end)
      // plus channel-wide progress deficit so every pillar spreads evenly across weeks.
      const formatDeficit =
        formatStep * share -
        (row.used.get(name) ?? 0) +
        (row.size * share - (row.used.get(name) ?? 0)) * 0.15;
      const channelDeficit =
        channelStep * (count / inventory.length) - (channelUsed.get(name) ?? 0);
      const formatRepeatPenalty = row.last === name ? 0.5 : 0;
      const channelRepeatPenalty = prevChannelPillar === name ? 0.25 : 0;
      const score =
        formatDeficit +
        channelDeficit * 0.65 -
        formatRepeatPenalty -
        channelRepeatPenalty;
      if (score > bestScore) {
        bestScore = score;
        bestName = name;
      }
    }

    const picked = bestName ?? names[0]!;
    assigned.push(picked);
    remaining.set(picked, Math.max(0, (remaining.get(picked) ?? 0) - 1));
    channelUsed.set(picked, (channelUsed.get(picked) ?? 0) + 1);
    row.used.set(picked, (row.used.get(picked) ?? 0) + 1);
    row.assigned += 1;
    row.last = picked;
    prevChannelPillar = picked;
  }

  return assigned;
}

function counted<T extends string>(
  entries: readonly Pick<CmoCalendarEntry, "pillar" | "approach">[],
  key: (entry: Pick<CmoCalendarEntry, "pillar" | "approach">) => T | undefined,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const value = key(entry);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/** Minimum days between two posts using the same customer proof across all channels. */
export const CMO_PROOF_CROSS_CHANNEL_COOLDOWN_DAYS = 7;

const MAX_PROOF_FACT_USES = 2;

const FALLBACK_PRODUCT_ANGLES = [
  "walkthrough",
  "receipt",
  "founder_pov",
  "teardown",
] as const satisfies readonly NonNullable<CmoMonthSlot["angle"]>[];

function isoDayNumber(isoDate: string): number {
  const parsed = Date.parse(`${isoDate}T00:00:00Z`);
  return Number.isFinite(parsed) ? Math.round(parsed / 86_400_000) : 0;
}

const PROOF_GENERIC_TOKENS = new Set([
  "nft",
  "nfts",
  "mint",
  "minted",
  "minting",
  "drop",
  "sale",
  "sold",
  "launch",
  "launched",
  "collection",
  "collections",
  "project",
  "projects",
  "platform",
  "studio",
  "using",
  "built",
  "made",
  "customers",
  "customer",
  "users",
  "buyers",
  "team",
  "teams",
  "time",
  "event",
  "vip",
]);

function normalizeProofNumbers(text: string): string {
  return text.replace(/(\d),(\d{3})\b/g, "$1$2");
}

function proofTokens(text: string): Set<string> {
  const tokens = seedTokens(normalizeProofNumbers(text));
  for (const word of PROOF_GENERIC_TOKENS) tokens.delete(word);
  return tokens;
}

function proofProperNouns(text: string): Set<string> {
  const out = new Set<string>();
  const matches = normalizeProofNumbers(text).matchAll(
    /\b([A-Z][a-zA-Z0-9.]{2,})\b/g,
  );
  for (const match of matches) {
    const raw = match[1]!;
    const lower = raw.toLowerCase();
    if (SEED_STOP_WORDS.has(lower) || PROOF_GENERIC_TOKENS.has(lower)) continue;
    // Skip plain sentence-initial words unless they are camelCase/all-caps or
    // part of a multi-word capitalized phrase.
    const idx = match.index ?? 0;
    const isSentenceStart =
      idx === 0 || /[.!?]\s+$/.test(text.slice(Math.max(0, idx - 4), idx));
    const hasInnerCap = /[a-z][A-Z]/.test(raw) || /^[A-Z]{2,}$/.test(raw);
    const followedByCap = /^\s+[A-Z][a-zA-Z0-9.]{2,}/.test(
      text.slice(idx + raw.length),
    );
    if (!isSentenceStart || hasInnerCap || followedByCap) {
      out.add(lower);
    }
  }
  return out;
}

/**
 * Computes corpus-common tokens that appear in >=50% of >=3 proof items AND
 * bridge across items with distinct tokens (typically the brand's own name or
 * blockchain/category name like "cardano" or "nmkr") so distinct customers
 * never collide on shared brand boilerplate, while 3 copies of the exact same
 * customer story never erase that customer's own name.
 */
export function proofCorpusCommonTokens(
  texts: readonly string[],
): ReadonlySet<string> {
  if (texts.length < 3) return new Set();
  const tokenized = texts.map((text) => proofTokens(text));
  const freq = new Map<string, number>();
  for (const tokens of tokenized) {
    for (const token of tokens) {
      freq.set(token, (freq.get(token) ?? 0) + 1);
    }
  }
  const threshold = Math.ceil(texts.length * 0.5);
  const common = new Set<string>();
  for (const [token, count] of freq) {
    if (count < threshold) continue;
    // Only treat `token` as shared boilerplate if at least two items containing
    // it carry non-overlapping remaining tokens (different customers/stories).
    const others = tokenized
      .filter((set) => set.has(token))
      .map(
        (set) =>
          new Set(
            [...set].filter(
              (t) => t !== token && (freq.get(t) ?? 0) < threshold,
            ),
          ),
      );
    let bridgesDistinct = false;
    for (let i = 0; i < others.length && !bridgesDistinct; i += 1) {
      if (others[i]!.size === 0) continue;
      for (let j = i + 1; j < others.length; j += 1) {
        if (others[j]!.size === 0) continue;
        if (seedTokenSimilarity(others[i]!, others[j]!) === 0) {
          bridgesDistinct = true;
          break;
        }
      }
    }
    if (bridgesDistinct) common.add(token);
  }
  return common;
}

/**
 * Whether two proof bullets or stories describe the same customer case study.
 * Strips brand/category boilerplate tokens and distinguishes different named
 * customers (e.g. "Clay Nation" vs "SpaceBudz" on the same platform).
 */
export function isSameCustomerProof(
  a: string,
  b: string,
  corpusCommon: ReadonlySet<string> = new Set(),
): boolean {
  const cleanA = a.trim();
  const cleanB = b.trim();
  if (!cleanA || !cleanB) return false;
  if (cleanA.toLowerCase() === cleanB.toLowerCase()) return true;

  const filterCommon = (set: Set<string>): Set<string> => {
    const out = new Set<string>();
    for (const t of set) {
      if (!corpusCommon.has(t)) out.add(t);
    }
    return out;
  };

  const nounsA = filterCommon(proofProperNouns(cleanA));
  const nounsB = filterCommon(proofProperNouns(cleanB));
  let sharedNouns = 0;
  for (const n of nounsA) {
    if (nounsB.has(n)) sharedNouns += 1;
  }
  // Two or more shared distinctive proper nouns (e.g. "martin" + "lawrence")
  // identifies the same case study even when heavily paraphrased.
  if (sharedNouns >= 2) return true;
  // Both name distinct non-overlapping entities (e.g. "Clay Nation" vs "SpaceBudz")
  // -> never collapse or flag as the same customer story.
  if (nounsA.size > 0 && nounsB.size > 0 && sharedNouns === 0) return false;

  const toksA = filterCommon(proofTokens(cleanA));
  const toksB = filterCommon(proofTokens(cleanB));
  if (toksA.size < 2 || toksB.size < 2) return false;
  const sim = seedTokenSimilarity(toksA, toksB);
  return sharedNouns >= 1 ? sim >= 0.45 : sim >= 0.6;
}

/**
 * Collapses near-duplicate customer proof bullets (e.g. two rewordings of the
 * same case study) into one proof family so scarce case studies never receive
 * 4+ slots in a single week.
 */
function deduplicateProofFacts(proof: readonly string[]): string[] {
  const trimmedList = proof.map((raw) => raw.trim()).filter(Boolean);
  const corpusCommon = proofCorpusCommonTokens(trimmedList);
  const families: string[] = [];
  for (const trimmed of trimmedList) {
    const matchIdx = families.findIndex((existing) =>
      isSameCustomerProof(existing, trimmed, corpusCommon),
    );
    if (matchIdx >= 0) {
      if (trimmed.length > families[matchIdx]!.length) {
        families[matchIdx] = trimmed;
      }
      continue;
    }
    families.push(trimmed);
  }
  return families;
}

/**
 * The posts Core still writes for a month, each with its pillar, approach
 * and funnel step. Per network the pillars and approaches follow the
 * strategy's shares, counting what the calendar already holds, so every
 * network's month holds them and so does the whole.
 */
export function cmoPlanMonthSlots(input: {
  plan: Pick<
    MarketingStrategyPlan,
    "channels" | "pillars" | "mix" | "calendar"
  > &
    Partial<Pick<MarketingStrategyPlan, "campaigns" | "weeks" | "start">>;
  level: CmoVolumeLevel;
  start: string;
  /** Material per pillar, handed out in turn: research items, then facts. */
  seeds?: ReadonlyMap<string, readonly string[]>;
  /**
   * Deep month-wide industry pool: when present, every industry-focused post
   * receives a distinct angle across Days 1-28 with per-channel, bucket, and
   * semantic deduplication instead of modulo-recycling pillar seeds.
   */
  industryPool?: readonly CmoIndustryAngleSeed[];
  /** Proof for social-proof posts, in turn. */
  proof?: readonly string[];
  /** Brand Brain voice profile used to weight editorial angles safely to brand tone. */
  voice?: CmoVoiceProfileInput | null;
  /** Live Trend Radar winning formats dynamically bound to ~18% of eligible slots. */
  trendFormats?: readonly CmoTrendSlotFormat[];
}): CmoMonthSlot[] {
  const { plan } = input;
  const live = plan.calendar.filter((entry) => entry.status !== "skipped");
  const quietDates = cmoQuietDates(plan, input.start);
  const positions = cmoMonthPositions({
    channels: plan.channels,
    level: input.level,
    start: input.start,
    existing: live,
    quietDates,
  });
  const campaigns = plan.campaigns ?? [];
  const campaignAssigned = new Map<string, number>();
  for (const entry of live) {
    if (entry.campaignId) {
      campaignAssigned.set(
        entry.campaignId,
        (campaignAssigned.get(entry.campaignId) ?? 0) + 1,
      );
    }
  }
  const campaignMeta = campaigns.map((campaign, index) => ({
    campaign,
    index,
    required: Math.max(1, campaign.assets?.length ?? 0),
    spanDays: Math.max(1, dayIndex(campaign.start, campaign.end) + 1),
  }));
  const campaignFor = (position: Position): string | undefined => {
    if (campaignMeta.length === 0) return undefined;
    const networks = cmoSlotNetworks(position).map((net) => net.toLowerCase());
    const eligible = campaignMeta.filter(
      ({ campaign }) =>
        position.date >= campaign.start &&
        position.date <= campaign.end &&
        (campaign.channels.length === 0 ||
          campaign.channels.some((channel) =>
            networks.includes(channel.toLowerCase()),
          )),
    );
    if (eligible.length === 0) return undefined;
    eligible.sort((a, b) => {
      const aAssigned = campaignAssigned.get(a.campaign.id) ?? 0;
      const bAssigned = campaignAssigned.get(b.campaign.id) ?? 0;
      const aNeeds = aAssigned < a.required ? 0 : 1;
      const bNeeds = bAssigned < b.required ? 0 : 1;
      return (
        aNeeds - bNeeds ||
        a.spanDays - b.spanDays ||
        aAssigned - bAssigned ||
        a.index - b.index
      );
    });
    const chosen = eligible[0]!.campaign.id;
    campaignAssigned.set(chosen, (campaignAssigned.get(chosen) ?? 0) + 1);
    return chosen;
  };
  const pillarWeights = new Map(
    plan.pillars.map((pillar) => [pillar.name, pillar.share]),
  );
  const mix = plan.mix.length
    ? plan.mix
    : [{ approach: "educational" as Approach, share: 100 }];
  const mixWeights = new Map<string, number>(
    mix.map((part) => [part.approach, part.share]),
  );
  const taken = new Set(plan.calendar.map((entry) => entry.id));
  const byNetwork = new Map<string, Position[]>();
  for (const position of positions)
    byNetwork.set(position.channel, [
      ...(byNetwork.get(position.channel) ?? []),
      position,
    ]);
  const slots: CmoMonthSlot[] = [];
  const seedTurn = new Map<string, number>();
  const industryDistributor =
    input.industryPool && input.industryPool.length > 0
      ? createCmoIndustrySeedDistributor(input.industryPool, input.start, live)
      : null;
  const voiceProfile = classifyCmoVoiceProfile(input.voice);

  for (const [network, own] of byNetwork) {
    const ordered = own.toSorted(
      (a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time),
    );
    const already = live.filter(
      (entry) => entry.channel.toLowerCase() === network,
    );
    const pillarOf = (entry: Pick<CmoCalendarEntry, "pillar">) =>
      plan.pillars.find(
        (pillar) =>
          entry.pillar &&
          pillar.name.trim().toLowerCase() ===
            entry.pillar.trim().toLowerCase(),
      )?.name;
    const pillarInventory = cmoSpread(
      cmoQuota(
        pillarWeights,
        ordered.length,
        counted(already, (entry) => pillarOf(entry)),
      ),
    );
    const existingByFormat = new Map<string, Map<string, number>>();
    for (const entry of already) {
      const name = pillarOf(entry);
      if (!name) continue;
      const fmtKey = entry.format.toLowerCase();
      const map = existingByFormat.get(fmtKey) ?? new Map<string, number>();
      map.set(name, (map.get(name) ?? 0) + 1);
      existingByFormat.set(fmtKey, map);
    }
    const pillars = spreadByFormat(ordered, pillarInventory, existingByFormat);
    const approaches = cmoSpread(
      cmoQuota(
        mixWeights,
        ordered.length,
        counted(already, (entry) => entry.approach),
      ),
    ) as Approach[];
    // Each approach's steps and editorial angles spread on their own, so every
    // network keeps a natural rhythm across contrarian, teardown, receipt, etc.
    const stageTurns = new Map<Approach, Stage[]>();
    const angleTurns = new Map<Approach, TimelessAngle[]>();
    const approachCount = new Map<Approach, number>();
    for (const approach of approaches)
      approachCount.set(approach, (approachCount.get(approach) ?? 0) + 1);
    for (const [approach, count] of approachCount) {
      stageTurns.set(
        approach,
        cmoSpread(
          cmoQuota(
            new Map(
              Object.entries(STAGE_WEIGHTS[approach] ?? { awareness: 1 }),
            ),
            count,
          ),
        ) as Stage[],
      );
      angleTurns.set(
        approach,
        cmoSpread(
          cmoQuota(
            new Map(
              Object.entries(angleWeightsFor(approach, network, voiceProfile)),
            ),
            count,
          ),
        ) as TimelessAngle[],
      );
    }
    ordered.forEach((position, index) => {
      const approach = approaches[index] ?? mix[0]!.approach;
      const stage = stageTurns.get(approach)?.shift() ?? "awareness";
      const angle: CmoPostAngle =
        angleTurns.get(approach)?.shift() ?? "teardown";
      const pillar = pillars[index] ?? plan.pillars[0]?.name ?? "";
      const pillarSeeds = input.seeds?.get(pillar) ?? [];
      let seed: string | undefined;
      let seedId: string | undefined;
      if (industryDistributor) {
        if (CMO_INDUSTRY_APPROACHES.has(approach)) {
          const picked = industryDistributor.pick({
            channel: network,
            date: position.date,
            pillar,
          });
          seed = picked?.seed ?? undefined;
          seedId = picked?.id ?? undefined;
        }
      } else if (pillarSeeds.length > 0) {
        const turn = seedTurn.get(pillar) ?? 0;
        seed = pillarSeeds[turn % pillarSeeds.length];
        seedId = cmoSeedItemId(seed) ?? undefined;
        seedTurn.set(pillar, turn + 1);
      }
      const campaignId = campaignFor(position);
      slots.push({
        ...position,
        id: slotId(position, taken),
        pillar,
        approach,
        stage,
        angle,
        ...(campaignId ? { campaignId } : {}),
        ...(seedId ? { seedId } : {}),
        ...(seed ? { seed } : {}),
      });
    });
  }
  if (input.proof) {
    const reserved = slots
      .filter((slot) => slot.approach === "social-proof")
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.time.localeCompare(b.time) ||
          a.id.localeCompare(b.id),
      );
    const facts = deduplicateProofFacts(input.proof);
    const corpusCommon = proofCorpusCommonTokens(facts);
    const factUses = facts.map(() => 0);
    const factDays: number[][] = facts.map(() => []);
    const existingProof = live.filter(
      (entry) => entry.approach === "social-proof",
    );
    for (const entry of existingProof) {
      const storyText = entry.story?.trim() || "";
      const fallbackText = [entry.title, entry.brief ?? ""].join(" ");
      let matchedIdx = storyText
        ? facts.findIndex((fact) =>
            isSameCustomerProof(fact, storyText, corpusCommon),
          )
        : -1;
      if (matchedIdx < 0) {
        matchedIdx = facts.findIndex((fact) =>
          isSameCustomerProof(fact, fallbackText, corpusCommon),
        );
      }
      if (matchedIdx >= 0) {
        factUses[matchedIdx] = (factUses[matchedIdx] ?? 0) + 1;
        factDays[matchedIdx]!.push(isoDayNumber(entry.date));
      }
    }
    const remainingBudget = factUses.reduce(
      (sum, uses) => sum + Math.max(0, MAX_PROOF_FACT_USES - uses),
      0,
    );
    const available = Math.min(
      reserved.length,
      Math.max(
        0,
        Math.min(
          remainingBudget,
          facts.length * MAX_PROOF_FACT_USES - existingProof.length,
        ),
      ),
    );
    const spread = cmoSpread(
      new Map([
        ["story", available],
        ["demo", reserved.length - available],
      ]),
    );
    let nextFactCursor = existingProof.length;
    let fallbackAngleCursor = 0;
    let deferredStories = 0;
    reserved.forEach((slot, index) => {
      const day = isoDayNumber(slot.date);
      const wantsStory = spread[index] === "story" || deferredStories > 0;
      let pickedIdx = -1;
      if (wantsStory && facts.length > 0) {
        let bestUses = Number.POSITIVE_INFINITY;
        for (let offset = 0; offset < facts.length; offset += 1) {
          const candidateIdx = (nextFactCursor + offset) % facts.length;
          const uses = factUses[candidateIdx] ?? 0;
          if (uses >= MAX_PROOF_FACT_USES) continue;
          const priorDays = factDays[candidateIdx] ?? [];
          if (
            priorDays.some(
              (prior) =>
                Math.abs(day - prior) < CMO_PROOF_CROSS_CHANNEL_COOLDOWN_DAYS,
            )
          ) {
            continue;
          }
          if (uses < bestUses) {
            bestUses = uses;
            pickedIdx = candidateIdx;
          }
        }
      }
      if (pickedIdx >= 0) {
        if (spread[index] !== "story" && deferredStories > 0) {
          deferredStories -= 1;
        }
        slot.seed = facts[pickedIdx];
        factUses[pickedIdx] = (factUses[pickedIdx] ?? 0) + 1;
        factDays[pickedIdx]!.push(day);
        nextFactCursor = (pickedIdx + 1) % facts.length;
        delete slot.seedId;
      } else {
        if (spread[index] === "story") {
          deferredStories += 1;
        }
        slot.approach = "product-led";
        slot.angle =
          FALLBACK_PRODUCT_ANGLES[
            fallbackAngleCursor++ % FALLBACK_PRODUCT_ANGLES.length
          ];
      }
    });
  }
  const staged = withEveryStage(slots);
  return input.trendFormats && input.trendFormats.length > 0
    ? applyLiveTrendAngles(staged, input.trendFormats)
    : staged;
}

/**
 * A month whose mix has no promotional or social-proof approach would ask
 * nobody to buy: a few posts per network move to the steps nobody serves,
 * the last of each network's posts, so every step has posts.
 */
function withEveryStage(slots: CmoMonthSlot[]): CmoMonthSlot[] {
  const stages: Stage[] = ["awareness", "interest", "desire", "action"];
  const missing = stages.filter(
    (stage) => !slots.some((slot) => slot.stage === stage),
  );
  if (missing.length === 0 || slots.length < stages.length) return slots;
  const networks = [...new Set(slots.map((slot) => slot.channel))];
  for (const network of networks) {
    const own = slots.filter((slot) => slot.channel === network);
    const each = Math.max(1, Math.floor(own.length / 10));
    let at = own.length - 1;
    for (const stage of missing)
      for (let n = 0; n < each && at >= 0; n++, at--) own[at]!.stage = stage;
  }
  return slots;
}

/**
 * The month's slots in chunks one model call writes: one network's week,
 * at most `size` posts, so a chunk keeps one voice and one season and the
 * chunks run side by side.
 */
export function cmoMonthChunks(
  slots: readonly CmoMonthSlot[],
  start: string,
  size: number,
): CmoMonthSlot[][] {
  const groups = new Map<string, CmoMonthSlot[]>();
  for (const slot of slots) {
    const week = Math.floor(dayIndex(start, slot.date) / 7);
    const key = `${slot.channel}:${week}`;
    groups.set(key, [...(groups.get(key) ?? []), slot]);
  }
  return [...groups.values()].flatMap((group) => {
    const parts = Math.ceil(group.length / size);
    const per = Math.ceil(group.length / parts);
    return Array.from({ length: parts }, (_, part) =>
      group.slice(part * per, (part + 1) * per),
    );
  });
}

/** The networks a short video's entry reaches, for counting. */
export function cmoSlotNetworks(
  slot: Pick<CmoMonthSlot, "channel" | "format" | "alsoOn">,
): string[] {
  return isCmoShortVideoFormat(slot.channel, slot.format) ||
    isCmoTalkingFormat(slot.channel, slot.format)
    ? [slot.channel, ...(slot.alsoOn ?? [])]
    : [slot.channel];
}
