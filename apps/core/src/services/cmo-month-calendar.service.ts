import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type BrandBrain,
  type CmoCalendarEntry,
  type CmoMonthWriter,
  cmoCalendarEntrySchema,
  cmoUsesEditorialCraft,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  normalizeCmoChannelKey,
  resolveCmoChannelTier,
} from "@sokosumi/soko-bot";
import {
  type CmoVolumeLevel,
  cmoMonthFloor,
  cmoVolumeLevelForTier,
  extractCmoResearchIds,
  stripCmoInternalIds,
} from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { generateText, Output } from "ai";
import { z } from "zod";
import { jsonInput } from "@/helpers/prisma-json";
import { toLocalDateKey } from "@/helpers/task-schedule";
import { rethrowAiGatewayFailure } from "@/lib/ai-gateway-budget";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { isEvalCusoProject } from "@/lib/evals/eval-guard";
import {
  createCoreLogger,
  emitCoreError,
  emitCoreWarning,
  runAsBackgroundWork,
} from "@/lib/evlog";
import { findRepeats } from "@/lib/repeats";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { gatewayCallUsage, gatewayCostUsd } from "@/lib/soko-bot/gateway-cost";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import {
  compactBrandBrain,
  getBrandBrain,
  parseBrandBrain,
} from "@/services/brand-brain.service";
import { cmoPaidFor } from "@/services/cmo-billing.service";
import type { Cuso } from "@/services/cmo-cuso.service";
import {
  type CmoIndustryResearch,
  cmoIndustryBalancedSlice,
  cmoIndustryLine,
  readCmoIndustry,
} from "@/services/cmo-industry.service";
import {
  CMO_INDUSTRY_APPROACHES,
  CMO_MONTH_DAYS,
  type CmoIndustryAngleSeed,
  type CmoMonthSlot,
  cmoMonthChunks,
  cmoPlanMonthSlots,
  cmoQuietDayShortfall,
  cmoSeedItemId,
  cmoSlotNetworks,
  createCmoIndustrySeedDistributor,
} from "@/services/cmo-month-slots";
import {
  cmoPointFacts,
  cmoSpreadPoints,
  mixProblems,
  pillarProblems,
} from "@/services/cmo-plan-review.service";
import {
  type AssignedCmoStory,
  assignStoryBankToSlots,
  filterRejectedCmoIndustryItems,
  findRejectedCmoIndustryIds,
  formatChunkStoryThemes,
  gatherCmoStoryBankExternalSources,
  type PersistedSlotAssignment,
  persistCmoStoryBank,
  resolveCmoStoryBank,
} from "@/services/cmo-story-bank.service";
import { buildMonthSlotTrendFormats } from "@/services/cmo-trend-packet.service";
import {
  parseMarketingPlan,
  planMarketingStrategyPosts,
  planTimeZone,
} from "@/services/marketing-strategy.service";
import { recordSokoBotCheckUsage } from "@/services/soko-bot-billing.service";

/**
 * Core writes a cmo-v22 month's calendar once the owner has paid (owner,
 * 2026-11-25): the strategy before payment is the plan and a few example
 * posts, and after it every post of the month is planned here, sized to the
 * plan bought. Core decides each post's day, network, format, pillar,
 * approach and funnel step (`cmo-month-slots.ts`), so the pillars and the
 * mix hold by construction; the strong model writes what each post says,
 * one network's week a call, every call at once. The examples stay as they
 * are. Production then makes the posts as for any approved month.
 */

/** Primary month-calendar model (owner, 2026-12-09: DeepSeek V4.1 Flash). */
export const CMO_MONTH_CALENDAR_MODEL = "deepseek/deepseek-v4.1-flash";
/** Supporting/syndicated channel model (unified on DeepSeek V4.1 Flash). */
export const CMO_MONTH_CALENDAR_SUPPORTING_MODEL =
  "deepseek/deepseek-v4.1-flash";
const PRICE = { input: 0.3 / 1e6, output: 1.2 / 1e6 };
const SUPPORTING_PRICE = { input: 0.3 / 1e6, output: 1.2 / 1e6 };
/** Posts one call writes: a network's week, two calls for X at the top plan. */
const SLOTS_PER_CHUNK = 24;
/** Calls at once; the rest queue behind them. */
const CONCURRENT_CHUNKS = 16;
const MODEL_TIMEOUT_MS = 90_000;
/**
 * Soft wall-clock budget inside a 300s Vercel serverless invocation so a large
 * six-channel all-in month persists written entries instead of timing out at 300s.
 */
export const CMO_MONTH_CALENDAR_DEADLINE_MS = 210_000;
const MIN_CHUNK_REMAINING_MS = 15_000;
/** Tries a chunk gets within one write. */
const CHUNK_TRIES = 2;
/** Rounds that rewrite the posts that repeat another post. */
const REPAIR_ROUNDS = 2;
/** A claim may carry this many posts of a month (the strategy skill's rule). */
const MAX_CLAIM_POSTS = 3;
/** A write that has not ended after this long crashed, and is tried again. */
export const CMO_MONTH_CALENDAR_STALE_MS = 15 * 60_000;
/** Writes that may end short before Core waits between tries and says so. */
export const CMO_MONTH_CALENDAR_ATTEMPTS = 3;
/** How long Core waits after its tries ran out, before the next. */
export const CMO_MONTH_CALENDAR_RETRY_MS = 3 * 60 * 60_000;
/**
 * Writes after which Core stops: the quick tries, then a day of tries every
 * three hours. Every write is a round of strong-model calls, so a month that
 * cannot be written must not cost them forever; the error says it stopped.
 */
export const CMO_MONTH_CALENDAR_MAX_ATTEMPTS = CMO_MONTH_CALENDAR_ATTEMPTS + 8;

const DAY_MS = 86_400_000;

export const cmoMonthWrittenSchema = z.object({
  posts: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      brief: z.string(),
      why: z.string(),
      claim: z.string(),
      story: z.string().nullable(),
      sourceIds: z.array(z.string()),
    }),
  ),
});
const writtenSchema = cmoMonthWrittenSchema;
type Written = Omit<
  z.infer<typeof writtenSchema>["posts"][number],
  "sourceIds"
> & {
  sourceIds?: string[];
};

const DASH = /\s*[—–]\s*/g;
const clean = (text: string, max: number) =>
  text.replace(DASH, ", ").replace(/\s+/g, " ").trim().slice(0, max);

/** The month's first day: the examples' first day, never before tomorrow. */
export function cmoMonthStart(
  plan: Pick<MarketingStrategyPlan, "calendar">,
  now: Date,
): string {
  const tomorrow = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
  const first = plan.calendar
    .filter((entry) => entry.status !== "skipped")
    .map((entry) => entry.date)
    .sort()[0];
  return first && first > tomorrow ? first : tomorrow;
}

/**
 * What each pillar's posts build on, in turn: the research items its why
 * names (cmo-v21 pillars rest on them), else the items of the research
 * topic it is named after, else none.
 */
export function cmoPillarSeeds(
  plan: Pick<MarketingStrategyPlan, "pillars">,
  research: Pick<CmoIndustryResearch, "items" | "topics"> | null,
): Map<string, string[]> {
  const seeds = new Map<string, string[]>();
  if (!research) return seeds;
  const items = new Map(research.items.map((item) => [item.id, item]));
  for (const pillar of plan.pillars) {
    const named = [...(pillar.why ?? "").matchAll(/\bi\d+\b/g)].map(
      (match) => match[0],
    );
    const topic = research.topics.find(
      (item) =>
        item.name.trim().toLowerCase() === pillar.name.trim().toLowerCase(),
    );
    const ids = named.length > 0 ? named : (topic?.itemIds ?? []);
    const lines = ids.flatMap((id) => {
      const item = items.get(id);
      return item ? [`${item.id}: ${item.point}`] : [];
    });
    if (lines.length > 0) seeds.set(pillar.name, lines);
  }
  return seeds;
}

