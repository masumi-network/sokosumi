import {
  CMO_CHANNELS,
  cmoOfferedFormats,
  isCmoChannelFormat,
  isCmoShapedVideoFormat,
  normalizeCmoChannelFormat,
} from "@sokosumi/utils";
import { z } from "zod";
import { SOKO_BOT_SYSTEM_SCHEDULES } from "./proactive.js";
import {
  brandBrainPatchSchema,
  type CmoBrandSectionKey,
  cmoBrandProfileSchema,
  cmoBrandQuestionSchema,
  cmoBrandRevealSchema,
  cmoMarketingTodaySchema,
  longText,
  marketingStrategyPlanSchema,
  shortText,
} from "./project-marketing.js";

/**
 * CMO.xyz (Cuso): the marketing profile of a Soko Bot. A Cuso bot is an
 * ordinary Soko Bot pinned to a `cmo-*` version; what makes it Cuso is its
 * version's profile, its skills, the two tools below, and the CMO rhythms.
 * The Brand Brain and Marketing strategy it writes are the Project's, in the
 * shapes `project-marketing.ts` names (ADR 0062).
 */

/** What each section answers, for Cuso's skill and the live research feed. */
export const CMO_BRAND_SECTIONS: Record<
  CmoBrandSectionKey,
  { title: string; covers: string }
> = {
  company: {
    title: "Company basics",
    covers:
      "name, website, headquarters, markets served, founding year, ownership, size, locations, languages, business stage",
  },
  offer: {
    title: "Products and services",
    covers:
      "what they sell, categories, main features, included services, flagship offering, use cases, integrations, requirements to use it",
  },
  useCases: {
    title: "Use cases and workflows",
    covers:
      "concrete customer workflows, vertical playbooks, end-to-end jobs completed with the product, before-and-after scenarios, deployment patterns",
  },
  technology: {
    title: "Architecture and integrations",
    covers:
      "how the product works under the hood, APIs and SDKs, supported platforms/chains/ecosystems, third-party integrations, security/compliance/SLAs, technical differentiators and hard limits",
  },
  problems: {
    title: "Customer problems",
    covers:
      "problems solved, the job customers hire it for (in a situation, what they want, so they can get an outcome), how customers cope today, cost of leaving them unsolved, desired outcomes, events that trigger a purchase",
  },
  customers: {
    title: "Target customers",
    covers:
      "B2B or B2C, industries, company sizes, geographies, budgets, customer maturity, the most valuable segments",
  },
  buyers: {
    title: "Buyers and users",
    covers:
      "who uses it, who researches, who influences, who approves the budget, who can block the purchase; for B2B job titles, departments, responsibilities, goals",
  },
  value: {
    title: "Value proposition",
    covers:
      "main promise, practical benefits, measurable results, differentiation, reasons to choose them, reasons customers hesitate",
  },
  pricing: {
    title: "Pricing and business model",
    covers:
      "prices, packages, subscription or one-off, usage fees, contract lengths, free trials, discounts, upsells, public or negotiated",
  },
  positioning: {
    title: "Positioning and messaging",
    covers:
      "how they describe themselves, category, tagline, key messages, tone, recurring claims, whether messaging changes by audience",
  },
  competition: {
    title: "Competitors and alternatives",
    covers:
      "direct competitors, indirect alternatives, in-house solutions, doing nothing, relative pricing, strengths and weaknesses, switching barriers",
  },
  sales: {
    title: "Sales process",
    covers:
      "self-serve or sales-led, purchase steps, demos, consultations, onboarding, likely cycle length, procurement, common objections",
  },
  marketing: {
    title: "Marketing and distribution",
    covers:
      "search, social, paid ads, email, events, partnerships, referrals, marketplaces, resellers, which channels are active or important",
  },
  content: {
    title: "Content and search",
    covers:
      "main website topics, target keywords, useful landing pages, blog themes, publishing frequency, lead magnets, FAQs, content per buying stage",
  },
  proof: {
    title: "Customer evidence",
    covers:
      "named customers, case studies, testimonials, independent reviews, reported results, recurring praise and complaints, repeat business",
  },
  reputation: {
    title: "Brand and reputation",
    covers:
      "visual identity, personality, perceived expertise, press, community, public sentiment, trust signals such as certifications or awards",
  },
  team: {
    title: "Founders and story",
    covers:
      "founders and leadership background, origin story, mission and core beliefs, contrarian industry viewpoints, company culture, public founder voice and recurring themes",
  },
  momentum: {
    title: "Strategy and momentum",
    covers:
      "recent launches, hiring, funding, acquisitions, partnerships, expansion, leadership statements, apparent priorities",
  },
  opportunities: {
    title: "Constraints and opportunities",
    covers:
      "regulation, operational limits, seasonality, customer concentration, underserved segments, messaging gaps, openings competitors overlook",
  },
};

