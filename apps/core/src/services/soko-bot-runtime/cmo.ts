import { type Prisma } from "@sokosumi/database";
import {
  CMO_PRODUCTION_TURN_PREFIX,
  cmoStrategySaveClears,
  cmoStrategySavePart,
  cmoUsesGtmChannelWeighting,
  getSokoBotVersion,
  type MarketingStrategyPlan,
  parseCmoStrategySave,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
} from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { ComposioToolError } from "@/clients/social-post-providers/tools";
import { jsonInput } from "@/helpers/prisma-json";
import { cmoRequestedLanguage } from "@/lib/cmo-strategy-language";
import { COMPETITOR_CHECK_MODEL } from "@/lib/competitors/model";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { EMBEDDING_MODEL } from "@/lib/embeddings";
import {
  emitCoreWarning,
  recordCoreWarning,
  runAsBackgroundWork,
  tryUseLogger,
} from "@/lib/evlog";
import { failOpen } from "@/lib/fail-open";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { inflatedCopyProblems } from "@/lib/social-post-writing";
import { commitActionReceipt } from "@/lib/soko-bot/action-receipts";
import { SOKO_BOT_JEV_MODEL } from "@/lib/soko-bot/jev";
import { persistedToolResult } from "@/lib/soko-bot/persisted-value";
import { RuntimeEventLog, runtimeEvent } from "@/lib/soko-bot/turn-loop";
import {
  brandBrainSectionsSaved,
  getBrandBrain,
  parseBrandBrain,
  saveBrandBrain,
} from "@/services/brand-brain.service";
import { scheduleCmoBrandMedia } from "@/services/cmo-brand-media.service";
import {
  COMPETITOR_SEARCHES_CAMPAIGN,
  unreadCompetitorAdKeywords,
} from "@/services/cmo-competitor-keywords.service";
import { syncTrackedCompetitorsFromBrandBrain } from "@/services/cmo-competitors.service";
import {
  CmoNotFoundError,
  cmoSiteAccountNetworks,
  findCusoForBot,
  requireCuso,
  startCmoProduction,
} from "@/services/cmo-cuso.service";
import {
  cmoIndustryLine,
  cmoIndustryPillarProblems,
  cmoReadsIndustry,
  readCmoIndustry,
} from "@/services/cmo-industry.service";
import {
  cmoMakesVariedMonth,
  cmoWritesSceneVisuals,
} from "@/services/cmo-media-maker.service";
import {
  CMO_CALENDAR_REVIEWS_PER_TURN,
  CMO_PLAN_REVIEWS_PER_TURN,
  CMO_WEEKLY_EXTRA_REVIEWS,
  type CmoPlanOfferVerdict,
  type CmoPlanReview,
  cmoCalendarLanguage,
  cmoCalendarRepeats,
  cmoCalendarWeeks,
  cmoDistinctClaims,
  cmoDraftProblems,
  cmoNewNetworkProblems,
  cmoOldReasonProblems,
  cmoPillarFactProblems,
  cmoPillarFacts,
  cmoPlanDrift,
  cmoPlanProblemsSince,
  cmoPointFacts,
  cmoRejectedTermProblems,
  cmoRejectedTerms,
  cmoReplySafety,
  cmoSideChannelFit,
  cmoSpreadPoints,
  cmoStrategyRules,
  cmoTouchedEntryIds,
} from "@/services/cmo-plan-review.service";
import {
  CMO_PRODUCTION_SNAPSHOT_EVENT,
  type CmoProductionTurnSnapshot,
  cmoPraiseOnly,
  cmoProofPoints,
  matchesCmoProductionEntryScope,
} from "@/services/cmo-production.service";
import { reportCmoUpdate } from "@/services/cmo-reports.service";
import {
  cmoSiteFacts,
  readCmoSitePages,
} from "@/services/cmo-site-pages.service";
import {
  cmoTurnExecutesPlan,
  parseCmoProductionTurnApprovedAtMs,
  SOCIAL_POST_UUID_RE,
  saveCmoStrategy,
} from "@/services/cmo-strategy.service";
import {
  approvedMarketingStrategy,
  cmoChangeKind,
  cmoStrategyBrief,
  isMarketingFilePiece,
  parseMarketingPlan,
  parseSocialPostPlanning,
  readMarketingPlan,
  STRATEGY_TURN_PREFIX,
} from "@/services/marketing-strategy.service";
import {
  handleSocialComment,
  SocialCommentRefusedError,
  socialCommentText,
} from "@/services/social-comments.service";
import { trySeedProjectTrendWatchlist } from "@/services/trend-watchlist.service";
import {
  type AuthorizedSokoBotRuntime,
  type ExecuteSokoBotToolInput,
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { actsForOwner } from "./acting-scope";
import { type RuntimeOperations } from "./operations";

/**
 * Cuso's daily reply round, one comment at a time. Replies post on his own
 * runs once the owner approved his plan, or when the owner asks in chat;
 * each passes a safety check first, and a held one goes to the owner.
 */
export async function handleCmoComment(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  input: ExecuteSokoBotToolInput,
) {
  const parsed = SOKO_BOT_TOOL_INPUT_SCHEMAS.handle_social_comment.parse(
    input.input,
  );
  // As with the plan: only the owner's own turns act in the brand's name,
  // and a cancelled or paused turn acts on nothing.
  if (!actsForOwner(authorized)) {
    throw new SokoBotRuntimeAuthorizationError(
      "Only the owner's turns answer comments in the brand's name",
    );
  }
  await prisma.$transaction((tx) =>
    runtime.requireMutationAuthority(tx, authorized, false, input.capability),
  );
  const scope = await runtime.socialCommentScopeOf(authorized);
  try {
    if (parsed.action !== "reply") {
      return await handleSocialComment({
        projectId: scope.projectId,
        commentId: parsed.commentId,
        action: parsed.action,
        note: parsed.note,
      });
    }
    if (!(await runtime.mayActForOwner(authorized)))
      throw new SokoBotRuntimeAuthorizationError(
        "Replies post on your approved daily run or when the owner asks in chat.",
      );
    const comment = await socialCommentText(scope.projectId, parsed.commentId);
    if (comment === null)
      throw new SokoBotRuntimeValidationError("No such comment.");
    if (/[—–]/.test(parsed.reply ?? "")) {
      throw new SokoBotRuntimeValidationError(
        "Rewrite the reply without em dashes or en dashes; use a comma, period, or colon instead.",
      );
    }
    const inflated = inflatedCopyProblems(parsed.reply ?? "");
    if (inflated.length > 0) {
      throw new SokoBotRuntimeValidationError(
        `Rewrite the reply: it ${inflated.join("; it ")}.`,
      );
    }
    const check = await cmoReplySafety({
      brain: parseBrandBrain(scope.brandBrain),
      comment,
      reply: parsed.reply ?? "",
    });
    if (check.costUsd > 0) {
      await prisma.sokoBotTurn.update({
        where: { id: authorized.turn.id },
        data: {
          overheadCostUsdMicros: {
            increment: BigInt(Math.round(check.costUsd * 1_000_000)),
          },
        },
      });
    }
    if (!check.safe) {
      await handleSocialComment({
        projectId: scope.projectId,
        commentId: parsed.commentId,
        action: "owner",
        note: `Held for you. Cuso's draft reply: ${parsed.reply ?? ""}`,
      });
      return {
        status: "owner",
        note: "The safety check held this reply; it now waits for the owner. Mention it in your report.",
      };
    }
    return await handleSocialComment({
      projectId: scope.projectId,
      commentId: parsed.commentId,
      action: "reply",
      reply: parsed.reply,
    });
  } catch (error) {
    if (error instanceof SocialCommentRefusedError)
      throw new SokoBotRuntimeValidationError(error.message);
    if (error instanceof ComposioToolError)
      throw new SokoBotRuntimeValidationError(
        "The network refused this reply. Hand the comment to the owner.",
      );
    throw error;
  }
}

/** Cuso's Brand Brain, strategy and reports, written to his Project. */
/** What a check's model call cost, charged to the turn like its steps. */
export async function chargeCheck(
  input: Pick<ExecuteSokoBotToolInput, "turnId" | "sessionId">,
  modelId: string,
  costUsd: number,
): Promise<void> {
  if (costUsd <= 0) return;
  await new RuntimeEventLog(input.turnId, input.sessionId).append(
    runtimeEvent("step.completed", { modelId, usage: { costUsd } }),
  );
}

/** A plan check that could not run; the save goes on without its gate. */
function planCheckSkipped<T>(
  fallback: T,
  turnId: string,
  check: string,
): (error: unknown) => T {
  return failOpen(
    fallback,
    { operation: "cmo_plan_review", turn: { id: turnId }, planCheck: check },
    {
      message: "A CMO plan check was skipped",
      why: "The check threw, so the strategy was saved without that gate",
      fix: "Read planCheck and the failure fields. Until it runs again, pillars may miss their industry topics or Brand Brain facts.",
    },
  );
}

/**
 * The plan's review while it waits for approval: the strategy skill's hard
 * rules, and whether it sells the main offer. Bounded per turn, so a plan
 * that cannot be fixed still ends. Approved plans are the daily run's to
 * change and are not reviewed.
 */
export async function reviewCmoPlan(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  input: ExecuteSokoBotToolInput,
  plan: {
    /** The version saved is the approved one (pieces of the running plan). */
    approved: boolean;
    projectId: string;
    /** A rhythm or production turn: it built on the approved version. */
    executing: boolean;
    strategy: MarketingStrategyPlan | null;
    planSent: boolean;
    /** This save is part calendar. */
    calendarSent: boolean;
    requestedLanguage?: string;
    /** The version this save landed in. */
    versionId?: string;
  },
): Promise<CmoPlanReview | null> {
  let { strategy } = plan;
  if (!strategy || plan.approved) return null;
  // Only saves that landed count: a refused save saved nothing to review.
  const landedBefore = {
    turnId: authorized.turn.id,
    capability: "save_strategy",
    status: "COMPLETED" as const,
    NOT: { toolCallId: input.toolCallId },
  };
  const saves =
    (await prisma.sokoBotToolCall.count({ where: landedBefore })) + 1;
  // A plan saved in parts lands its calendar last, so calendar saves have
  // their own reviews, however many plan and patch saves came before.
  const reviewed = plan.calendarSent
    ? await prisma.sokoBotToolCall.count({
        // The review, not the input: a calendar's input is too long to keep
        // whole, so its part is not stored.
        where: {
          ...landedBefore,
          result: { path: ["review", "calendar"], equals: true },
        },
      })
    : saves - 1;
  const budget = plan.calendarSent
    ? CMO_CALENDAR_REVIEWS_PER_TURN
    : CMO_PLAN_REVIEWS_PER_TURN;
  // A weekly Cuso saves a long month in four calendar calls first.
  const version = getSokoBotVersion(authorized.turn.versionId);
  const rules = cmoStrategyRules(version.skills);
  const gtmChannelWeighting = cmoUsesGtmChannelWeighting(version);
  const weekly = rules.weekly === true;
  // Jev reads the first saves only; the rule checks cost nothing and run on
  // a few more, so a late save still hears about a repeated title. Past
  // that the review stops, so a plan that cannot be fixed still ends.
  // A cmo-v8 Cuso also fixes his repeated claims in short patches after the
  // month is in: his last saves were past the cap and never heard the list.
  const ruleChecks =
    2 * budget +
    (weekly && plan.calendarSent ? CMO_WEEKLY_EXTRA_REVIEWS : 0) +
    (rules.claims && plan.calendarSent ? CMO_WEEKLY_EXTRA_REVIEWS : 0);
  // The plan this turn built on, as it was before the turn touched it.
  const before =
    (input.cmoBaseVersionId
      ? await prisma.marketingStrategy.findFirst({
          where: {
            id: input.cmoBaseVersionId,
            projectId: plan.projectId,
          },
          select: { plan: true },
        })
      : null) ??
    (plan.executing ? await approvedMarketingStrategy(plan.projectId) : null) ??
    (await prisma.marketingStrategy.findFirst({
      where: {
        projectId: plan.projectId,
        OR: [
          { authorTurnId: null },
          { authorTurnId: { not: authorized.turn.id } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { plan: true },
    }));
  const earlier = parseMarketingPlan(before?.plan);
  // A new month (a plan or finish turn, not an owner's change) is held to
  // the top volume whatever the month before it had.
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: authorized.turn.id },
    select: { clientTurnId: true, userMessage: true, source: true },
  });
  const fresh =
    turn?.clientTurnId?.startsWith(STRATEGY_TURN_PREFIX) === true &&
    cmoChangeKind(turn.clientTurnId) === null &&
    !turn.userMessage.includes("The owner asked: ");
  const midMonthPatch = Boolean(
    !fresh && earlier && earlier.calendar.length > 0,
  );
  // cmo-v8: once the month is in, Core gives each repeated claim's later
  // pieces their own claim on the saved version, on every save: a month of
  // twenty saves once used up the reviews before its fourth week was in.
  // Never on an owner's change to a month: LCX's note about their wallet
  // changed 8 posts, and Core moved 62 others nobody had named. Cuso still
  // hears about each repeat his change brings.
  if (
    !midMonthPatch &&
    rules.claims &&
    plan.versionId &&
    cmoCalendarWeeks(strategy.calendar) >= 4
  ) {
    // Points the month makes too often, across every network: the later
    // pieces move onto points of their own, from the Brand Brain's facts.
    const owner = await prisma.sokoBot.findUnique({
      where: { id: authorized.turn.sokoBotId },
      select: { projectId: true },
    });
    const brain = owner?.projectId
      ? parseBrandBrain((await getBrandBrain(owner.projectId))?.body)
      : null;
    const industry =
      owner?.projectId && cmoReadsIndustry(authorized.turn.versionId)
        ? await readCmoIndustry(owner.projectId).catch(() => null)
        : null;
    const praise = await cmoPraiseOnly(cmoProofPoints(brain));
    await chargeCheck(input, SOKO_BOT_JEV_MODEL, praise.costUsd);
    const facts = [
      ...cmoPointFacts(brain, praise.points),
      ...(industry?.items.map(cmoIndustryLine) ?? []),
    ];
    const spread = await cmoSpreadPoints(strategy.calendar, facts);
    await chargeCheck(input, COMPETITOR_CHECK_MODEL, spread.costUsd);
    if (spread.pieces.size > 0)
      strategy = await withEntries(plan.versionId, spread.pieces, strategy);
    for (let pass = 0; pass < DISTINCT_CLAIM_PASSES; pass++) {
      const distinct = await cmoDistinctClaims(strategy.calendar);
      await chargeCheck(input, COMPETITOR_CHECK_MODEL, distinct.costUsd);
      if (distinct.claims.size === 0) break;
      strategy = await withEntries(
        plan.versionId,
        new Map([...distinct.claims].map(([id, claim]) => [id, { claim }])),
        strategy,
      );
    }
  }
  if (reviewed >= ruleChecks) return null;
  // cmo-v14: a network the business connected is never left out.
  // Its other Cuso's accounts for the same website count too.
  const cuso = rules.channelFit
    ? await findCusoForBot(authorized.turn.sokoBotId)
    : null;
  const connectedNetworks = cuso ? await cmoSiteAccountNetworks(cuso) : [];
  const ownerRequestedSkip = Boolean(
    turn?.userMessage &&
      /\b(?:skip|pause|cancel|clear|drop|hold|stop|no posts?|nothing)\b[^.!?\n]{0,40}\b(?:week\s*[1-4]|this week|next week|final week|last week|rest of the month|holiday|vacation|break)\b|\b(?:week\s*[1-4]|this week|next week|final week|last week|holiday|vacation|break)\b[^.!?\n]{0,40}\b(?:off|paused?|skipped?|cancel(?:led|ed)?|clear(?:ed)?|no posts?|nothing)\b/i.test(
        turn.userMessage,
      ),
  );
  const problems = cmoPlanProblemsSince(strategy, earlier, {
    ...rules,
    fresh,
    ownerRequestedSkip,
    connectedNetworks,
  });
  if (midMonthPatch) problems.push(...cmoOldReasonProblems(strategy));
  // cmo-v8: what the owner's correction rejected is gone from every field.
  if (
    rules.claims &&
    turn &&
    (cmoChangeKind(turn.clientTurnId) !== null || turn.source === "CHAT")
  ) {
    const rejected = await cmoRejectedTerms(
      authorized.turn.id,
      turn.userMessage,
      earlier,
    );
    await chargeCheck(input, COMPETITOR_CHECK_MODEL, rejected.costUsd);
    problems.push(...cmoRejectedTermProblems(strategy, rejected.terms));
  }
  // Titles, stories and claims that say one thing in other words, by
  // meaning; like the rules above, only those this change brought.
  // Embeddings are cached, so the earlier calendar costs nothing new. A
  // cmo-v8 Cuso saves a month in four calendar calls: each of them hears the
  // repeats among the entries it sent, and once all four weeks are in he
  // hears every one. Named all at once on every weekly save, they kept him
  // fixing old weeks and his months came out short.
  const touchedIds = midMonthPatch
    ? cmoTouchedEntryIds(strategy, earlier)
    : null;
  const monthIn = cmoCalendarWeeks(strategy.calendar) >= 4;
  const whole = reviewed < budget || (rules.claims === true && monthIn);
  if (whole || rules.claims) {
    const [repeats, had] = await Promise.all([
      cmoCalendarRepeats(strategy.calendar),
      earlier && earlier.calendar.length > 0
        ? cmoCalendarRepeats(earlier.calendar)
        : { problems: [], costUsd: 0 },
    ]);
    await chargeCheck(input, EMBEDDING_MODEL, repeats.costUsd + had.costUsd);
    const known = new Set(had.problems);
    const sent = sentEntryIds(input.input);
    problems.push(
      ...repeats.problems.filter(
        (problem) =>
          !known.has(problem) &&
          (whole || namesAnyEntry(problem, sent)) &&
          (!touchedIds || namesAnyEntry(problem, touchedIds)),
      ),
    );
  }
  if (reviewed >= budget) {
    return {
      save: saves,
      calendar: plan.calendarSent,
      mainOffer: "skipped",
      problems,
    };
  }
  if (
    !input.cmoLanguageChecked &&
    (plan.calendarSent ||
      (plan.requestedLanguage &&
        (strategy.calendar.length > 0 || strategy.pillars.length > 0)))
  ) {
    const language = await cmoCalendarLanguage(
      strategy,
      earlier,
      plan.requestedLanguage,
    );
    problems.push(...language.problems);
    await chargeCheck(input, SOKO_BOT_JEV_MODEL, language.costUsd);
  }
  // A cmo-v3 side channel serves one buyer: Jev reads its titles against them.
  if (weekly && plan.calendarSent) {
    const fit = await cmoSideChannelFit(
      strategy,
      midMonthPatch ? earlier : null,
    );
    problems.push(...fit.problems);
    await chargeCheck(input, SOKO_BOT_JEV_MODEL, fit.costUsd);
  }
  // Every save, a patch or the calendar too: the rules read the plan as
  // saved, so a patch cannot drop a fix the last review asked for.
  const bot = await prisma.sokoBot.findUnique({
    where: { id: authorized.turn.sokoBotId },
    select: { projectId: true },
  });
  const brain = bot?.projectId
    ? parseBrandBrain((await getBrandBrain(bot.projectId))?.body)
    : null;
  if (rules.everyNetwork && brain)
    problems.push(
      ...cmoNewNetworkProblems(
        strategy,
        brain,
        connectedNetworks,
        midMonthPatch ? earlier : null,
        gtmChannelWeighting ? { gtmChannelWeighting: true } : undefined,
      ),
    );
  // cmo-v21: every pillar is an industry topic resting on the research.
  const topics =
    rules.industryTopics && plan.planSent && bot?.projectId
      ? await cmoIndustryPillarProblems(bot.projectId, strategy, brain).catch(
          planCheckSkipped(null, authorized.turn.id, "industry_pillars"),
        )
      : null;
  if (topics) {
    await chargeCheck(input, COMPETITOR_CHECK_MODEL, topics.costUsd);
    problems.push(...topics.problems);
  }
  // cmo-v20: every pillar rests on at least three Brand Brain facts.
  if (
    !topics &&
    rules.pillarFacts &&
    plan.planSent &&
    brain &&
    bot?.projectId
  ) {
    const pillars = await cmoPillarFacts(
      strategy,
      brain,
      undefined,
      cmoSiteFacts(
        (
          await readCmoSitePages(bot.projectId).catch(
            planCheckSkipped(null, authorized.turn.id, "site_pages"),
          )
        )?.pages ?? [],
      ),
    ).catch(planCheckSkipped(null, authorized.turn.id, "pillar_facts"));
    if (pillars) {
      await chargeCheck(input, COMPETITOR_CHECK_MODEL, pillars.costUsd);
      problems.push(...cmoPillarFactProblems(pillars.pillars));
    }
  }
  let mainOffer: CmoPlanOfferVerdict = "skipped";
  if (plan.planSent && brain) {
    const drift = await cmoPlanDrift({ strategy, brain });
    mainOffer = drift.verdict;
    if (drift.problem) problems.push(drift.problem);
    await chargeCheck(input, SOKO_BOT_JEV_MODEL, drift.costUsd);
  }
  const review = {
    save: saves,
    calendar: plan.calendarSent,
    mainOffer,
    problems,
  };
  tryUseLogger()?.set({
    cmoPlanReview: {
      sokoBotId: authorized.turn.sokoBotId,
      turnId: authorized.turn.id,
      save: saves,
      mainOffer,
      problems: problems.length,
    },
  });
  return review;
}

/** New claims, checked again: a rewrite can land close to another claim. */
const DISTINCT_CLAIM_PASSES = 3;

/** The saved version with these entries' fields replaced; `fallback` when it is gone. */
async function withEntries(
  versionId: string,
  changes: ReadonlyMap<
    string,
    Partial<MarketingStrategyPlan["calendar"][number]>
  >,
  fallback: MarketingStrategyPlan,
): Promise<MarketingStrategyPlan> {
  const version = await prisma.marketingStrategy.findUnique({
    where: { id: versionId },
    select: { plan: true, approvedAt: true },
  });
  const stored = parseMarketingPlan(version?.plan);
  if (!stored || version?.approvedAt) return fallback;
  const plan = {
    ...stored,
    calendar: stored.calendar.map((entry) => {
      const change = changes.get(entry.id);
      return change ? { ...entry, ...change } : entry;
    }),
  };
  await prisma.marketingStrategy.update({
    where: { id: versionId },
    data: { plan: jsonInput(plan) },
  });
  return plan;
}

/** The calendar entries one save_strategy call sends, by id. */
function sentEntryIds(input: unknown): Set<string> {
  const calendar = (input as { strategy?: { calendar?: unknown } } | null)
    ?.strategy?.calendar;
  return new Set(
    Array.isArray(calendar)
      ? calendar.flatMap((entry) => {
          const id = (entry as { id?: unknown } | null)?.id;
          return typeof id === "string" ? [id] : [];
        })
      : [],
  );
}

/** Whether a review problem's list of entries names one of `ids`. */
export function namesAnyEntry(
  problem: string,
  ids: ReadonlySet<string>,
): boolean {
  const named = problem.split(/ (?:say|argue|tell) one /)[0] ?? "";
  return named.split(", ").some((id) => ids.has(id.trim()));
}

export { CMO_PRODUCTION_SNAPSHOT_EVENT, type CmoProductionTurnSnapshot };

/** Loads the production turn's initial start snapshot (version, approval time, post revisions) if recorded. */
export async function loadCmoProductionTurnSnapshot(
  turnId: string,
): Promise<CmoProductionTurnSnapshot | null> {
  const parseEntryIds = (raw: unknown): string[] | undefined =>
    Array.isArray(raw)
      ? raw.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        )
      : undefined;
  if (typeof prisma.sokoBotRuntimeEvent?.findMany === "function") {
    const rows = await prisma.sokoBotRuntimeEvent.findMany({
      where: { turnId, type: CMO_PRODUCTION_SNAPSHOT_EVENT },
      orderBy: [{ startIndex: "asc" }],
      select: { data: true },
    });
    for (const row of rows) {
      const data = row.data as
        | (Partial<CmoProductionTurnSnapshot> & { delta?: unknown })
        | null
        | undefined;
      if (
        data &&
        data.delta !== true &&
        typeof data.versionId === "string" &&
        typeof data.approvedAtMs === "number" &&
        data.postRevisions &&
        typeof data.postRevisions === "object"
      ) {
        const entryIds = parseEntryIds(data.entryIds);
        return {
          versionId: data.versionId,
          approvedAtMs: data.approvedAtMs,
          postRevisions: data.postRevisions,
          ...(entryIds !== undefined ? { entryIds } : {}),
        };
      }
    }
    return null;
  }
  if (typeof prisma.sokoBotRuntimeEvent?.findFirst !== "function") return null;
  const row = await prisma.sokoBotRuntimeEvent.findFirst({
    where: { turnId, type: CMO_PRODUCTION_SNAPSHOT_EVENT },
    orderBy: [{ startIndex: "asc" }],
    select: { data: true },
  });
  const data = row?.data as
    | (Partial<CmoProductionTurnSnapshot> & { delta?: unknown })
    | null
    | undefined;
  if (
    !data ||
    data.delta === true ||
    typeof data.versionId !== "string" ||
    typeof data.approvedAtMs !== "number" ||
    !data.postRevisions ||
    typeof data.postRevisions !== "object"
  ) {
    return null;
  }
  const entryIds = parseEntryIds(data.entryIds);
  return {
    versionId: data.versionId,
    approvedAtMs: data.approvedAtMs,
    postRevisions: data.postRevisions,
    ...(entryIds !== undefined ? { entryIds } : {}),
  };
}