const PILLAR_MATCH_STOP_WORDS = new Set([
  "with",
  "from",
  "that",
  "this",
  "your",
  "their",
  "they",
  "have",
  "were",
  "will",
  "about",
  "into",
  "over",
  "more",
  "most",
  "than",
  "what",
  "when",
  "where",
  "which",
  "while",
  "also",
  "only",
  "just",
  "some",
  "each",
  "every",
  "very",
  "much",
  "many",
  "such",
  "been",
  "being",
  "does",
  "done",
  "help",
  "helps",
  "buyer",
  "buyers",
  "customer",
  "customers",
  "teach",
  "teaches",
  "show",
  "shows",
  "make",
  "makes",
  "build",
  "builds",
  "work",
  "works",
  "post",
  "posts",
  "content",
  "real",
  "good",
  "best",
  "better",
  "right",
  "eine",
  "einer",
  "einem",
  "einen",
  "nicht",
  "sind",
  "wird",
  "werden",
  "oder",
  "auch",
  "durch",
  "uber",
  "unter",
  "nach",
  "beim",
  "ihre",
  "ihren",
  "unsere",
  "unserer",
  "kunden",
  "pour",
  "dans",
  "avec",
  "nous",
  "vous",
  "notre",
  "sont",
  "cette",
  "aussi",
  "sans",
  "para",
  "desde",
  "sobre",
  "entre",
  "nuestros",
  "clientes",
  "della",
  "delle",
  "degli",
  "dalla",
  "nella",
  "anche",
  "sono",
  "questa",
  "questo",
  "nostri",
  "clienti",
  "voor",
  "onze",
  "klanten",
  "worden",
  "naar",
]);

function normalizedContentTokens(text: string): Set<string> {
  return new Set(
    [
      ...text
        .toLowerCase()
        .normalize("NFKD")
        .replace(/\p{Diacritic}/gu, "")
        .matchAll(/[\p{L}\p{N}]+/gu),
    ]
      .map((match) => match[0])
      .filter(
        (token) =>
          token.length >= 4 &&
          !/^i\d+$/.test(token) &&
          !PILLAR_MATCH_STOP_WORDS.has(token),
      ),
  );
}

/**
 * Full month-wide industry seed pool: every distinct item from the deep
 * research pool (interleaved across all four angle buckets), tagged with its
 * matching pillars via `pillar.why` item IDs, matching research topics, and
 * normalized keyword overlap so no post recycles a 3-item subset modulo-style.
 */
export function cmoIndustrySeedPool(
  plan: Pick<MarketingStrategyPlan, "pillars">,
  research: Pick<CmoIndustryResearch, "items" | "topics"> | null,
): CmoIndustryAngleSeed[] {
  if (!research || research.items.length === 0) return [];
  const pillarsByItemId = new Map<string, Set<string>>();
  const addPillar = (itemId: string, pillarName: string) => {
    const set = pillarsByItemId.get(itemId) ?? new Set<string>();
    set.add(pillarName);
    pillarsByItemId.set(itemId, set);
  };
  const pillarTokens = plan.pillars.map((pillar) => ({
    name: pillar.name,
    tokens: normalizedContentTokens(`${pillar.name} ${pillar.why ?? ""}`),
  }));

  for (const pillar of plan.pillars) {
    for (const match of (pillar.why ?? "").matchAll(/\bi\d+\b/g)) {
      addPillar(match[0], pillar.name);
    }
    const topic = research.topics.find(
      (item) =>
        item.name.trim().toLowerCase() === pillar.name.trim().toLowerCase(),
    );
    for (const id of topic?.itemIds ?? []) {
      addPillar(id, pillar.name);
    }
  }

  const ordered = cmoIndustryBalancedSlice(
    research.items,
    research.items.length,
  );
  return ordered.map((item) => {
    const matched = new Set(pillarsByItemId.get(item.id) ?? []);
    if (matched.size === 0) {
      const pointTokens = normalizedContentTokens(item.point);
      for (const pillar of pillarTokens) {
        for (const token of pillar.tokens) {
          if (pointTokens.has(token)) {
            matched.add(pillar.name);
            break;
          }
        }
      }
    }
    return {
      id: item.id,
      seed: `${item.id}: ${item.point}`,
      ...(item.bucket ? { bucket: item.bucket } : {}),
      ...(matched.size > 0 ? { pillars: [...matched] } : {}),
    };
  });
}