/**
 * Cuso's research in six groups of Brand Brain sections, in the order the
 * serial skill saves them. The CMO shows them as the research runs, and on a
 * version that reads in groups each one is its own part of the turn.
 */
export const CMO_RESEARCH_GROUPS: readonly {
  key: string;
  label: string;
  sections: readonly CmoBrandSectionKey[];
}[] = [
  {
    key: "website",
    label: "Website",
    sections: ["company", "offer", "useCases", "technology", "pricing"],
  },
  {
    key: "buyers",
    label: "Buyers' world",
    sections: ["problems", "customers", "buyers", "value"],
  },
  {
    key: "competitors",
    label: "Competitors",
    sections: ["positioning", "competition", "sales"],
  },
  {
    key: "social",
    label: "Social accounts",
    sections: ["marketing", "content"],
  },
  { key: "reviews", label: "Reviews", sections: ["proof", "reputation"] },
  {
    key: "news",
    label: "News and people",
    sections: ["team", "momentum", "opportunities"],
  },
];

/**
 * What the owner can connect so Cuso measures the funnel instead of
 * estimating it. Ids are Composio toolkit slugs.
 */
export const CMO_MEASUREMENT_SOURCES = [
  {
    id: "google_analytics",
    name: "Google Analytics",
    measures: "Visits, where they come from, and sign-ups or sales",
  },
  {
    id: "google_search_console",
    name: "Google Search Console",
    measures: "What people search on Google, and where you show up",
  },
  { id: "shopify", name: "Shopify", measures: "Orders and revenue" },
] as const;
export type CmoMeasurementSource =
  (typeof CMO_MEASUREMENT_SOURCES)[number]["id"];

export function isCmoMeasurementSource(
  value: string,
): value is CmoMeasurementSource {
  return CMO_MEASUREMENT_SOURCES.some((source) => source.id === value);
}

/**
 * Top-level questions on a Brand Brain save: at least one, so an empty list
 * cannot wipe questions the owner already answered.
 */
export const cmoBrandQuestionsPatchSchema = z
  .array(cmoBrandQuestionSchema)
  .min(1)
  .max(6);

/**
 * Sections as they are finished, the essentials last: each save merges into
 * the stored Brand Brain, and the owner sees it once the essentials exist.
 * When updating an existing Brand Brain, `brandBrain` accepts only the changed
 * top-level fields (such as `offers`), leaving omitted fields untouched.
 * `reveal`, `marketingToday` and `questions` may follow alone: they add to
 * the saved essentials, so nothing is re-sent.
 */
export const cmoSaveBrandBrainInputSchema = z
  .object({
    brandBrain: brandBrainPatchSchema.optional(),
    sections: cmoBrandProfileSchema.optional(),
    reveal: cmoBrandRevealSchema.optional(),
    marketingToday: cmoMarketingTodaySchema.optional(),
    questions: cmoBrandQuestionsPatchSchema.optional(),
  })
  .refine(
    (input) =>
      (input.brandBrain !== undefined &&
        Object.values(input.brandBrain).some((value) => value !== undefined)) ||
      input.sections !== undefined ||
      input.reveal !== undefined ||
      input.marketingToday !== undefined ||
      input.questions !== undefined,
    {
      message:
        "Send at least one of brandBrain, sections, reveal, marketingToday or questions",
    },
  );
export type CmoSaveBrandBrainInput = z.input<
  typeof cmoSaveBrandBrainInputSchema
>;
/**
 * What Cuso saves: only channels and formats he can run today. Reading a
 * stored strategy stays lenient so older plans still show.
 */
/**
 * A post Core made from a video's alsoOn in another shape (`<entry>@<target>`,
 * e.g. an X video), by its plan id.
 */