export const SCOPED_CMO_PRODUCTION_REFUSAL =
  "This production run is scoped only to changed calendar entries; leave untouched entries alone.";

/**
 * Enforces `turnSnapshot.entryIds` when a scoped `cmo:production:` run tries to
 * mutate calendar pieces (`save_strategy(part: "pieces")`) or social posts
 * (`update_social_post` / `update_social_posts`), resolving SocialPost UUIDs
 * and persisted `videoOf` links strictly from stored DB state.
 */
export async function assertItemsInCmoProductionScope(input: {
  turnId: string;
  clientTurnId: string | null | undefined;
  items: readonly { id: string }[];
  refusalMessage?: string;
}): Promise<CmoProductionTurnSnapshot | null> {
  if (
    input.items.length === 0 ||
    !input.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX)
  ) {
    return null;
  }
  const snapshot = await loadCmoProductionTurnSnapshot(input.turnId);
  if (snapshot?.entryIds === undefined) {
    return snapshot;
  }
  if (snapshot.entryIds.length === 0) {
    throw new SokoBotRuntimeValidationError(
      input.refusalMessage ?? SCOPED_CMO_PRODUCTION_REFUSAL,
    );
  }
  const normalizeScopeId = (id: string) =>
    SOCIAL_POST_UUID_RE.test(id) ? id.toLowerCase() : id;
  const expandedScope = new Set(snapshot.entryIds.map(normalizeScopeId));
  const itemIds = new Set(input.items.map((item) => normalizeScopeId(item.id)));
  const directMiss = input.items.some(
    (item) => !expandedScope.has(normalizeScopeId(item.id)),
  );
  if (!directMiss) return snapshot;

  const pieceEntryIds = new Map<string, string>();
  const persistedVideoOf = new Map<string, string>();

  if (SOCIAL_POST_UUID_RE.test(snapshot.versionId)) {
    const extraUuidIds = new Set<string>();
    if (typeof prisma.marketingStrategy?.findFirst === "function") {
      const strategyRow = await prisma.marketingStrategy.findFirst({
        where: { id: snapshot.versionId },
        select: { plan: true },
      });
      const plan = parseMarketingPlan(strategyRow?.plan);
      for (const entry of plan?.calendar ?? []) {
        const entryKey = normalizeScopeId(entry.id);
        const postKey = entry.socialPostId
          ? normalizeScopeId(entry.socialPostId)
          : null;
        if (entry.videoOf) {
          const parentKey = normalizeScopeId(entry.videoOf);
          persistedVideoOf.set(entryKey, parentKey);
          if (
            SOCIAL_POST_UUID_RE.test(parentKey) &&
            (itemIds.has(entryKey) ||
              (postKey !== null && itemIds.has(postKey)))
          ) {
            extraUuidIds.add(parentKey);
          }
        }
        if (postKey) {
          pieceEntryIds.set(postKey, entryKey);
          if (expandedScope.has(postKey)) {
            expandedScope.add(entryKey);
          }
          if (
            SOCIAL_POST_UUID_RE.test(postKey) &&
            (expandedScope.has(entryKey) || itemIds.has(postKey))
          ) {
            extraUuidIds.add(postKey);
          }
        }
      }
    }

    if (typeof prisma.socialPost?.findMany === "function") {
      const uuidQueryIds = [
        ...new Set(
          [
            ...snapshot.entryIds,
            ...input.items.map((item) => item.id),
            ...extraUuidIds,
          ]
            .filter((id) => SOCIAL_POST_UUID_RE.test(id))
            .map((id) => id.toLowerCase()),
        ),
      ];
      if (uuidQueryIds.length > 0) {
        const queriedUuids = new Set(uuidQueryIds);
        const ingestPosts = async (ids: string[]) => {
          const rows = await prisma.socialPost.findMany({
            where: {
              marketingStrategyId: snapshot.versionId,
              id: { in: ids },
            },
            select: { id: true, planning: true },
          });
          const parentUuids = new Set<string>();
          for (const post of rows) {
            const postId = normalizeScopeId(post.id);
            const planning = parseSocialPostPlanning(post.planning);
            if (planning?.id) {
              const entryId = normalizeScopeId(planning.id);
              pieceEntryIds.set(postId, entryId);
              if (expandedScope.has(postId)) {
                expandedScope.add(entryId);
              }
            }
            if (planning?.videoOf) {
              const parentId = normalizeScopeId(planning.videoOf);
              persistedVideoOf.set(postId, parentId);
              if (
                SOCIAL_POST_UUID_RE.test(parentId) &&
                !queriedUuids.has(parentId)
              ) {
                parentUuids.add(parentId);
              }
            }
          }
          return [...parentUuids];
        };
        const parentUuids = await ingestPosts(uuidQueryIds);
        if (parentUuids.length > 0) {
          for (const id of parentUuids) queriedUuids.add(id);
          await ingestPosts(parentUuids);
        }
      }
    }
  }

  const outOfScope = input.items.some((item) => {
    const itemKey = normalizeScopeId(item.id);
    const entryKey = pieceEntryIds.get(itemKey);
    const videoOf =
      persistedVideoOf.get(itemKey) ??
      (entryKey ? persistedVideoOf.get(entryKey) : undefined);
    return !matchesCmoProductionEntryScope(
      { id: itemKey, videoOf },
      expandedScope,
      pieceEntryIds,
    );
  });
  if (outOfScope) {
    throw new SokoBotRuntimeValidationError(
      input.refusalMessage ?? SCOPED_CMO_PRODUCTION_REFUSAL,
    );
  }
  return snapshot;
}