/** The brief every call of one month shares word for word, so it is cached. */
export function cmoMonthCalendarSystem(input: {
  businessName: string;
  websiteUrl: string;
  plan: MarketingStrategyPlan;
  brain: BrandBrain | null;
  proof: readonly string[];
  industry: readonly string[];
  /** True only when Pass A assigned verified story themes to chunks in this run. */
  hasStoryThemes?: boolean;
}): string {
  const { plan } = input;
  const examples = plan.calendar.filter((entry) => entry.status !== "skipped");
  const channels = plan.channels.map(
    (channel) =>
      `- ${channel.channel}${channel.role === "side" ? ` (side network for ${channel.buyer ?? "another buyer"})` : ""}: ${channel.why ?? ""}`,
  );
  return [
    `You plan posts of ${input.businessName}'s month of marketing (${input.websiteUrl}), as its marketer Cuso. The strategy below is approved and paid for. Core has already decided each post's day, network, format, content pillar, approach and funnel step; you write what each post says: its title, brief, why, claim and, for a social-proof post, story. Another call writes the other networks and weeks at the same time from this same brief, so give each post its own point from its own material.`,
    "Rules:",
    `- Titles, briefs, claims and stories are in ${plan.contentLanguage ?? "the language of the website"}; why is in English, plain words for an owner who is not a marketer.`,
    '- title: at most eight words, saying the post\'s own point ("The fee calculator in three clicks", never "Fees explained"). No two posts say one thing in other words, in this call or against the titles listed below.',
    '- brief: one or two plain founder-facing sentences on what the post says and shows, specific to this business (a product, price, customer, real scenario, or verified stat in plain words). NEVER put internal research item ids ("i4", "i62", "i112") or internal slot ids ("tt1209", "m-x-20261209-1") inside title, brief, why, claim, or story.',
    '- sourceIds: array of the industry research ids (e.g. ["i4"]) this post rests on, or [] when it rests only on the Brand Brain. Put research ids ONLY here, never inside brief.',
    "- why: one line, which goal or pillar it serves.",
    "- claim: the one sentence the post argues, a point a reader can agree or disagree with, never a topic or the title again.",
    "- story: only for a social-proof post, the one real moment it tells from the proof below, with names and numbers; null otherwise. Never invent a customer, a number, a result or a quote.",
    input.hasStoryThemes
      ? "- Industry facts (a number, a trend, news, a competitor's move) come only from the research below (cite its id in sourceIds) or verified assigned story theme facts. Product facts (features, prices, plans, customers) come only from the Brand Brain or verified assigned story theme facts and site pages."
      : "- Industry facts (a number, a trend, news, a competitor's move) come only from the research below (cite its id in sourceIds). Product facts (features, prices, plans, customers) come only from the Brand Brain.",
    "- The pillar decides what the post is about, the approach how it helps (educational = pure standalone insight, teardown, or opinion for the buyer with ZERO product, brand, pricing, or waitlist pitch; product-led shows the product doing one job; social-proof tells a customer's result; promotional sends people to the offer's action), the stage what it does for the business (awareness: the right people find out it exists; interest: they look at what it does; desire: they want it from proof; action: they take the offer).",
    "- Vary topics and evidence across the month: never recycle the same survey stat or headline number across more than 2-3 posts, never invent derived arithmetic or unverified totals, and give every promotional slot a distinct angle (never repeat near-identical titles).",
    "- Editorial angle (every slot names `angle:`; commit fully to that framing instead of generic 'check X before you launch' advice): contrarian = open with a crisp, unhedged stance against a common bad default (never weak hedging like 'isn't necessarily'); teardown = dissect one concrete pricing math trap, failure mode, or workflow step-by-step with real numbers; myth_buster = name the exact wrong assumption buyers make in line 1 and flip it with grounded reality; receipt = open cold on one raw number, live screen, or side-by-side comparison and let the evidence carry it; founder_pov = first-person operator observation from building/running the product ('Every launch week we see...', never third-person textbook tips); relatable_hook = open on the exact uncomfortable buyer message, Slack ping, or Tuesday-afternoon frustration ('I paid. Where is my order?') before naming the fix; walkthrough = show the product doing one real job or offer step cleanly; trend_adapted = apply the slot's named `live trend format` hook, pacing, and visual mechanic to this brand's real facts without copying anyone's phrasing.",
    '- A post named "Build on" in its line rests on that material.',
    "- A short video (tiktok video, instagram reel, youtube short) shows something that moves: a product in use, a before and after, a screen changing, one step of a how-to. A talking video is a person explaining one idea to camera.",
    "- A side network's posts are for its buyer.",
    "- When a slot names a campaign id, align its title, brief and claim with that campaign's message, audience and offer; respect any quiet holiday dates in start. Treat weekly focus themes and upcoming-month framing (such as 'for January' or 'for Q1') as quiet background direction, never as a repeated prefix: only name the upcoming month or season in a post when it belongs to an explicit seasonal campaign or timely deadline (never stamp a month name onto evergreen product or educational posts).",
    "- Prefer high-signal buyer decisions, economics, architecture or vendor tradeoffs, and concrete customer outcomes over hyper-narrow setup or QA micro-chores (never pad the calendar with obscure edge-case test drills).",
    "- Keep every post strictly aligned with the platforms, chains, networks, standards, and technologies the Brand Brain confirms the business supports: skip any Industry Research or Daily News item tied solely to an unsupported ecosystem, standard, toolchain, or narrow foreign regulatory fee, and NEVER build a post or non-sequitur pricing comparison around one.",
    "- No em dashes, no hashtags, no emoji, no hype words.",
    "Strategy:",
    JSON.stringify({
      idea: plan.idea,
      summary: plan.summary,
      audience: plan.audience,
      positioning: plan.positioning,
      offer: plan.offer,
      focus: plan.focus,
      pillars: plan.pillars,
      mix: plan.mix,
      ...(plan.campaigns?.length ? { campaigns: plan.campaigns } : {}),
      ...(plan.weeks?.length ? { weeks: plan.weeks } : {}),
      ...(plan.start ? { start: plan.start } : {}),
      funnel: plan.funnel.map((stage) => ({
        stage: stage.stage,
        goal: stage.goal,
        cusoDoes: stage.cusoDoes,
      })),
    }),
    "Networks:",
    ...channels,
    "The strategy's example posts, the bar for every post (they stay in the month as they are):",
    ...examples.map(
      (entry) =>
        `- ${entry.channel}/${entry.format} · ${entry.pillar ?? ""} · ${entry.title}${entry.brief ? ` · ${entry.brief}` : ""}`,
    ),
    input.proof.length > 0
      ? [
          "Proof you may name, word for word (each in at most two posts of the month):",
          ...input.proof.map((point) => `- ${point}`),
        ].join("\n")
      : "The Brand Brain names no customer proof: no post tells a customer story.",
    input.industry.length > 0
      ? [
          "The buyers' industry (id · kind · date · point · source):",
          ...input.industry.map((line) => `- ${line}`),
        ].join("\n")
      : "",
    "Brand Brain:",
    JSON.stringify(compactBrandBrain(input.brain)),
  ]
    .filter((line) => line !== "")
    .join("\n\n");
}

/** One call's posts, one line each, with what it must not repeat. */
export function cmoMonthChunkPrompt(
  slots: readonly CmoMonthSlot[],
  avoid: readonly string[],
  /** A repair: what each post repeated, and the points already spent. */
  repair?: { repeated: ReadonlyMap<string, string>; spent: readonly string[] },
  /** Assigned Story Bank themes (deduplicated once per chunk, never bloating system). */
  storyAssignments?: ReadonlyMap<string, AssignedCmoStory>,
): string {
  const storyHeader = formatChunkStoryThemes(slots, storyAssignments);
  return [
    `Write these ${slots.length} posts. Answer every id, in this order.`,
    storyHeader,
    ...slots.map((slot) => {
      const assigned = storyAssignments?.get(slot.id);
      const material = assigned
        ? ` · Theme ${assigned.idea.id} (sub-angle: ${assigned.subAngle})`
        : slot.seed
          ? ` · Build on ${slot.seed}`
          : "";
      return `- ${slot.id} · ${slot.date} ${slot.time} · ${cmoSlotNetworks(slot).join("+")} ${slot.format} · pillar ${slot.pillar} · ${slot.approach} · ${slot.stage}${slot.angle ? ` · angle: ${slot.angle}` : ""}${slot.trendFormat ? ` · live trend format: ${slot.trendFormat}` : ""}${slot.campaignId ? ` · campaign ${slot.campaignId}` : ""}${material}${repair?.repeated.get(slot.id) ? ` · Repeated ${repair.repeated.get(slot.id)}: make another point with another title` : ""}`;
    }),
    avoid.length > 0
      ? [
          "Titles already in the month, which these must not repeat in other words:",
          ...avoid.map((title) => `- ${title}`),
        ].join("\n")
      : "",
    repair?.spent.length
      ? [
          "Points the month already makes as often as it may, which these must not argue again:",
          ...repair.spent.map((claim) => `- ${claim}`),
        ].join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const STORY_THEME_ID_RE =
  /\(\s*theme-\d{1,2}\s*\)|\bTheme\s+theme-\d{1,2}\b|\btheme-\d{1,2}\b/gi;

function stripStoryIds(text: string, stripThemeIds: boolean): string {
  const base = stripCmoInternalIds(text);
  return stripThemeIds ? base.replace(STORY_THEME_ID_RE, "") : base;
}

/** A written post as a calendar entry; null when the model left it unusable. */
export function cmoSlotEntry(
  slot: CmoMonthSlot,
  written: Written | undefined,
  assignedStory?: AssignedCmoStory,
): CmoCalendarEntry | null {
  // Always strip internal theme-N labels even on fallback slots inside mixed chunks.
  const title = clean(stripStoryIds(written?.title ?? "", true), 120);
  const rawBrief = written?.brief ?? "";
  const brief = clean(stripStoryIds(rawBrief, true), 1_200);
  if (!title || !brief) return null;
  const why = clean(stripStoryIds(written?.why ?? "", true), 300);
  const claim = clean(stripStoryIds(written?.claim ?? "", true), 300);
  const story =
    slot.approach === "social-proof"
      ? clean(stripStoryIds(written?.story ?? "", true), 300)
      : "";
  const sourceIdSet = new Set<string>();
  const addId = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (trimmed && /^i\d{1,4}$/.test(trimmed) && sourceIdSet.size < 6) {
      sourceIdSet.add(trimmed);
    }
  };
  if (assignedStory) {
    for (const id of assignedStory.idea.sourceIds) addId(id);
  } else {
    addId(slot.seedId ?? cmoSeedItemId(slot.seed));
  }
  for (const id of written?.sourceIds ?? []) addId(id);
  for (const id of extractCmoResearchIds(rawBrief)) addId(id);
  const sourceIds = [...sourceIdSet];
  const entry = cmoCalendarEntrySchema.safeParse({
    id: slot.id,
    date: slot.date,
    time: slot.time,
    channel: slot.channel,
    format: slot.format,
    status: "idea",
    title,
    brief,
    ...(why ? { why } : {}),
    ...(claim ? { claim } : {}),
    ...(story ? { story } : {}),
    pillar: slot.pillar,
    approach: slot.approach,
    ...(slot.angle ? { angle: slot.angle } : {}),
    ...(slot.trendFormat ? { trendFormat: slot.trendFormat } : {}),
    ...(sourceIds.length > 0 ? { sourceIds } : {}),
    stage: slot.stage,
    ...(slot.campaignId ? { campaignId: slot.campaignId } : {}),
    ...(slot.alsoOn?.length ? { alsoOn: slot.alsoOn } : {}),
  });
  return entry.success ? entry.data : null;
}

/** Runs `tasks` with at most `limit` at once, each settled on its own. */
async function inTurns<T>(
  tasks: readonly (() => Promise<T>)[],
  limit: number,
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]!().then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, worker),
  );
  return results;
}