function isShapedVideoCopy(entry: {
  id?: unknown;
  channel: unknown;
  format: unknown;
}): boolean {
  return (
    typeof entry.id === "string" &&
    entry.id.includes("@") &&
    isShapedVideoFormat(entry)
  );
}

/**
 * A video's other shape, named exactly. It goes to Core as sent: Core keeps
 * it on the post it made for that shape, whichever id the calendar gave
 * (plan id or Social post id), and maps it anywhere else.
 */
function isShapedVideoFormat(entry: {
  channel: unknown;
  format: unknown;
}): boolean {
  return isCmoShapedVideoFormat(String(entry.channel), String(entry.format));
}

/** Older channel and format names, mapped to the catalog before the check. */
function normalizeStrategyChannels(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const strategy = value as {
    channels?: unknown;
    calendar?: unknown;
  };
  const channels = Array.isArray(strategy.channels)
    ? strategy.channels.map((channel) =>
        channel && typeof channel === "object" && "channel" in channel
          ? {
              ...channel,
              channel: normalizeCmoChannelFormat(String(channel.channel), "")
                .channel,
            }
          : channel,
      )
    : strategy.channels;
  const calendar = Array.isArray(strategy.calendar)
    ? strategy.calendar.map((entry) =>
        entry &&
        typeof entry === "object" &&
        "channel" in entry &&
        "format" in entry &&
        !isShapedVideoFormat(entry)
          ? {
              ...entry,
              ...normalizeCmoChannelFormat(
                String(entry.channel),
                String(entry.format),
              ),
            }
          : entry,
      )
    : strategy.calendar;
  return { ...strategy, channels, calendar };
}

/**
 * A save sends only the parts it changes; what it leaves out stays as stored.
 * A long plan goes in short calls (the strategy, then its calendar), each
 * well inside one model answer.
 */
const cmoStrategySaveSchema = marketingStrategyPlanSchema
  .omit({ monthWriter: true, applyLog: true })
  .partial();
export type CmoStrategySave = z.input<typeof cmoStrategySaveSchema>;

/**
 * What a save replaces: the plan (every field but the calendar), the
 * calendar alone, or all of it. A long plan goes in two short calls; the
 * part keeps the fields a call must still fill in from replacing the saved
 * ones.
 */
/** clientTurnId prefix of the run that makes the month after payment. */
export const CMO_PRODUCTION_TURN_PREFIX = "cmo:production:";

/** Media one production run may start: a month of pieces, not a chat's few. */
export const CMO_PRODUCTION_MEDIA_PER_RUN = { images: 60, videos: 10 };

/**
 * plan: every field but the calendar; calendar: the whole calendar; pieces:
 * only the social entries sent, written to the approved version's Social
 * posts by id (other channels are not produced); patch: only the entries
 * and plan fields sent, everything else as saved; all: everything.
 */
export const CMO_STRATEGY_SAVE_PARTS = [
  "plan",
  "calendar",
  "pieces",
  "patch",
  "all",
] as const;
export type CmoStrategySavePart = (typeof CMO_STRATEGY_SAVE_PARTS)[number];