async function loadDirectProductionTurnGuards(
  turnId: string,
  sokoBotId: string,
  turn: { clientTurnId: string | null; createdAt?: Date } | null,
): Promise<{
  baseVersionId?: string;
  expectedApprovedAtMs?: number;
  expectedPostRevisions?: Record<string, number>;
  forbidUnexpectedExistingPosts?: boolean;
  expectedPostUnchangedSince?: {
    defaultAt: Date;
    byPostId?: ReadonlyMap<string, Date>;
  };
}> {
  const turnApprovedAtMs = parseCmoProductionTurnApprovedAtMs(
    turn?.clientTurnId,
    sokoBotId,
  );
  const isProductionTurn =
    turn?.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX) ?? false;
  if (!isProductionTurn) {
    return {};
  }
  let baseVersionId: string | undefined;
  let snapshotApprovedAtMs: number | undefined;
  let hasFullStartSnapshot = false;
  const revisions: Record<string, number> = {};
  const ownWriteAt = new Map<string, Date>();

  type TurnReceipt = {
    at: Date;
    seq: number;
    entries: Array<[string, number]>;
  };
  const receipts: TurnReceipt[] = [];

  if (typeof prisma.sokoBotRuntimeEvent?.findMany === "function") {
    const events = await prisma.sokoBotRuntimeEvent.findMany({
      where: { turnId, type: CMO_PRODUCTION_SNAPSHOT_EVENT },
      orderBy: [{ startIndex: "asc" }],
      select: { data: true, createdAt: true, startIndex: true },
    });
    for (const event of events) {
      const data = event.data as
        | (Partial<CmoProductionTurnSnapshot> & {
            delta?: unknown;
            writtenAt?: unknown;
          })
        | null
        | undefined;
      if (
        !data ||
        typeof data.versionId !== "string" ||
        typeof data.approvedAtMs !== "number" ||
        !data.postRevisions ||
        typeof data.postRevisions !== "object"
      ) {
        continue;
      }
      if (data.delta !== true) {
        if (!hasFullStartSnapshot) {
          hasFullStartSnapshot = true;
          baseVersionId = data.versionId;
          snapshotApprovedAtMs = data.approvedAtMs;
          for (const [key, rev] of Object.entries(data.postRevisions)) {
            if (typeof rev === "number") revisions[key] = rev;
          }
        }
      } else {
        baseVersionId ??= data.versionId;
        snapshotApprovedAtMs ??= data.approvedAtMs;
        const parsedWrittenAt =
          typeof data.writtenAt === "string"
            ? new Date(data.writtenAt)
            : undefined;
        const at =
          parsedWrittenAt && !Number.isNaN(parsedWrittenAt.getTime())
            ? parsedWrittenAt
            : event.createdAt;
        const entries = Object.entries(data.postRevisions).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number",
        );
        if (entries.length > 0) {
          receipts.push({ at, seq: event.startIndex, entries });
        }
      }
    }
  } else {
    const snapshot = await loadCmoProductionTurnSnapshot(turnId);
    if (snapshot) {
      hasFullStartSnapshot = true;
      baseVersionId = snapshot.versionId;
      snapshotApprovedAtMs = snapshot.approvedAtMs;
      Object.assign(revisions, snapshot.postRevisions);
    }
  }

  if (typeof prisma.sokoBotToolCall?.findMany === "function") {
    const priorCalls = await prisma.sokoBotToolCall.findMany({
      where: {
        turnId,
        status: "COMPLETED",
        capability: {
          in: [
            "get_social_post",
            "create_social_post",
            "update_social_post",
            "schedule_social_post",
            "cancel_social_post",
          ],
        },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      select: {
        capability: true,
        targetId: true,
        observedVersion: true,
        result: true,
        updatedAt: true,
      },
    });
    for (const [index, call] of priorCalls.entries()) {
      const res = call.result as {
        id?: unknown;
        revision?: unknown;
        planning?: { id?: unknown; videoOf?: unknown } | null;
      } | null;
      const postId =
        typeof res?.id === "string" ? res.id : (call.targetId ?? undefined);
      const rev =
        typeof res?.revision === "number"
          ? res.revision
          : call.observedVersion && /^\d+$/.test(call.observedVersion)
            ? Number(call.observedVersion)
            : undefined;
      if (postId && rev !== undefined) {
        const entries: Array<[string, number]> = [[postId, rev]];
        if (typeof res?.planning?.id === "string" && !res.planning.videoOf) {
          entries.push([res.planning.id, rev]);
        }
        receipts.push({ at: call.updatedAt, seq: index, entries });
      }
    }
  }

  // Apply write and read receipts in chronological order (on same-millisecond
  // ties, higher revisions reflect the later sequential write on that post).
  receipts.sort((left, right) => {
    const timeDelta = left.at.getTime() - right.at.getTime();
    if (timeDelta !== 0) return timeDelta;
    const leftMaxRev = Math.max(...left.entries.map(([, rev]) => rev));
    const rightMaxRev = Math.max(...right.entries.map(([, rev]) => rev));
    if (leftMaxRev !== rightMaxRev) return leftMaxRev - rightMaxRev;
    return left.seq - right.seq;
  });
  for (const receipt of receipts) {
    for (const [key, rev] of receipt.entries) {
      revisions[key] = rev;
      const prevAt = ownWriteAt.get(key);
      if (!prevAt || receipt.at.getTime() >= prevAt.getTime()) {
        ownWriteAt.set(key, receipt.at);
      }
    }
  }

  const hasRevisions = Object.keys(revisions).length > 0;
  return {
    ...(baseVersionId ? { baseVersionId } : {}),
    ...(snapshotApprovedAtMs !== undefined
      ? { expectedApprovedAtMs: snapshotApprovedAtMs }
      : turnApprovedAtMs !== undefined
        ? { expectedApprovedAtMs: turnApprovedAtMs }
        : {}),
    ...(hasRevisions ? { expectedPostRevisions: revisions } : {}),
    ...(hasFullStartSnapshot ? { forbidUnexpectedExistingPosts: true } : {}),
    ...(!hasFullStartSnapshot && turn?.createdAt
      ? {
          expectedPostUnchangedSince: {
            defaultAt: turn.createdAt,
            ...(ownWriteAt.size > 0 ? { byPostId: ownWriteAt } : {}),
          },
        }
      : {}),
  };
}