/**
 * The entries of `calendar` (oldest first) that say what an earlier entry
 * says: a title repeated by meaning, or a claim past its limit. The earlier
 * one stays; the examples come first, so they always stay.
 */
export async function cmoMonthRepeats(
  calendar: readonly CmoCalendarEntry[],
  find: typeof findRepeats = findRepeats,
): Promise<{
  ids: Set<string>;
  /** What each repeating post repeats: the earlier title or the point. */
  repeated: Map<string, string>;
  /** Points argued by as many posts as one point may have. */
  spent: { pillar: string | undefined; claim: string }[];
  costUsd: number;
}> {
  const live = calendar.filter((entry) => entry.status !== "skipped");
  const ids = new Set<string>();
  const repeated = new Map<string, string>();
  const titles = await find(
    live.map((entry) => entry.title),
    "title",
  );
  titles.repeats.forEach((earlier, index) => {
    if (earlier === null) return;
    ids.add(live[index]!.id);
    repeated.set(live[index]!.id, `the title "${live[earlier]?.title}"`);
  });
  const arguing = live.filter((entry) => entry.claim?.trim());
  const claims = await find(
    arguing.map((entry) => entry.claim ?? ""),
    "claim",
  );
  const group = arguing.map((_, index) => index);
  claims.repeats.forEach((earlier, index) => {
    if (earlier !== null) group[index] = group[earlier] ?? earlier;
  });
  const count = new Map<number, number>();
  group.forEach((first, index) => {
    const seen = (count.get(first) ?? 0) + 1;
    count.set(first, seen);
    if (seen <= MAX_CLAIM_POSTS) return;
    ids.add(arguing[index]!.id);
    repeated.set(arguing[index]!.id, `the point "${arguing[first]?.claim}"`);
  });
  const spent = [...count]
    .filter(([, seen]) => seen >= MAX_CLAIM_POSTS)
    .map(([first]) => ({
      pillar: arguing[first]?.pillar,
      claim: arguing[first]?.claim ?? "",
    }));
  return {
    ids,
    repeated,
    spent,
    costUsd: titles.costUsd + claims.costUsd,
  };
}

/** What the written month breaks of its strategy: the shares and every step. */
export function cmoMonthCalendarProblems(
  plan: Pick<MarketingStrategyPlan, "mix" | "pillars">,
  calendar: readonly CmoCalendarEntry[],
): string[] {
  const live = calendar.filter((entry) => entry.status !== "skipped");
  const stages = ["awareness", "interest", "desire", "action"] as const;
  const empty = stages.filter(
    (stage) => !live.some((entry) => entry.stage === stage),
  );
  return [
    ...mixProblems(plan.mix, live),
    ...pillarProblems(plan.pillars, live),
    ...(live.length >= stages.length && empty.length > 0
      ? [`no post serves ${empty.join(" or ")}`]
      : []),
  ];
}

/**
 * The posts a month's calendar holds against `cmoMonthFloor`: a short or a
 * talking video on every network it goes out on, since a talking video
 * takes a short video's slot, or a Facebook post's.
 */
export function cmoMonthPostsPlanned(
  calendar: readonly CmoCalendarEntry[],
): number {
  return calendar
    .filter((entry) => entry.status !== "skipped" && !entry.videoOf)
    .reduce((sum, entry) => sum + cmoSlotNetworks(entry).length, 0);
}

interface WriteContext {
  cuso: Cuso;
  versionId: string;
  plan: MarketingStrategyPlan;
  level: CmoVolumeLevel;
  start: string;
  key: string;
  /** Attempt counter for this write (1 on first write; retries skip fresh Pass A). */
  attempt?: number;
  /** Optional seam for offline unit tests to verify cmoSpreadPoints wiring. */
  spreadPoints?: typeof cmoSpreadPoints;
  /** Optional seam for offline unit tests (`null` disables Pass A; function overrides it). */
  storyBank?: typeof resolveCmoStoryBank | null;
  /** Optional wall-clock budget override (defaults to CMO_MONTH_CALENDAR_DEADLINE_MS). */
  deadlineMs?: number;
}

/**
 * Selects the calendar-planning model for a single-channel chunk.
 * Primary channels stay on the strong model (`openai/gpt-6.2-sol`);
 * supporting and syndicated channels use `openai/gpt-6-luna` so six-channel
 * all-in months finish well inside Vercel's 300s invocation budget.
 */
export function cmoMonthCalendarChunkModel(
  plan: Pick<MarketingStrategyPlan, "channels">,
  chunk: readonly Pick<CmoMonthSlot, "channel">[],
  gtmModel?: BrandBrain["gtmModel"] | null,
): string {
  const channel = chunk[0]?.channel;
  if (!channel) return CMO_MONTH_CALENDAR_MODEL;
  const normalized = normalizeCmoChannelKey(channel) ?? channel.toLowerCase();
  const matched = plan.channels.find(
    (item) =>
      (normalizeCmoChannelKey(item.channel) ?? item.channel.toLowerCase()) ===
      normalized,
  );
  const tier = resolveCmoChannelTier({
    role: matched?.role,
    channel: normalized,
    gtmModel: gtmModel ?? null,
  });
  return tier === "supporting" || tier === "syndicated"
    ? CMO_MONTH_CALENDAR_SUPPORTING_MODEL
    : CMO_MONTH_CALENDAR_MODEL;
}