export const cmoSaveStrategyInputSchema = z
  .object({
    part: z.enum(CMO_STRATEGY_SAVE_PARTS).default("all"),
    /**
     * Lists the owner asked to empty, by field name. A list sent empty is
     * otherwise filler and stays as saved.
     */
    clear: z.array(z.string().max(40)).max(10).default([]),
    strategy: z
      .preprocess(normalizeStrategyChannels, cmoStrategySaveSchema)
      .superRefine((strategy, ctx) => {
        const live = Object.entries(CMO_CHANNELS)
          .filter(([, channel]) => channel.status === "live")
          .map(([key]) => `${key} (${cmoOfferedFormats(key).join(", ")})`)
          .join("; ");
        const planned = new Set(
          (strategy.channels ?? []).map((channel) => channel.channel),
        );
        (strategy.proposals ?? []).forEach((proposal, index) => {
          const entry = (CMO_CHANNELS as Record<string, { status: string }>)[
            proposal.channel
          ];
          if (entry?.status !== "live" || planned.has(proposal.channel)) {
            ctx.addIssue({
              code: "custom",
              path: ["proposals", index, "channel"],
              message: `Propose only a channel Cuso runs today that the strategy does not use yet: ${live}`,
            });
          }
        });
        (strategy.channels ?? []).forEach((channel, index) => {
          const entry = (CMO_CHANNELS as Record<string, { status: string }>)[
            channel.channel
          ];
          if (entry?.status !== "live") {
            ctx.addIssue({
              code: "custom",
              path: ["channels", index, "channel"],
              message: `Use a channel Cuso runs today: ${live}`,
            });
          }
        });
        (strategy.calendar ?? []).forEach((entry, index) => {
          // Skipped entries from older plans may name retired formats.
          if (
            entry.status !== "skipped" &&
            !isCmoChannelFormat(entry.channel, entry.format) &&
            !isShapedVideoFormat(entry)
          ) {
            ctx.addIssue({
              code: "custom",
              path: ["calendar", index],
              message: `"${entry.channel}" / "${entry.format}" is not something Cuso makes. Use one of: ${live}`,
            });
          }
        });
      }),
  })
  .superRefine((input, ctx) => {
    if (input.part === "pieces") return;
    (input.strategy.calendar ?? []).forEach((entry, index) => {
      if (isShapedVideoCopy(entry))
        ctx.addIssue({
          code: "custom",
          path: ["strategy", "calendar", index],
          message: `${entry.id} is a post Core made from its video's alsoOn: change it with part "pieces", or change alsoOn on ${entry.id.split("@")[0]}.`,
        });
    });
  });

export const CMO_WEEKLY_VERDICTS = [
  "hold",
  "fix",
  "test",
  "investigate",
] as const;

export const CMO_EXPERIMENT_OUTCOMES = [
  "won",
  "lost",
  "inconclusive",
  "none",
] as const;

/**
 * Weekly experiment ledger entry recorded on `report_update(kind: "weekly")`.
 * Grades the previous week's experiment first and records next week's focused
 * test so later weekly reviews and monthly strategy runs can build on results.
 */
export const cmoWeeklyExperimentSchema = z.object({
  priorOutcome: z
    .enum(CMO_EXPERIMENT_OUTCOMES)
    .describe(
      "How last week's experiment turned out before starting a new one: won, lost, inconclusive, or none when there was no prior experiment.",
    ),
  hypothesis: shortText.describe(
    "What you expect the change to improve and why, grounded in this week's numbers.",
  ),
  change: shortText.describe(
    "The exact change being tested next week (at most two variables).",
  ),
  successMetric: shortText.describe(
    "The concrete recorded number and threshold that proves the change worked.",
  ),
});
export type CmoWeeklyExperiment = z.infer<typeof cmoWeeklyExperimentSchema>;

/**
 * An email Cuso writes to the owner on his own (cmo-v40's recovery emails).
 * Core checks it, adds the one button and sends it from his inbox.
 */
export const cmoWriteOwnerEmailInputSchema = z.object({
  subject: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2_000),
});

/**
 * What Cuso reports after a daily run, a weekly review, or a request the
 * owner made in chat. CMO shows each one as a card in the chat.
 */
export const cmoReportUpdateInputSchema = z.object({
  kind: z.enum([
    "daily",
    "weekly",
    "monthly",
    "brand",
    "request",
    "production",
  ]),
  headline: shortText,
  done: z.array(shortText).max(12).default([]),
  /** Concrete next actions only, never status notes such as "awaiting approval". */
  upNext: z.array(shortText).max(12).default([]),
  /** Weekly and monthly: what changed in the strategy; brand: in the Brand Brain. */
  changes: z.array(shortText).max(10).default([]),
  /** Weekly: what the numbers say, or plainly that there are none yet. */
  results: longText.optional(),
  /**
   * Weekly: the call on the week. hold (keep the plan: too few numbers or
   * nothing off), fix (something is broken), test (try one change),
   * investigate (a number moved and the cause is unclear).
   */
  verdict: z.enum(CMO_WEEKLY_VERDICTS).optional(),
  /** Weekly: what the week taught, one line each; next month's plan reads them. */
  learnings: z.array(shortText).max(3).optional(),
  /**
   * Weekly: optional experiment ledger grading last week's experiment and
   * logging next week's single testable change.
   */
  experiment: cmoWeeklyExperimentSchema.optional(),
});
export type CmoReportUpdateInput = z.infer<typeof cmoReportUpdateInputSchema>;