const SAVE_STRATEGY_REJECTED_REASON_MAX = 400;

function extractSaveStrategyPart(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const part = "part" in raw ? raw.part : undefined;
  return typeof part === "string" && part.length > 0 ? part : undefined;
}

function safeSaveStrategyRejectionReason(error: unknown): string {
  const raw =
    error instanceof ZodError
      ? error.issues
          .map((issue) =>
            issue.path.length > 0
              ? `${issue.path.join(".")}: ${issue.message}`
              : issue.message,
          )
          .join("; ")
      : error instanceof Error
        ? error.message
        : "Validation failed";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "Validation failed";
  return compact.length > SAVE_STRATEGY_REJECTED_REASON_MAX
    ? `${compact.slice(0, SAVE_STRATEGY_REJECTED_REASON_MAX - 3)}...`
    : compact;
}

export async function saveCmoRecord(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  input: ExecuteSokoBotToolInput,
) {
  if (getSokoBotVersion(authorized.turn.versionId).profile !== "cmo") {
    throw new SokoBotRuntimeAuthorizationError(
      "Only a CMO assistant keeps a Brand Brain, strategy and reports",
    );
  }
  // A teammate's turn never sees the plan (no marketing packet), so it may
  // not rewrite it either.
  if (!actsForOwner(authorized)) {
    throw new SokoBotRuntimeAuthorizationError(
      "Only the owner's turns change the Brand Brain, strategy and reports",
    );
  }
  const where = { sokoBotId: authorized.turn.sokoBotId };
  let saveStrategyProjectId: string | null =
    authorized.turn.botProjectId ?? null;
  let saveStrategyPart: string | undefined =
    input.capability === "save_strategy"
      ? extractSaveStrategyPart(input.input)
      : undefined;
  // The write and the cancellation/pause check share one lock, so a
  // cancelled or paused turn's save never lands.
  const write = <T>(save: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
      await runtime.requireMutationAuthority(
        tx,
        authorized,
        false,
        input.capability,
      );
      return save(tx);
    });
  const run = async (): Promise<{
    targetId: string;
    result: Record<string, unknown>;
  }> => {
    switch (input.capability) {
      case "save_brand_brain": {
        const save = SOKO_BOT_TOOL_INPUT_SCHEMAS.save_brand_brain.parse(
          input.input,
        );
        // The Brand Brain is the Project's (ADR 0062): Cuso's own Project.
        const saved = await write(async (tx) => {
          const bot = await tx.sokoBot.findUnique({
            where: { id: authorized.turn.sokoBotId },
            select: { projectId: true },
          });
          if (!bot?.projectId)
            throw new SokoBotRuntimeValidationError(
              "A Brand Brain belongs to a Project, and this bot has none.",
            );
          // A fix turn's brief holds the corrections asked before it.
          const turn = await tx.sokoBotTurn.findUnique({
            where: { id: authorized.turn.id },
            select: { createdAt: true },
          });
          return saveBrandBrain(bot.projectId, save, tx, {
            briefedAt: turn?.createdAt,
            by: "cuso",
          });
        });
        if (save.brandBrain) scheduleCmoBrandMedia(authorized.turn.sokoBotId);
        if (
          save.brandBrain?.competitors !== undefined ||
          save.brandBrain?.reveal !== undefined ||
          save.reveal
        )
          await syncTrackedCompetitorsFromBrandBrain(saved.projectId).catch(
            (error) =>
              recordCoreWarning(
                {
                  operation: "cmo_competitor_sync",
                  project: { id: saved.projectId },
                },
                {
                  message: "Could not fill the tracked competitors",
                  why: "Reading them from the saved Brand Brain threw",
                  fix: "The Brand Brain is saved. The weekly competitor check fills the list again before it runs.",
                },
                { failure: messageSafeErrorFields(error) },
              ),
          );
        if (save.brandBrain || save.reveal) {
          waitUntil(
            runAsBackgroundWork(() =>
              trySeedProjectTrendWatchlist(saved.projectId).catch((error) => {
                emitCoreWarning(
                  {
                    operation: "trend_watchlist_auto_seed",
                    project: { id: saved.projectId },
                    failure: messageSafeErrorFields(error),
                  },
                  {
                    message: "Could not auto-seed Trend Radar watchlist",
                    why: "Watchlist seeding threw after Brand Brain save",
                    fix: "Brand Brain was saved; watchlist seeding retries on the next save or manual add.",
                  },
                );
              }),
            ),
          );
        }
        const stored = parseBrandBrain(saved.body);
        // The owner opens on the reveal and answers the questions next, so
        // essentials without them leave two empty screens.
        const missing = stored
          ? [
              ...(stored.reveal ? [] : ["reveal"]),
              ...(stored.questions.length > 0 ? [] : ["questions"]),
            ]
          : [];
        // A first read in parts ends on this save: no closing step.
        const endTurn = save.brandBrain
          ? (
              await import("@/services/cmo-hiring.service")
            ).cmoResearchEndAnswer(
              {
                clientTurnId:
                  (
                    await prisma.sokoBotTurn.findUnique({
                      where: { id: authorized.turn.id },
                      select: { clientTurnId: true },
                    })
                  )?.clientTurnId ?? null,
                versionId: authorized.turn.versionId,
              },
              stored,
            )
          : undefined;
        return {
          targetId: saved.id,
          result: {
            saved: "brandBrain",
            sections: brandBrainSectionsSaved(saved.body),
            essentials: stored !== null,
            updatedAt: saved.updatedAt?.toISOString(),
            ...(missing.length > 0
              ? {
                  missing,
                  next: `Send ${missing.join(" and ")} with save_brand_brain, on their own (no brandBrain): they add to the essentials you saved.`,
                }
              : {}),
            ...(endTurn ? { endTurn } : {}),
          },
        };
      }
      case "save_strategy": {
        const sent = parseCmoStrategySave(input.input);
        const part = cmoStrategySavePart(input.input);
        saveStrategyPart = part ?? saveStrategyPart;
        const pieces = part === "pieces";
        // A rhythm or production run builds on the approved version.
        const turn = await prisma.sokoBotTurn.findUnique({
          where: { id: authorized.turn.id },
          select: {
            source: true,
            clientTurnId: true,
            createdAt: true,
            userMessage: !pieces,
          },
        });
        const brief =
          !pieces &&
          turn?.userMessage &&
          (turn.source === "CHAT" ||
            turn.clientTurnId?.startsWith(STRATEGY_TURN_PREFIX))
            ? (cmoStrategyBrief(turn.userMessage) ?? turn.userMessage)
            : null;
        const requestedLanguage = brief
          ? cmoRequestedLanguage(brief)
          : undefined;
        const executing = turn ? cmoTurnExecutesPlan(turn) : false;
        if (pieces) {
          await assertItemsInCmoProductionScope({
            turnId: authorized.turn.id,
            clientTurnId: turn?.clientTurnId,
            items: (sent.calendar ?? []).map((entry) => ({
              id: entry.id,
            })),
          });
          const cuso = await requireCuso(where);
          saveStrategyProjectId = cuso.projectId;
          const unread = await unreadCompetitorAdKeywords(
            cuso.projectId,
            sent.calendar ?? [],
          );
          if (unread.length > 0)
            throw new SokoBotRuntimeValidationError(
              `save_strategy saved nothing: an ad on competitor searches takes only keywords research_competitor_keywords returned (the search and its alsoSearchedAs, spelled the same). Not among them: ${unread.join(", ")}. Take them out, or give a general ad its own entry without campaignId "${COMPETITOR_SEARCHES_CAMPAIGN}".`,
            );
        }
        const turnApprovedAtMs = parseCmoProductionTurnApprovedAtMs(
          turn?.clientTurnId,
          authorized.turn.sokoBotId,
        );
        const directProductionGuards =
          pieces && !input.cmoBaseVersionId && !input.cmoExpectedPostRevisions
            ? await loadDirectProductionTurnGuards(
                authorized.turn.id,
                authorized.turn.sokoBotId,
                turn,
              )
            : {};
        const effectiveBaseVersionId =
          input.cmoBaseVersionId ?? directProductionGuards.baseVersionId;
        const effectiveExpectedApprovedAtMs =
          directProductionGuards.expectedApprovedAtMs ?? turnApprovedAtMs;
        const effectiveExpectedPostRevisions =
          input.cmoExpectedPostRevisions ??
          directProductionGuards.expectedPostRevisions;
        let writtenReceipt:
          | { revisions: Record<string, number>; writtenAt: Date }
          | undefined;
        const saved = await write((tx) => {
          writtenReceipt = undefined;
          return saveCmoStrategy(
            where,
            sent,
            {
              turnId: authorized.turn.id,
              ...(requestedLanguage ? { requestedLanguage } : {}),
              part,
              executing,
              ...(effectiveBaseVersionId
                ? { baseVersionId: effectiveBaseVersionId }
                : {}),
              ...(effectiveExpectedApprovedAtMs !== undefined
                ? { expectedApprovedAtMs: effectiveExpectedApprovedAtMs }
                : {}),
              ...(effectiveExpectedPostRevisions
                ? { expectedPostRevisions: effectiveExpectedPostRevisions }
                : {}),
              ...(directProductionGuards.forbidUnexpectedExistingPosts
                ? { forbidUnexpectedExistingPosts: true }
                : {}),
              ...(directProductionGuards.expectedPostUnchangedSince
                ? {
                    expectedPostUnchangedSince:
                      directProductionGuards.expectedPostUnchangedSince,
                  }
                : {}),
              ...(pieces &&
              turn?.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX)
                ? {
                    onWrittenPostRevisions: (written) => {
                      writtenReceipt = written;
                    },
                  }
                : {}),
              ...(input.cmoCandidateId
                ? { candidateId: input.cmoCandidateId }
                : {}),
              clear: cmoStrategySaveClears(input.input),
              pictureKinds: cmoMakesVariedMonth(authorized.turn.versionId),
              sceneVisuals: cmoWritesSceneVisuals(authorized.turn.versionId),
              // A plan, change or patch that breaks a hard rule is refused
              // at save time. A rhythm's save sees only 31 days of the
              // calendar, so the review only advises it.
              rules: !pieces && !executing,
            },
            tx,
          );
        });
        if (
          pieces &&
          turn?.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX) &&
          saved.approvedAt &&
          writtenReceipt &&
          Object.keys(writtenReceipt.revisions).length > 0
        ) {
          await new RuntimeEventLog(authorized.turn.id, input.sessionId)
            .append(
              runtimeEvent(CMO_PRODUCTION_SNAPSHOT_EVENT, {
                versionId: saved.id,
                approvedAtMs: saved.approvedAt.getTime(),
                postRevisions: writtenReceipt.revisions,
                delta: true,
                writtenAt: writtenReceipt.writtenAt.toISOString(),
              }),
            )
            .catch(() => {});
        }
        const approved = saved.approvedAt !== null;
        // Fields sent empty were filler: say they stayed, so nobody reads
        // the call as having cleared them.
        const leftAsSaved = pieces
          ? []
          : Object.entries(sent)
              .filter(
                ([key, value]) =>
                  key !== "changes" &&
                  key !== "calendar" &&
                  !cmoStrategySaveClears(input.input).includes(key) &&
                  (value === "" ||
                    (Array.isArray(value) && value.length === 0)),
              )
              .map(([key]) => key);
        // Pieces that are not Social posts become the Project's Files.
        const filed =
          pieces && approved
            ? await runtime.writeCmoPieceFiles(authorized, saved, sent)
            : 0;
        // Visuals saved in a run: Core starts their pictures now.
        if (pieces && approved && executing) {
          const snapshot = turn?.clientTurnId?.startsWith(
            CMO_PRODUCTION_TURN_PREFIX,
          )
            ? await loadCmoProductionTurnSnapshot(authorized.turn.id)
            : null;
          if (snapshot?.entryIds !== undefined) {
            if (snapshot.entryIds.length > 0) {
              await startCmoProduction(authorized.turn.sokoBotId, {
                onlyForEntryIds: snapshot.entryIds,
              });
            }
          } else {
            const queuedIdeaIds = (sent.calendar ?? [])
              .filter((entry) => entry.status === "idea")
              .map((entry) => entry.id);
            const allSentAreIdeasOrSkips =
              (sent.calendar?.length ?? 0) > 0 &&
              (sent.calendar ?? []).every(
                (entry) =>
                  entry.status === "idea" || entry.status === "skipped",
              );
            if (allSentAreIdeasOrSkips && queuedIdeaIds.length > 0) {
              await startCmoProduction(authorized.turn.sokoBotId, {
                onlyForEntryIds: queuedIdeaIds,
              });
            } else {
              await startCmoProduction(authorized.turn.sokoBotId);
            }
          }
        }
        // A running plan's social pieces are its Social posts.
        const stored = await readMarketingPlan(saved);
        const calendar = stored?.calendar ?? [];
        const review = await runtime.reviewCmoPlan(authorized, input, {
          approved,
          projectId: saved.projectId,
          executing,
          strategy: stored,
          planSent: sent.summary !== undefined,
          calendarSent: part === "calendar",
          requestedLanguage,
          versionId: saved.id,
        });
        // Once the plan runs, the drafts are checked against the copy rules,
        // a filed piece's words as sent (the calendar holds only its file).
        const drafts = approved
          ? await cmoDraftProblems([
              ...calendar,
              ...(sent.calendar ?? []).filter(
                (entry) => isMarketingFilePiece(entry) && Boolean(entry.draft),
              ),
            ])
          : { problems: [], costUsd: 0 };
        await chargeCheck(input, EMBEDDING_MODEL, drafts.costUsd);
        const draftProblems = drafts.problems;
        const written = (entry: (typeof calendar)[number]) =>
          Boolean(entry.draft || entry.fileId);
        // Says which pieces still have no draft.
        const undrafted = calendar
          .filter((entry) => entry.status !== "skipped" && !written(entry))
          .map((entry) => entry.date)
          .sort();
        return {
          targetId: saved.id,
          result: {
            saved: "strategy",
            versionId: saved.id,
            approved,
            ...(approved
              ? {}
              : {
                  upcomingPosts:
                    "unchanged: they follow this version once the owner approves it",
                }),
            updatedAt: saved.updatedAt.toISOString(),
            entries: calendar.length,
            drafted: calendar.filter(written).length,
            ...(filed > 0 ? { filed } : {}),
            ...(leftAsSaved.length > 0 ? { leftAsSaved } : {}),
            undrafted: undrafted.length,
            ...(undrafted[0] ? { firstUndrafted: undrafted[0] } : {}),
            ...(review ? { review } : {}),
            ...(review && review.problems.length > 0
              ? {
                  problems: review.problems,
                  next: "Fix these and save again: part plan for the strategy, part calendar for the calendar.",
                }
              : draftProblems.length > 0
                ? {
                    problems: draftProblems,
                    next: "Rewrite these drafts: the Social posts (by their ids) together in one update_social_posts call, any other piece with save_strategy part pieces.",
                  }
                : {}),
          },
        };
      }
      default: {
        const update = SOKO_BOT_TOOL_INPUT_SCHEMAS.report_update.parse(
          input.input,
        );
        const turn = await prisma.sokoBotTurn.findUnique({
          where: { id: authorized.turn.id },
          select: { clientTurnId: true },
        });
        const record = await write((tx) =>
          reportCmoUpdate(
            {
              sokoBotId: authorized.turn.sokoBotId,
              turnId: authorized.turn.id,
              toolCallId: input.toolCallId,
              update,
              production:
                turn?.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX) ===
                true,
            },
            tx,
          ),
        );
        const { publishChatRoomMessageRealtimeById } = await import(
          "@/helpers/chat-room-message-realtime"
        );
        await publishChatRoomMessageRealtimeById(record.id, "create");
        return {
          targetId: record.id,
          result: {
            reported: record.kind,
            id: record.id,
            revertible: record.previousVersionId !== undefined,
          },
        };
      }
    }
  };
  const { targetId, result } = await run().catch(async (error: unknown) => {
    const isValidationRejection =
      error instanceof SokoBotRuntimeValidationError ||
      error instanceof CmoNotFoundError ||
      (error instanceof HTTPException && error.status === 422) ||
      error instanceof ZodError;
    if (input.capability === "save_strategy" && isValidationRejection) {
      if (!saveStrategyProjectId) {
        saveStrategyProjectId =
          (await requireCuso(where).catch(() => null))?.projectId ?? null;
      }
      recordCoreWarning(
        {
          operation: "cmo_save_strategy_rejected",
          ...(saveStrategyProjectId
            ? { project: { id: saveStrategyProjectId } }
            : {}),
          turn: { id: authorized.turn.id },
        },
        {
          message: "CMO save_strategy rejected with validation error",
          why: "A strategy save failed Core validation rules",
          fix: "Inspect part and reason to see which strategy validation rule rejected the save.",
        },
        {
          part: saveStrategyPart ?? "unknown",
          reason: safeSaveStrategyRejectionReason(error),
        },
      );
    }
    if (
      error instanceof CmoNotFoundError ||
      (error instanceof HTTPException && error.status === 422)
    ) {
      throw new SokoBotRuntimeValidationError(error.message);
    }
    throw error;
  });
  await serializableTransaction(async (tx) => {
    await runtime.requireMutationAuthority(
      tx,
      authorized,
      false,
      input.capability,
    );
    await commitActionReceipt(tx, {
      turnId: authorized.turn.id,
      toolCallId: input.toolCallId,
      actorBotId: authorized.turn.sokoBotId,
      targetId,
      result: persistedToolResult(result, input.capability),
    });
  }, "CMO record changed concurrently");
  return result;
}