/** Writes slots in chunks at once; returns the entries written and the cost. */
async function writeSlots(
  context: WriteContext,
  system: string,
  slots: readonly CmoMonthSlot[],
  avoid: (chunk: readonly CmoMonthSlot[]) => string[],
  round: string,
  options: {
    gtmModel?: BrandBrain["gtmModel"] | null;
    deadlineAtMs?: number;
    storyAssignments?: ReadonlyMap<string, AssignedCmoStory>;
    repair?: (chunk: readonly CmoMonthSlot[]) => {
      repeated: ReadonlyMap<string, string>;
      spent: readonly string[];
    };
  } = {},
): Promise<{ entries: CmoCalendarEntry[]; costUsd: number }> {
  const chunks = cmoMonthChunks(slots, context.start, SLOTS_PER_CHUNK);
  let costUsd = 0;
  const requestByModel = new Map<
    string,
    ReturnType<typeof sokoBotModelRequest>
  >();
  const getRequest = (model: string) => {
    let request = requestByModel.get(model);
    if (!request) {
      request = sokoBotModelRequest({
        role: "agent",
        model,
        purpose: "cmo",
      });
      requestByModel.set(model, request);
    }
    return request;
  };
  const writeChunk = async (chunk: CmoMonthSlot[], index: number) => {
    const model = cmoMonthCalendarChunkModel(
      context.plan,
      chunk,
      options.gtmModel,
    );
    const request = getRequest(model);
    const fallbackPrice =
      model === CMO_MONTH_CALENDAR_SUPPORTING_MODEL ? SUPPORTING_PRICE : PRICE;
    for (let attempt = 1; ; attempt++) {
      const remaining =
        options.deadlineAtMs !== undefined
          ? options.deadlineAtMs - Date.now()
          : MODEL_TIMEOUT_MS;
      if (attempt > 1 && remaining < MIN_CHUNK_REMAINING_MS) {
        return [];
      }
      const timeoutMs =
        options.deadlineAtMs !== undefined
          ? Math.max(
              MIN_CHUNK_REMAINING_MS,
              Math.min(MODEL_TIMEOUT_MS, remaining),
            )
          : MODEL_TIMEOUT_MS;
      try {
        const call = await generateText({
          ...request,
          telemetry: { functionId: "cmo-month-calendar" },
          providerOptions: {
            ...request.providerOptions,
            openai: { reasoningEffort: "low" },
          },
          system,
          prompt: cmoMonthChunkPrompt(
            chunk,
            avoid(chunk),
            options.repair?.(chunk),
            options.storyAssignments,
          ),
          output: Output.object({ schema: writtenSchema }),
          maxOutputTokens: 24_000,
          abortSignal: AbortSignal.timeout(timeoutMs),
        }).catch(rethrowAiGatewayFailure);
        const usage = gatewayCallUsage(call as never);
        const cost =
          gatewayCostUsd(call.providerMetadata) ||
          usage.inputTokens * fallbackPrice.input +
            usage.outputTokens * fallbackPrice.output;
        costUsd += cost;
        await recordSokoBotCheckUsage({
          sokoBotId: context.cuso.sokoBotId,
          key: `${context.key}:${round}:${index}:${attempt}`,
          costUsd: cost,
        }).catch(() => undefined);
        const byId = new Map(
          writtenSchema
            .parse(call.output)
            .posts.map((post) => [post.id.trim(), post]),
        );
        return chunk.flatMap((slot) => {
          const entry = cmoSlotEntry(
            slot,
            byId.get(slot.id),
            options.storyAssignments?.get(slot.id),
          );
          return entry ? [entry] : [];
        });
      } catch (error) {
        if (attempt >= CHUNK_TRIES) throw error;
      }
    }
  };
  const settled = await inTurns(
    chunks.map((chunk, index) => () => writeChunk(chunk, index)),
    CONCURRENT_CHUNKS,
  );
  const entries = settled.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
  const failed = settled.find((result) => result.status === "rejected");
  if (failed && entries.length === 0)
    throw (failed as PromiseRejectedResult).reason;
  return { entries, costUsd };
}

/** Titles of a pillar already in the month, for a chunk to steer clear of. */
function pillarTitles(
  calendar: readonly CmoCalendarEntry[],
  chunk: readonly CmoMonthSlot[],
): string[] {
  const pillars = new Set(chunk.map((slot) => slot.pillar));
  return calendar
    .filter((entry) => entry.pillar && pillars.has(entry.pillar))
    .map((entry) => entry.title)
    .slice(-160);
}

/**
 * Writes the month's missing posts: one pass in parallel, then up to two
 * rounds that rewrite each post repeating another. What could not be
 * written stays missing for the next write.
 */