/**
 * Whether Cuso may schedule or publish. The owner approves the strategy once;
 * after that Cuso executes on its own, as long as the CMO subscription is
 * active.
 */
export function cmoMayExecute(input: {
  approved: boolean;
  subscribed: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (!input.approved) {
    return {
      ok: false,
      reason:
        "The owner has not approved the strategy yet. Keep it as a draft and point them to the strategy card.",
    };
  }
  if (!input.subscribed) {
    return {
      ok: false,
      reason:
        "Scheduling and publishing start once the owner subscribes to CMO. Keep it as a draft and say so.",
    };
  }
  return { ok: true };
}

export interface CmoSystemSchedule {
  key:
    | "cmo-daily-run"
    | "cmo-weekly-review"
    | "cmo-monthly-strategy"
    | "cmo-brand-refresh"
    | "cmo-strategy-nudge";
  name: string;
  /** When it runs, in words, for the owner's Settings page. */
  when: string;
  cronExpression: string;
  description: string;
  prompt: string;
}

/**
 * Cuso's routines. They all revolve around the strategy: every one reads it
 * and reports against it. Before the owner approves the strategy nothing
 * executes; Core skips the runs (see the CMO beat packet), and at most one
 * nudge reminds the owner. Cuso never gets a personal assistant's rhythms
 * (stand-up, meeting prep, inbox checks).
 */
export const SOKO_BOT_CMO_SCHEDULES: readonly CmoSystemSchedule[] = [
  {
    key: "cmo-daily-run",
    name: "Daily marketing run",
    when: "Every day at 09:00",
    cronExpression: "0 9 * * *",
    description:
      "Keeps your rolling 7-day queue sharp: finishes anything missing, replies to comments, and adds or swaps timely news, trend, or humor posts.",
    prompt:
      "Daily marketing run, following your daily watch skill. Core keeps your next 7 days written and scheduled on a rolling window; today you keep that queue alive, sharp, and current. Using the packet below (Brand Brain, approved strategy, the next days of the calendar, connected channels, recent posts, plus pre-fetched Today's Industry News & Shifts and Breaking Formats & Trends when present): 1) finish any Social post due in the next 3 days that still lacks its words, its visual (save_strategy part pieces; Core makes the picture or video from it) or, when it needs no picture, its schedule on a connected network, and schedule finished drafts on any network connected since, the way your production skill makes a piece; 2) review Today's Industry News & Shifts and Breaking Formats & Trends in the packet (already verified, so no web taint). When a timely story or breakout format matters to buyers (aiming for 2 to 4 crisp reactive posts per week across primary channels, at most 1 per day), mix self-contained news-sharing / community alerts (NEWS:, BREAKING: for major same-day shifts, or sharing what happened + why it matters) with news-plus-take posts, and NEVER assume readers already saw the headline: add or swap 1 same-day or next-day entry via save_strategy part pieces (status idea, angle news_share or breaking_news for news posts, sharp title, clear claim, brief spelling out who did what in plain English plus the verified source URL so the writer puts the link in firstComment, and why naming the news); the production run makes and schedules it within the hour; 3) then the reply round (reading comments locks social changes for the rest of this run, so it comes after them): list_social_comments, then handle_social_comment for each one, following your comment replies skill; 4) report with report_update kind daily: what you did today, how many comments you answered, any comment that needs the owner (who wrote it and what about), each calendar change the news or trends called for under changes with its source and reason, and what is up next. Create a Task for a Coworker only for work you cannot do well yourself. Then write a crisp note for the owner: if you queued a news reaction, say plainly what happened, include the source URL, what it means for them, and the post you queued; otherwise one short sentence (the card carries the details). When nothing is due, no comment came in, and no news or trend genuinely fits, answer exactly: Nothing to add.",
  },
  {
    key: "cmo-weekly-review",
    name: "Weekly review",
    when: "Mondays at 09:00",
    cronExpression: "0 9 * * 1",
    description:
      "Measures last week with real numbers only and suggests changes to the strategy. Nothing changes until you approve it.",
    prompt:
      "Weekly marketing review, following your measure and improve skill. Using the packet below, the connected sources and list_social_posts or get_social_post where needed: what was published last week and how it performed. Report only numbers a source gave you, each with its source; when there are none, say so plainly. Never present an estimate as a result. Decide the week: hold, fix, test or investigate. Hold is a good answer when the numbers are too few or nothing is off; then change nothing. Otherwise make one to three changes with save_strategy: your changes become a new version, which the owner approves before it runs (the approved strategy keeps running until then). Report with report_update kind weekly: results, verdict, one to three learnings (what the week taught, one line each: next month's strategy reads them), and each change you made. The owner can go back from the card. Then write one short sentence for the owner; the card carries the details.",
  },
  {
    key: "cmo-monthly-strategy",
    name: "Next month's strategy",
    when: "On the 27th at 09:00",
    cronExpression: "0 9 27 * *",
    description:
      "Writes next month's strategy from what worked and what changed. It starts once you approve it.",
    prompt:
      "Monthly strategy. Next month starts soon. Using the packet below (Brand Brain, the current strategy and calendar, the posts of the last weeks and their results), write next month's strategy with save_strategy: set month to next month, keep the calendar entries still due this month, and plan all of next month. Build on what worked and on the weekly learnings in the packet (weeklyLearnings), answer the competitor moves in it (competitorMoves) where they matter to this business, drop what did not, and reflect what changed in the business. Plan one experiment for the month: one change, what you expect it to move, and how you will know. Use only numbers you actually have. Keep the goals unless the owner changed them. Then report with report_update kind monthly: a headline, results (honest, no estimates), and in changes each difference from this month's strategy. Your strategy becomes a new version: the owner approves it before it runs, and the approved strategy keeps running until then. They can change it in chat or go back from the card. Then write one short sentence for the owner.",
  },
  {
    key: "cmo-brand-refresh",
    name: "Brand Brain refresh",
    when: "On the 15th at 08:00",
    cronExpression: "0 8 15 * *",
    description:
      "Re-reads the website and updates the Brand Brain with what changed.",
    prompt:
      "Brand Brain refresh. Re-read the business's website (home, about, products, pricing) and search for recent news about the company. Compare with the Brand Brain in the packet below. If something changed (new product, new pricing, new audience, new claims, a launch, a hire, a funding round), save only the changed profile sections with save_brand_brain, plus the essentials when they change, then report with report_update kind brand: a headline and each change in changes. Write down only what you found. When nothing changed, answer exactly: Nothing to add.",
  },
  {
    key: "cmo-strategy-nudge",
    name: "Strategy reminder",
    when: "Once, two days after a strategy waits for approval",
    cronExpression: "0 10 * * *",
    description:
      "One friendly reminder when the proposed strategy has waited about two days.",
    prompt:
      "Strategy reminder. The strategy you proposed has waited about two days for the owner's approval, and nothing runs until they approve it. Write one or two friendly sentences in the owner's language: what the strategy does first, and that one click on Approve strategy (or a change request in chat) gets you started. Do not call tools. Do not repeat the whole strategy.",
  },
];

const STAND_UP_LINE =
  "Never remind about goals, deadlines or follow-ups: the morning stand-up does that.";
const dreaming = SOKO_BOT_SYSTEM_SCHEDULES.find(
  (schedule) => schedule.key === "dreaming",
);
if (!dreaming?.promptShared?.includes(STAND_UP_LINE))
  throw new Error("The dreaming rhythm changed: reword Cuso's dream");

/**
 * The one assistant rhythm Cuso keeps: the nightly dream, which turns the
 * team's corrections and his own failed tools into lasting rules. It keeps
 * its own key and packet, outside the routines' approval gate, and stays
 * silent like every dream. Cuso has no stand-up, so his dream points to the
 * daily run instead.
 */
export const CMO_DREAMING_SCHEDULE = {
  key: "dreaming",
  name: "Nightly learning",
  when: "Every night at 03:00",
  description:
    "Goes over the day's corrections and anything that went wrong, so he doesn't repeat a mistake. He never messages you about it.",
  cronExpression: dreaming.cronExpression,
  prompt: dreaming.promptShared.replace(
    STAND_UP_LINE,
    "Never remind about goals, deadlines, the strategy or the calendar: your daily run does that.",
  ),
} as const;

/** Every rhythm a CMO bot runs: its routines and the nightly dream. */
export const SOKO_BOT_CMO_RHYTHMS = [
  ...SOKO_BOT_CMO_SCHEDULES,
  CMO_DREAMING_SCHEDULE,
] as const;

/** Routines that do work and so wait for the owner's approval. */
const CMO_EXECUTING_KEYS: ReadonlySet<CmoSystemSchedule["key"]> = new Set([
  "cmo-daily-run",
  "cmo-weekly-review",
  "cmo-monthly-strategy",
]);

const NUDGE_AFTER_MS = 48 * 60 * 60 * 1_000;
const NUDGE_UNTIL_MS = 72 * 60 * 60 * 1_000;

/**
 * Whether a routine has a reason to run now. Executing routines wait for the
 * approved strategy; the refresh needs a Brand Brain; the reminder runs only
 * in the one daily slot 48–72 hours after an unapproved strategy was saved,
 * so the owner gets it at most once per proposal.
 */
export function cmoRoutineSkipReason(
  key: CmoSystemSchedule["key"],
  state: {
    brandBrain: boolean;
    strategySavedAt: Date | null;
    strategyApproved: boolean;
    now: Date;
    /** The owner paused the month in chat (cmo-v44). */
    productionPaused?: boolean;
  },
): string | null {
  if (
    state.productionPaused &&
    (key === "cmo-daily-run" || key === "cmo-weekly-review")
  ) {
    return "the owner paused the month";
  }
  if (CMO_EXECUTING_KEYS.has(key)) {
    return state.strategyApproved ? null : "strategy not approved yet";
  }
  if (key === "cmo-brand-refresh") {
    return state.brandBrain ? null : "no Brand Brain yet";
  }
  if (!state.strategySavedAt || state.strategyApproved) {
    return "no strategy waiting";
  }
  const waited = state.now.getTime() - state.strategySavedAt.getTime();
  return waited >= NUDGE_AFTER_MS && waited < NUDGE_UNTIL_MS
    ? null
    : "not the reminder slot";
}

export function isCmoScheduleKey(
  key: string | null | undefined,
): key is CmoSystemSchedule["key"] {
  return SOKO_BOT_CMO_SCHEDULES.some((schedule) => schedule.key === key);
}

/**
 * The fields a save_strategy call replaces. Tool calls must fill every field,
 * often with empty lists, so only the fields of the named part are taken.
 */
/** Which part a save_strategy call replaces; see CMO_STRATEGY_SAVE_PARTS. */
export function cmoStrategySavePart(input: unknown): CmoStrategySavePart {
  const part = (input as { part?: unknown } | null)?.part;
  return CMO_STRATEGY_SAVE_PARTS.includes(part as CmoStrategySavePart)
    ? (part as CmoStrategySavePart)
    : "all";
}

/** The plan lists a save empties on purpose (never the calendar). */
export function cmoStrategySaveClears(input: unknown): string[] {
  const clear = (input as { clear?: unknown } | null)?.clear;
  return Array.isArray(clear)
    ? clear.filter(
        (key): key is string => typeof key === "string" && key !== "calendar",
      )
    : [];
}

export function parseCmoStrategySave(input: unknown): CmoStrategySave {
  const raw = (input ?? {}) as { part?: unknown; strategy?: unknown };
  const sent = (
    raw.strategy && typeof raw.strategy === "object" ? raw.strategy : {}
  ) as Record<string, unknown>;
  // The other part's fields are filler; they are dropped before checking.
  const { calendar, ...plan } = sent;
  const picked =
    raw.part === "calendar" || raw.part === "pieces"
      ? { calendar }
      : raw.part === "plan"
        ? plan
        : sent;
  const { part, strategy } = cmoSaveStrategyInputSchema.parse({
    ...raw,
    strategy: picked,
  });
  if (part === "calendar" || part === "pieces")
    return { calendar: strategy.calendar ?? [] };
  if (part === "plan") {
    const { calendar: _calendar, ...rest } = strategy;
    return rest;
  }
  if (part === "patch") return patchFields(sent, strategy);
  return strategy;
}

/**
 * A patch keeps only what the call really sent: a field the model filled
 * with an empty list or left without a value is filler, and the plan keeps
 * its own.
 */
function patchFields(
  sent: Record<string, unknown>,
  strategy: CmoStrategySave,
): CmoStrategySave {
  return Object.fromEntries(
    Object.entries(strategy).filter(
      ([key, value]) =>
        key in sent &&
        value !== undefined &&
        !(Array.isArray(value) && value.length === 0),
    ),
  ) as CmoStrategySave;
}