export async function writeCmoMonthCalendar(context: WriteContext): Promise<{
  entries: CmoCalendarEntry[];
  missing: number;
  repeats: number;
  costUsd: number;
  storyBank?: {
    ideas: number;
    week1Only: number;
    assigned: number;
    cached: boolean;
  };
}> {
  const { cuso, plan } = context;
  const deadlineAtMs =
    Date.now() + (context.deadlineMs ?? CMO_MONTH_CALENDAR_DEADLINE_MS);
  const storyBankAllowed = context.storyBank !== null;
  const [brandBrainRow, botVersionId] = await Promise.all([
    getBrandBrain(cuso.projectId),
    storyBankAllowed && typeof context.storyBank !== "function"
      ? Promise.resolve()
          .then(() =>
            prisma.sokoBot.findUnique({
              where: { id: cuso.sokoBotId },
              select: { versionId: true },
            }),
          )
          .then((row) => row?.versionId ?? null)
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  const brain = parseBrandBrain(brandBrainRow?.body);
  const useStoryBank =
    typeof context.storyBank === "function" ||
    (storyBankAllowed &&
      botVersionId !== null &&
      cmoUsesEditorialCraft(getSokoBotVersion(botVersionId)));
  const [industry, production, trendFormats, storySources] = await Promise.all([
    readCmoIndustry(cuso.projectId).catch(() => null),
    import("@/services/cmo-production.service"),
    buildMonthSlotTrendFormats({
      projectId: cuso.projectId,
      channels: plan.channels.map((c) => c.channel),
    }).catch(() => []),
    useStoryBank
      ? gatherCmoStoryBankExternalSources(cuso, context.versionId).catch(
          () => null,
        )
      : Promise.resolve(null),
  ]);
  const industryPool = cmoIndustrySeedPool(plan, industry);
  const resolveStoryBankFn =
    typeof context.storyBank === "function"
      ? context.storyBank
      : resolveCmoStoryBank;

  // Estimate slot count before running Pass A in parallel with cmoPraiseOnly;
  // Pass A does not handle social-proof slots, so it does not wait on praise.
  const preSlots = cmoPlanMonthSlots({
    plan,
    level: context.level,
    start: context.start,
    seeds: cmoPillarSeeds(plan, industry),
    ...(industryPool.length > 0 ? { industryPool } : {}),
    voice: brain?.voice,
    ...(trendFormats.length > 0 ? { trendFormats } : {}),
  });
  if (preSlots.length === 0)
    return { entries: [], missing: 0, repeats: 0, costUsd: 0 };

  const [praise, storyBankOutcome] = await Promise.all([
    production.cmoPraiseOnly(production.cmoProofPoints(brain)),
    useStoryBank && storySources
      ? resolveStoryBankFn({
          cuso,
          versionId: context.versionId,
          plan,
          brain,
          industry,
          sources: storySources,
          slotCount: preSlots.length,
          key: context.key,
          attempt: context.attempt,
          deadlineAtMs,
        }).catch(() => ({ bank: null, costUsd: 0 }))
      : Promise.resolve({ bank: null, costUsd: 0 }),
  ]);

  const storyBankResult = storyBankOutcome.bank;
  const keptStorySourceIds = new Set<string>(
    (storyBankResult?.bigIdeas ?? []).flatMap((idea) => idea.sourceIds),
  );
  const rejectedIndustryIds = [
    ...new Set([
      ...(storyBankResult?.rejectedSourceIds ?? []),
      ...(industry && storyBankResult?.rejectedTrivia.length
        ? findRejectedCmoIndustryIds(
            industry.items,
            storyBankResult.rejectedTrivia,
            keptStorySourceIds,
          )
        : []),
    ]),
  ];
  const filteredIndustry =
    industry && rejectedIndustryIds.length > 0
      ? {
          ...industry,
          items: filterRejectedCmoIndustryItems(
            industry.items,
            rejectedIndustryIds,
          ),
        }
      : industry;
  const filteredIndustryPool =
    rejectedIndustryIds.length > 0
      ? cmoIndustrySeedPool(plan, filteredIndustry)
      : industryPool;

  const slots =
    praise.points.length > 0 || rejectedIndustryIds.length > 0
      ? cmoPlanMonthSlots({
          plan,
          level: context.level,
          start: context.start,
          seeds: cmoPillarSeeds(plan, filteredIndustry),
          ...(filteredIndustryPool.length > 0
            ? { industryPool: filteredIndustryPool }
            : {}),
          ...(praise.points.length > 0 ? { proof: praise.points } : {}),
          voice: brain?.voice,
          ...(trendFormats.length > 0 ? { trendFormats } : {}),
        })
      : preSlots;

  const storyAssignments = storyBankResult
    ? assignStoryBankToSlots(
        slots,
        storyBankResult.bigIdeas,
        context.start,
        plan.calendar,
        storyBankResult.slotAssignments,
      )
    : undefined;

  // Persist the bank and slot assignment map so retries/upgrades preserve exact cooldowns.
  if (
    storyBankResult &&
    typeof context.storyBank !== "function" &&
    (!storyBankResult.cached || (storyAssignments?.size ?? 0) > 0)
  ) {
    const mergedSlotAssignments: Record<string, PersistedSlotAssignment> = {
      ...storyBankResult.slotAssignments,
    };
    for (const [slotId, assigned] of storyAssignments ?? []) {
      mergedSlotAssignments[slotId] = {
        ideaId: assigned.idea.id,
        subAngleIndex: assigned.subAngleIndex,
      };
    }
    await persistCmoStoryBank({
      cuso,
      versionId: context.versionId,
      createdAt: storyBankResult.createdAt,
      bigIdeas: storyBankResult.bigIdeas,
      slotAssignments: mergedSlotAssignments,
      ...(rejectedIndustryIds.length > 0
        ? { rejectedSourceIds: rejectedIndustryIds }
        : {}),
    });
  }

  const system = cmoMonthCalendarSystem({
    businessName: cuso.businessName,
    websiteUrl: cuso.websiteUrl,
    plan,
    brain,
    proof: praise.points,
    industry: filteredIndustry?.items.map(cmoIndustryLine) ?? [],
    hasStoryThemes: (storyAssignments?.size ?? 0) > 0,
  });
  const examples = plan.calendar.filter((entry) => entry.status !== "skipped");
  const first = await writeSlots(
    context,
    system,
    slots,
    () => examples.map((entry) => entry.title),
    "write",
    { gtmModel: brain?.gtmModel, deadlineAtMs, storyAssignments },
  );
  let costUsd = praise.costUsd + storyBankOutcome.costUsd + first.costUsd;
  const written = new Map(first.entries.map((entry) => [entry.id, entry]));
  const order = (entries: Iterable<CmoCalendarEntry>) =>
    [...entries].sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.time ?? "").localeCompare(b.time ?? ""),
    );
  const spentSeedIdsBySlot = new Map<string, Set<string>>();
  for (const slot of slots) {
    const id = cmoSeedItemId(slot.seed);
    if (id) spentSeedIdsBySlot.set(slot.id, new Set([id]));
  }
  let repeats = 0;
  let claimRepeats = false;
  for (let round = 1; round <= REPAIR_ROUNDS; round++) {
    if (Date.now() >= deadlineAtMs) break;
    const month = [...examples, ...order(written.values())];
    const found = await cmoMonthRepeats(month);
    costUsd += found.costUsd;
    const rawAgain = slots.filter((slot) => found.ids.has(slot.id));
    repeats = rawAgain.length;
    claimRepeats = rawAgain.length > 0 && found.spent.length > 0;
    if (rawAgain.length === 0 || Date.now() >= deadlineAtMs) break;
    const kept = month.filter((entry) => !found.ids.has(entry.id));
    const repairDistributor =
      filteredIndustryPool.length > 0
        ? createCmoIndustrySeedDistributor(
            filteredIndustryPool,
            context.start,
            kept,
          )
        : null;
    const again = rawAgain.map((slot) => {
      if (!repairDistributor || !CMO_INDUSTRY_APPROACHES.has(slot.approach)) {
        return slot;
      }
      const tried = spentSeedIdsBySlot.get(slot.id) ?? new Set<string>();
      const fresh = repairDistributor.pick({
        channel: slot.channel,
        date: slot.date,
        pillar: slot.pillar,
        excludeIds: tried,
      });
      if (!fresh) return slot;
      tried.add(fresh.id);
      spentSeedIdsBySlot.set(slot.id, tried);
      return { ...slot, seed: fresh.seed, seedId: fresh.id };
    });
    const rewrite = await writeSlots(
      context,
      system,
      again,
      (chunk) => pillarTitles(kept, chunk),
      `repair${round}`,
      {
        gtmModel: brain?.gtmModel,
        deadlineAtMs,
        storyAssignments,
        repair: (chunk) => {
          const pillars = new Set(chunk.map((slot) => slot.pillar));
          return {
            repeated: found.repeated,
            spent: found.spent
              .filter((point) => !point.pillar || pillars.has(point.pillar))
              .map((point) => point.claim),
          };
        },
      },
    ).catch(() => ({ entries: [], costUsd: 0 }));
    costUsd += rewrite.costUsd;
    for (const entry of rewrite.entries) written.set(entry.id, entry);
  }
  if (repeats > 0 && claimRepeats && Date.now() < deadlineAtMs) {
    const month = [...examples, ...order(written.values())];
    const spreadFacts = [
      ...cmoPointFacts(brain, praise.points),
      ...(filteredIndustry?.items.map(cmoIndustryLine) ?? []),
    ];
    if (spreadFacts.length > 0) {
      const spreadFn = context.spreadPoints ?? cmoSpreadPoints;
      const spread = await spreadFn(month, spreadFacts).catch(() => ({
        pieces: new Map(),
        costUsd: 0,
      }));
      costUsd += spread.costUsd;
      if (spread.costUsd > 0) {
        await recordSokoBotCheckUsage({
          sokoBotId: context.cuso.sokoBotId,
          key: `${context.key}:spread`,
          costUsd: spread.costUsd,
        }).catch(() => undefined);
      }
      for (const [id, moved] of spread.pieces) {
        const current = written.get(id);
        if (!current) continue;
        const movedIds = extractCmoResearchIds(moved.brief);
        const mergedSourceIds = [
          ...new Set([...(current.sourceIds ?? []), ...movedIds]),
        ].slice(0, 6);
        written.set(id, {
          ...current,
          title: clean(stripCmoInternalIds(moved.title), 120),
          brief: clean(stripCmoInternalIds(moved.brief), 1_200),
          claim: clean(stripCmoInternalIds(moved.claim), 300),
          ...(mergedSourceIds.length > 0 ? { sourceIds: mergedSourceIds } : {}),
        });
      }
    }
  }
  return {
    entries: order(written.values()),
    missing: slots.length - written.size,
    repeats,
    costUsd,
    ...(storyBankResult
      ? {
          storyBank: {
            ideas: storyBankResult.bigIdeas.length,
            week1Only: storyBankResult.bigIdeas.filter((i) => i.week1Only)
              .length,
            assigned: storyAssignments?.size ?? 0,
            cached: storyBankResult.cached,
          },
        }
      : {}),
  };
}

/** What Core does after a short or failed write, for the alert to say. */
function monthRetryNote(attempts: number): string {
  if (attempts >= CMO_MONTH_CALENDAR_MAX_ATTEMPTS)
    return `Core stopped after ${attempts} writes; a new strategy version or plan level starts it again, or reset monthWriter.attempts on this version to retry`;
  return attempts >= CMO_MONTH_CALENDAR_ATTEMPTS
    ? "Core tries again in three hours"
    : "The next CMO production sync tries again";
}

function monthStuckAlert(attempts: number): string {
  return attempts >= CMO_MONTH_CALENDAR_MAX_ATTEMPTS
    ? "cmo_month_calendar_gave_up"
    : "cmo_month_calendar_stuck";
}

type WriterState = CmoMonthWriter;

/** Whether the month is written for this plan level. */
export function cmoMonthCalendarWritten(
  writer: WriterState | undefined,
  level: CmoVolumeLevel,
): boolean {
  return writer?.state === "written" && writer.level === level;
}

/** Whether Core stopped writing the month for this plan level. */
export function cmoMonthCalendarStopped(
  writer: WriterState | undefined,
  level: CmoVolumeLevel,
): boolean {
  return writer?.state === "stopped" && writer.level === level;
}

function writeTiming(writer: WriterState, now: Date) {
  const started = writer.startedAt ? Date.parse(writer.startedAt) : null;
  const ended = writer.endedAt ? Date.parse(writer.endedAt) : null;
  const running = started !== null && (ended === null || ended < started);
  const stale =
    running && now.getTime() - started >= CMO_MONTH_CALENDAR_STALE_MS;
  return { ended, running, stale };
}

/**
 * Whether a write may start now: none is running (or it went stale), and
 * after its tries ran out Core waits a few hours between tries. Every try
 * counts, a write that never ended included, so the cap holds.
 */
export function cmoMonthCalendarDue(
  writer: WriterState,
  level: CmoVolumeLevel,
  now: Date,
): boolean {
  if (cmoMonthCalendarWritten(writer, level)) return false;
  const { ended, running, stale } = writeTiming(writer, now);
  if (running && !stale) return false;
  const attempts = writer.level === level ? writer.attempts : 0;
  if (attempts >= CMO_MONTH_CALENDAR_MAX_ATTEMPTS) return false;
  if (running || attempts < CMO_MONTH_CALENDAR_ATTEMPTS || ended === null)
    return true;
  return now.getTime() - ended >= CMO_MONTH_CALENDAR_RETRY_MS;
}

/**
 * Whether every try for this level is spent and none is still running: the
 * last one ended short, or went stale without ending.
 */
export function cmoMonthCalendarOutOfTries(
  writer: WriterState,
  level: CmoVolumeLevel,
  now: Date,
): boolean {
  if (writer.level !== level || writer.state === "written") return false;
  if (writer.attempts < CMO_MONTH_CALENDAR_MAX_ATTEMPTS) return false;
  const { running, stale } = writeTiming(writer, now);
  return !running || stale;
}

/**
 * Saves that Core stopped this level's month, for a last write that never
 * ended (a crash or a deploy): the owner then reads that it is stuck on our
 * side, not that Cuso is still planning.
 */
export async function stopCmoMonthCalendar(
  cuso: Cuso,
  versionId: string,
  level: CmoVolumeLevel,
  now: Date,
): Promise<boolean> {
  const stopped = await prisma.$transaction(async (tx) => {
    const locked = await lockedPlan(tx, versionId);
    const writer = locked?.plan.monthWriter;
    if (
      !locked ||
      !writer ||
      writer.state === "stopped" ||
      !cmoMonthCalendarOutOfTries(writer, level, now)
    )
      return null;
    const plan: MarketingStrategyPlan = {
      ...locked.plan,
      monthWriter: {
        ...writer,
        state: "stopped",
        endedAt: now.toISOString(),
        error: writer.error ?? "The last write never ended",
      },
    };
    await tx.marketingStrategy.update({
      where: { id: versionId },
      data: { plan: jsonInput(plan) },
    });
    return writer.attempts;
  });
  if (stopped === null) return false;
  emitCoreError(
    { operation: "cmo_month_calendar", sokoBot: { id: cuso.sokoBotId } },
    {
      message: "Core could not write a whole CMO month",
      why: `Its last of ${stopped} writes never ended; ${monthRetryNote(stopped)}`,
      fix: "Look up this Cuso's earlier cmo_month_calendar events for the writes; the owner sees the month stuck on our side.",
    },
    { alert: monthStuckAlert(stopped) },
  );
  return true;
}

/** Reads the approved version under a row lock, for one write at a time. */
async function lockedPlan(
  tx: Prisma.TransactionClient,
  versionId: string,
): Promise<{ plan: MarketingStrategyPlan; approvedAt: Date } | null> {
  await tx.$executeRaw`SELECT 1 FROM ${sharedTable("marketing_strategy")} WHERE id = ${versionId}::uuid FOR UPDATE`;
  const version = await tx.marketingStrategy.findUnique({
    where: { id: versionId },
    select: { plan: true, approvedAt: true },
  });
  const plan = parseMarketingPlan(version?.plan);
  return plan && version?.approvedAt
    ? { plan, approvedAt: version.approvedAt }
    : null;
}

/** Takes the next write for this version, or null when one runs or is not due. */
/**
 * Whether the Project pays for a month at this level now, read once: an
 * active plan of that tier, or Tester credits (the top level). Production
 * reads "subscribed" and the level apart, so a plan ending between them
 * would otherwise read as the top level and write a Scale month for nobody.
 * An eval lane's Cuso stands in for a customer at any level.
 */
async function paysForLevel(
  projectId: string,
  level: CmoVolumeLevel,
  now: Date,
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  if (await isEvalCusoProject(projectId)) return true;
  const paid = await cmoPaidFor(
    projectId,
    now,
    createNetworkScope("mainnet"),
    tx,
  );
  if (!paid.subscribed && !paid.testerCreditsLeft) return false;
  return (
    cmoVolumeLevelForTier(paid.testerCreditsLeft ? null : paid.tier) === level
  );
}

async function claimWrite(
  cuso: Cuso,
  versionId: string,
  level: CmoVolumeLevel,
  now: Date,
): Promise<{ plan: MarketingStrategyPlan; writer: WriterState } | null> {
  return prisma.$transaction(async (tx) => {
    const locked = await lockedPlan(tx, versionId);
    const writer = locked?.plan.monthWriter;
    if (!locked || !writer || !cmoMonthCalendarDue(writer, level, now))
      return null;
    if (!(await paysForLevel(cuso.projectId, level, now, tx))) return null;
    const next: WriterState = {
      ...writer,
      state: "writing",
      level,
      start: writer.start ?? cmoMonthStart(locked.plan, now),
      attempts: (writer.level === level ? writer.attempts : 0) + 1,
      startedAt: now.toISOString(),
    };
    const plan = { ...locked.plan, monthWriter: next };
    await tx.marketingStrategy.update({
      where: { id: versionId },
      data: { plan: jsonInput(plan) },
    });
    return { plan, writer: next };
  });
}

/**
 * Saves what a write made: its entries join the approved version's calendar
 * and become its Social posts, and the writer says whether the month is
 * whole. Entries another write saved first are kept as they are.
 */
async function saveWrite(input: {
  cuso: Cuso;
  versionId: string;
  startedAt: string;
  entries: CmoCalendarEntry[];
  whole: boolean;
  error?: string;
  costUsd: number;
  now: Date;
}): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      // Lock the Project row before the strategy row, matching
      // approveMarketingStrategy's lock order to prevent deadlocks.
      await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${input.cuso.projectId}::uuid FOR UPDATE`;
      const locked = await lockedPlan(tx, input.versionId);
      const writer = locked?.plan.monthWriter;
      if (!locked || !writer) return;
      const held = new Set(locked.plan.calendar.map((entry) => entry.id));
      const fresh = input.entries.filter((entry) => !held.has(entry.id));
      // A write that went stale and was taken over keeps its posts, and
      // leaves the state to the write that took over.
      const own = writer.startedAt === input.startedAt;
      const plan: MarketingStrategyPlan = {
        ...locked.plan,
        calendar: [...locked.plan.calendar, ...fresh],
        monthWriter: own
          ? {
              ...writer,
              state: input.whole
                ? "written"
                : writer.attempts >= CMO_MONTH_CALENDAR_MAX_ATTEMPTS
                  ? "stopped"
                  : "writing",
              endedAt: input.now.toISOString(),
              error: input.whole ? undefined : input.error?.slice(0, 300),
              costUsd:
                Math.round(((writer.costUsd ?? 0) + input.costUsd) * 1000) /
                1000,
            }
          : writer,
      };
      await tx.marketingStrategy.update({
        where: { id: input.versionId },
        data: { plan: jsonInput(plan) },
      });
      const timeZone = await planTimeZone(input.cuso.projectId, tx);
      const today = toLocalDateKey(input.now, timeZone);
      await planMarketingStrategyPosts(tx, {
        version: { id: input.versionId, projectId: input.cuso.projectId },
        workspaceId: input.cuso.workspaceId,
        entries: fresh.filter((entry) => entry.date >= today),
        creator: { sokoBotId: input.cuso.sokoBotId },
      });
    },
    { timeout: 60_000 },
  );
}

/**
 * Writes the month of an approved, paid cmo-v22 version when it is due:
 * claims the write, plans and writes every missing post, saves them, and
 * moves production on. Returns whether the month is whole for the level.
 */
export async function runCmoMonthCalendar(
  cuso: Cuso,
  versionId: string,
  level: CmoVolumeLevel,
  now: Date = new Date(),
  /** An eval writes the month alone: no production run follows. */
  options: { kickProduction?: boolean } = {},
): Promise<boolean> {
  const claimed = await claimWrite(cuso, versionId, level, now);
  if (!claimed) return false;
  // One clock for the claim and the end, so a caller's `now` holds for both.
  const began = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - began));
  const { plan, writer } = claimed;
  const startedAt = writer.startedAt ?? now.toISOString();
  const start = writer.start ?? cmoMonthStart(plan, now);
  try {
    const result = await writeCmoMonthCalendar({
      cuso,
      versionId,
      plan,
      level,
      start,
      attempt: writer.attempts,
      key: `cmo-month-calendar:${versionId}:${level}:${writer.attempts}`,
    });
    const whole = result.missing === 0;
    const calendar = [...plan.calendar, ...result.entries];
    const problems = cmoMonthCalendarProblems(plan, calendar);
    const quietShortfall = cmoQuietDayShortfall(plan, level, start);
    const floor = Math.max(
      0,
      cmoMonthFloor(plan.channels, level).total - quietShortfall,
    );
    const planned = cmoMonthPostsPlanned(
      calendar.filter((entry) => {
        const day = (Date.parse(entry.date) - Date.parse(start)) / DAY_MS;
        return day >= 0 && day < CMO_MONTH_DAYS;
      }),
    );
    await saveWrite({
      cuso,
      versionId,
      startedAt,
      entries: result.entries,
      whole,
      ...(whole ? {} : { error: `${result.missing} posts not written` }),
      costUsd: result.costUsd,
      now: clock(),
    });
    const log = createCoreLogger({
      operation: "cmo_month_calendar",
      sokoBot: { id: cuso.sokoBotId },
    });
    log.set({
      cmoMonthCalendar: {
        versionId,
        level,
        attempt: writer.attempts,
        written: result.entries.length,
        missing: result.missing,
        repeats: result.repeats,
        ...(result.storyBank ? { storyBank: result.storyBank } : {}),
        planned,
        floor,
        problems,
        costUsd: Math.round(result.costUsd * 1000) / 1000,
        seconds: Math.round((Date.now() - began) / 1000),
      },
    });
    log.emit();
    if (whole && planned < floor)
      emitCoreError(
        { operation: "cmo_month_calendar", sokoBot: { id: cuso.sokoBotId } },
        {
          message:
            "A CMO month's calendar holds fewer posts than its plan promises",
          why: `${planned} posts planned against the plan's floor of ${floor}`,
          fix: "Read cmo-month-slots.ts against this strategy's channels: the planner should place every post the plan's rates call for.",
        },
        { alert: "cmo_month_below_floor", planned, floor, level },
      );
    if (!whole && writer.attempts >= CMO_MONTH_CALENDAR_ATTEMPTS)
      emitCoreError(
        { operation: "cmo_month_calendar", sokoBot: { id: cuso.sokoBotId } },
        {
          message: "Core could not write a whole CMO month",
          why: `${writer.attempts} writes ended with ${result.missing} posts missing; ${monthRetryNote(writer.attempts)}`,
          fix: "Look up this event's earlier cmo_month_calendar warnings for the chunk errors; the owner sees that Cuso is planning the month.",
        },
        {
          alert: monthStuckAlert(writer.attempts),
          missing: result.missing,
        },
      );
    if (whole && options.kickProduction !== false) {
      // biome-ignore lint/plugin/no-dynamic-import-in-try: The calendar failure path records the run and reports failures after planning begins.
      const { kickCmoProduction } = await import(
        "@/services/cmo-production.service"
      );
      await kickCmoProduction(cuso.sokoBotId);
    }
    return whole;
  } catch (error) {
    await saveWrite({
      cuso,
      versionId,
      startedAt,
      entries: [],
      whole: false,
      error: error instanceof Error ? error.name : "failed",
      costUsd: 0,
      now: clock(),
    }).catch(() => undefined);
    const context = {
      operation: "cmo_month_calendar",
      sokoBot: { id: cuso.sokoBotId },
      failure: messageSafeErrorFields(error),
    };
    const said = {
      message: "Core's write of a CMO month failed",
      why: `Attempt ${writer.attempts} threw`,
      fix: `${monthRetryNote(writer.attempts)}. Look up the error name and code under failure.`,
    };
    if (writer.attempts >= CMO_MONTH_CALENDAR_ATTEMPTS)
      emitCoreError(context, said, { alert: monthStuckAlert(writer.attempts) });
    else emitCoreWarning(context, said);
    return false;
  }
}

/** Starts the month's write in the background; the caller does not wait. */
export function kickCmoMonthCalendar(
  cuso: Cuso,
  versionId: string,
  level: CmoVolumeLevel,
): void {
  waitUntil(
    runAsBackgroundWork(() =>
      runCmoMonthCalendar(cuso, versionId, level).catch((error: unknown) => {
        emitCoreWarning(
          {
            operation: "cmo_month_calendar",
            sokoBot: { id: cuso.sokoBotId },
            failure: messageSafeErrorFields(error),
          },
          {
            message: "Core's write of a CMO month did not start",
            why: "Claiming or running the write threw",
            fix: "The next CMO production sync tries again.",
          },
        );
      }),
    ),
  );
}
