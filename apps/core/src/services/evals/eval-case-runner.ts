import { randomUUID } from "node:crypto";
import {
  applyVersionCapabilities,
  CMO_AB_LINKEDIN_OPENINGS_CASE_ID,
  CMO_MARKETING_COUNCIL_CASE_ID,
  CMO_PLAYBOOKS_SKILL,
  CMO_POST_WITH_PICTURE_SCENARIO_ID,
  CMO_SCOPED_QUIET_DAY_MOVE_CASE_ID,
  cmoReadsPlaybooks,
  cmoUsesGtmChannelWeighting,
  cmoUsesLaunchVideoStorytelling,
  cmoUsesMarketingCouncil,
  cmoUsesTrendRadar,
  cmoUsesWeeklyMetricsAdaptation,
  evaluateScenario,
  getSokoBotVersion,
  isSokoBotSandboxCapability,
  isWritingSkillEnabled,
  type ScenarioCheck,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_PLAYBOOKS_SKILL,
  type SokoBotJudgeVerdict,
  type SokoBotScenario,
  type SokoBotVersion,
  sokoBotReadsPlaybooks,
  WRITING_SKILLS,
} from "@sokosumi/soko-bot";
import { databaseNow } from "@/lib/db/database-now";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import {
  judgeEvalChain,
  judgeEvalScenarioTurn,
} from "@/services/soko-bot-lab-judge.service";
import {
  loadLabScenarioTurn,
  SETTLED_TURN_STATUSES,
  startLabScenarioTurn,
} from "@/services/soko-bot-lab-scenario.service";
import { createSokoBotSchedule } from "@/services/soko-bot-schedule.service";
import {
  followUpCapabilities,
  followUpMessage,
} from "@/services/soko-bot-watches.service";
import {
  type A2aCaseEnd,
  type A2aPoll,
  a2aChecks,
  a2aRoomLog,
  closeA2aWorld,
  endA2aCase,
  isA2aScenario,
  loadA2aChain,
  pollA2aChain,
  prepareA2aCase,
} from "./eval-a2a";
import type { EvalCase } from "./eval-cases";
import type { CmoChatSetup } from "./eval-cmo-cases";
import {
  CHANGE_THEN_DRAFTS_CASE_ID,
  cmoChangeThenDraftsChecks,
} from "./eval-cmo-change-then-drafts";
import {
  COMPETITOR_ADS_CASE_ID,
  COMPETITOR_LANDING_PAGE_CASE_ID,
  competitorAdChecks,
  competitorLandingPageChecks,
} from "./eval-cmo-competitor-ads";
import {
  competitorFeedChecks,
  isCompetitorEvalCase,
  prepareSokoBotCompetitorCase,
  SOKO_BOT_COMPETITOR_CASE_ID,
  sokoBotCompetitorChecks,
} from "./eval-cmo-competitors";
import {
  adsChecks,
  CMO_ADS_CASE_ID,
  CMO_FUNNEL_CASE_ID,
  funnelChecks,
} from "./eval-cmo-funnel";
import {
  partPatchChecks,
  REPORT_HEADLINE_CASE_ID,
  reportHeadlineChecks,
} from "./eval-cmo-report-headline";
import { startCusoRhythmTurn } from "./eval-cmo-rhythm";
import { startCusoRoomMention } from "./eval-cmo-room-mention";
import {
  commentChecks,
  pollCmoCase,
  prepareCmoChatCase,
  startCmoCase,
  styledPictureChecks,
} from "./eval-cmo-runner";
import { cmoSeoReportChecks, isCmoSeoReportCase } from "./eval-cmo-seo-report";
import {
  CMO_SHORT_FORM_CASE_IDS,
  shortFormChecks,
} from "./eval-cmo-short-forms";
import { CMO_SKILL_CASE_IDS, skillChecks } from "./eval-cmo-skills";
import {
  cmoStrategyRequestChecks,
  STRATEGY_REQUEST_CASE_IDS,
} from "./eval-cmo-strategy-request";
import { isCmoTrendCase, trendRadarChecks } from "./eval-cmo-trends";
import {
  cmoAbLinkedInOpeningsChecks,
  cmoScopedQuietDayMoveChecks,
  marketingCouncilChecks,
} from "./eval-cmo-v30-checks";
import { CMO_CORRECTION_CASE_ID, correctionChecks } from "./eval-cmo-variety";
import {
  CMO_WEEKLY_REVIEW_CASE_ID,
  weeklyReviewChecks,
} from "./eval-cmo-weekly-review";
import {
  isContextOnDemandCase,
  prepareContextOnDemandCase,
} from "./eval-context-on-demand";
import {
  dreamCaseNeedsRuleEvidence,
  isDreamCase,
  prepareDreamCase,
} from "./eval-dream";
import {
  type EvalInfrastructureFailure,
  infrastructureCaseOutcome,
  judgeUnlessExcluded,
} from "./eval-infrastructure";
import {
  type EvalLaneRecord,
  resetEvalLaneForSokoBot,
  seedEvalSlack,
  seedEvalXDms,
} from "./eval-lanes.service";
import { isSchedulesCase, prepareSchedulesCase } from "./eval-schedules";
import { seoEvalChecks } from "./eval-seo-checks";
import { isSeoEvalCase, prepareSeoEvalCase } from "./eval-seo-fixtures";
import { pollStandupCase, startStandupCase } from "./eval-standup";
import { pollJourney, startJourney } from "./ownerbench/journey-runner";

/** What a finished case reports; the runner stores it on its result. */
export interface CaseOutcome {
  status: "PASSED" | "FAILED" | "ERROR" | "SKIPPED";
  checks: ScenarioCheck[];
  judge?: SokoBotJudgeVerdict | null;
  judgeModel?: string | null;
  output: Record<string, unknown>;
  error?: string | null;
  turnIds: string[];
  /** Writer and check spend for a case with no bot turns. */
  directCostUsd?: number | null;
}

export type CaseStart =
  | { kind: "started"; turnId: string | null; state: Record<string, unknown> }
  /** The lane's bot is still busy with an earlier turn; try on the next tick. */
  | { kind: "busy" }
  | { kind: "done"; outcome: CaseOutcome };

export type CasePoll =
  | { kind: "waiting" }
  | { kind: "done"; outcome: CaseOutcome };

export interface CaseContext {
  resultId: string;
  /** The first Soko Bot case of the lane in this run: start from the seeded world. */
  firstOfSuite: boolean;
  startedAt: Date;
  /** The judge model for this run; unset, the configured judge. */
  judgeModel?: string;
  /**
   * B8: which wording an owner journey's steps send in this repeat, 0 its
   * own words, 1 or 2 a frozen variant (`journey-variants.ts`). Unset, 0.
   */
  wording?: number;
}

/** A scenario turn may run until its 15-minute deadline, plus the start. */
const SCENARIO_TIMEOUT_MS = 20 * 60_000;
const ACTIVE_TURN_STATUSES = [
  "QUEUED",
  "STARTING",
  "RUNNING",
  "CANCEL_REQUESTED",
] as const;

export function evalClientTurnId(resultId: string): string {
  return `lab:eval:${resultId}`;
}

export async function botIsBusy(sokoBotId: string): Promise<boolean> {
  return (
    (await prisma.sokoBotTurn.count({
      where: { sokoBotId, status: { in: [...ACTIVE_TURN_STATUSES] } },
    })) > 0
  );
}

export function skipped(reason: string): CaseOutcome {
  return {
    status: "SKIPPED",
    checks: [],
    output: {},
    error: reason,
    turnIds: [],
  };
}

export function caseError(
  message: string,
  turnIds: string[] = [],
): CaseOutcome {
  return { status: "ERROR", checks: [], output: {}, error: message, turnIds };
}

/**
 * The follow-up of the lane Cuso's chat turn for `ask`, as the watch sync
 * starts one: a child turn with that turn's tools and Core's brief.
 */
async function startFollowUp(
  trigger: Extract<SokoBotScenario["trigger"], { kind: "follow_up" }>,
  lane: EvalLaneRecord,
  clientTurnId: string,
): Promise<string> {
  const asked = await prisma.sokoBotTurn.findFirst({
    where: {
      sokoBotId: lane.cusoBotId,
      source: "CHAT",
      parentTurnId: null,
      userMessage: trigger.ask,
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, capabilityNames: true, destinationRoomId: true },
  });
  if (!asked)
    throw new Error("No chat turn to follow up: run the case that asks first");
  const capabilities = followUpCapabilities(
    "background_run",
    asked.capabilityNames,
  );
  const started = await sokoBotControlPlane.startTurn({
    network: "mainnet",
    userId: lane.userId,
    workspaceId: lane.workspaceId,
    sokoBotId: lane.cusoBotId,
    clientTurnId,
    message: followUpMessage({ ...trigger, timedOut: false }),
    source: "CHAT",
    presetRoute: {
      route: "DELEGATE_TASK",
      reason: "Follow-up",
      capabilities,
      sandbox: capabilities.some(isSokoBotSandboxCapability),
    },
    background: {
      parentTurnId: asked.id,
      title: "Follow-up",
      destinationRoomId: asked.destinationRoomId,
    },
  });
  return started.turnId;
}

/**
 * Core's recovery email turn on the lane's Cuso, from the case's brief, as
 * the recovery pass starts one. No thread row exists, so nothing is sent.
 */
async function startRecoveryEmail(
  trigger: Extract<SokoBotScenario["trigger"], { kind: "recovery_email" }>,
  lane: EvalLaneRecord,
  clientTurnId: string,
): Promise<string> {
  const { cmoRecoveryTurn } = await import(
    "@/services/cuso-email-asks.service"
  );
  const started = await sokoBotControlPlane.startTurn({
    network: "mainnet",
    userId: lane.userId,
    workspaceId: lane.workspaceId,
    sokoBotId: lane.cusoBotId,
    clientTurnId,
    ...cmoRecoveryTurn(
      {
        threadId: randomUUID(),
        userId: lane.userId,
        stage: trigger.stage,
        number: trigger.number,
        stepStartId: `eval:${clientTurnId}`,
        facts: trigger.facts,
      },
      trigger.earlierSubjects ?? [],
    ),
  });
  return started.turnId;
}

/** Pure check for whether `version` lacks any playbook required by `readsSkills`. */
export function versionLacksPlaybooks(
  readsSkills: readonly string[] | undefined,
  version: Pick<
    SokoBotVersion,
    | "profile"
    | "skills"
    | "gtmChannelWeighting"
    | "weeklyMetricsAdaptation"
    | "trendRadar"
    | "launchVideoStorytelling"
    | "marketingCouncil"
  >,
): boolean {
  if (!readsSkills?.length) return false;
  const playbooksById = new Map(
    WRITING_SKILLS.filter((skill) => skill.group === "playbooks").map(
      (skill) => [skill.id, skill] as const,
    ),
  );
  const requestedPlaybooks = readsSkills
    .map((id) => playbooksById.get(id))
    .filter((skill) => skill !== undefined);
  if (requestedPlaybooks.length === 0) return false;
  const hasPlaybooks =
    cmoReadsPlaybooks(version.skills) || sokoBotReadsPlaybooks(version.skills);
  const optIns = {
    gtmChannelWeighting: cmoUsesGtmChannelWeighting(version),
    weeklyMetricsAdaptation: cmoUsesWeeklyMetricsAdaptation(version),
    trendRadar: cmoUsesTrendRadar(version),
    launchVideoStorytelling: cmoUsesLaunchVideoStorytelling(version),
    marketingCouncil: cmoUsesMarketingCouncil(version),
  };
  return requestedPlaybooks.some((skill) =>
    skill.optInFlag ? !isWritingSkillEnabled(skill, optIns) : !hasPlaybooks,
  );
}

/** A case that reads a playbook the lane's Cuso version does not list. */
/** A case that needs a skill the bot's version does not have. */
export function missingScenarioRequirement(
  scenario: Pick<SokoBotScenario, "needsSkill" | "needsCapability">,
  version: SokoBotVersion,
): string | null {
  if (scenario.needsSkill && !version.skills.includes(scenario.needsSkill))
    return `Needs a version with the ${scenario.needsSkill} skill`;
  if (
    scenario.needsCapability &&
    !applyVersionCapabilities(version, SOKO_BOT_CAPABILITIES).includes(
      scenario.needsCapability,
    )
  )
    return `Needs a version with the ${scenario.needsCapability} tool`;
  return null;
}

async function missingLaneRequirement(
  scenario: SokoBotScenario,
  sokoBotId: string,
): Promise<string | null> {
  if (!scenario.needsSkill && !scenario.needsCapability) return null;
  const bot = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: sokoBotId },
    select: { versionId: true },
  });
  return missingScenarioRequirement(scenario, getSokoBotVersion(bot.versionId));
}

async function lacksPlaybooks(
  scenario: SokoBotScenario,
  sokoBotId: string,
): Promise<boolean> {
  if (!scenario.expect.readsSkills?.length) return false;
  const playbooks = new Set(
    WRITING_SKILLS.filter((skill) => skill.group === "playbooks").map(
      (skill) => skill.id,
    ),
  );
  if (!scenario.expect.readsSkills.some((id) => playbooks.has(id)))
    return false;
  const bot = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: sokoBotId },
    select: { versionId: true },
  });
  return versionLacksPlaybooks(
    scenario.expect.readsSkills,
    getSokoBotVersion(bot.versionId),
  );
}

async function startScenario(
  scenario: SokoBotScenario,
  bot: "soko-bot" | "cuso",
  lane: EvalLaneRecord,
  context: CaseContext,
  prepare?: CmoChatSetup,
): Promise<CaseStart> {
  const sokoBotId = bot === "cuso" ? lane.cusoBotId : lane.sokoBotId;
  const clientTurnId = evalClientTurnId(context.resultId);
  const seoCase = bot === "soko-bot" && isSeoEvalCase(scenario.id);
  if (seoCase) {
    const previous = await prisma.sokoBotTurn.findFirst({
      where: { sokoBotId, clientTurnId },
      select: { id: true },
    });
    if (previous) {
      const saved = await prisma.evalResult.findUniqueOrThrow({
        where: { id: context.resultId },
        select: { state: true },
      });
      return {
        kind: "started",
        turnId: previous.id,
        state:
          saved.state &&
          typeof saved.state === "object" &&
          !Array.isArray(saved.state)
            ? saved.state
            : {},
      };
    }
  }
  if (await botIsBusy(sokoBotId)) return { kind: "busy" };
  const missing = await missingLaneRequirement(scenario, sokoBotId);
  if (missing) return { kind: "done", outcome: skipped(missing) };
  if (await lacksPlaybooks(scenario, sokoBotId))
    return {
      kind: "done",
      outcome: skipped(
        bot === "cuso"
          ? `Needs a Cuso version with the playbooks (${CMO_PLAYBOOKS_SKILL})`
          : `Needs a Soko Bot version with the playbooks (${SOKO_BOT_PLAYBOOKS_SKILL})`,
      ),
    };
  if (dreamCaseNeedsRuleEvidence(scenario.id)) {
    const { versionId } = await prisma.sokoBot.findUniqueOrThrow({
      where: { id: sokoBotId },
      select: { versionId: true },
    });
    if (!getSokoBotVersion(versionId).dreamChecks)
      return {
        kind: "done",
        outcome: skipped("Needs a version whose dreams keep rule evidence"),
      };
  }
  let state: Record<string, unknown> = prepare
    ? await prepareCmoChatCase(lane, prepare)
    : {};
  if (bot === "soko-bot" && (context.firstOfSuite || scenario.setup))
    await resetEvalLaneForSokoBot(lane);
  if (scenario.setup?.xDms) await seedEvalXDms(lane, scenario.setup.xDms);
  if (scenario.setup?.slack) await seedEvalSlack(lane, scenario.setup.slack);
  for (const schedule of scenario.setup?.schedules ?? [])
    await createSokoBotSchedule({
      network: "mainnet",
      userId: lane.userId,
      workspaceId: lane.workspaceId,
      sokoBotId,
      timezone: "Europe/Berlin",
      ...schedule,
    });
  if (scenario.id === SOKO_BOT_COMPETITOR_CASE_ID)
    await prepareSokoBotCompetitorCase(lane);
  if (bot === "soko-bot" && isSchedulesCase(scenario.id))
    await prepareSchedulesCase(lane, scenario.id);
  if (isDreamCase(scenario.id)) await prepareDreamCase(lane, scenario.id);
  if (bot === "soko-bot" && isContextOnDemandCase(scenario.id))
    await prepareContextOnDemandCase(lane, scenario.id);
  if (bot === "soko-bot" && isA2aScenario(scenario))
    state = { ...state, ...(await prepareA2aCase(lane, scenario)) };
  if (seoCase) {
    const prepared = await prepareSeoEvalCase(lane, scenario, context.resultId);
    scenario = prepared.scenario;
    state = { ...state, ...prepared.state };
  }
  const turnId =
    bot === "cuso"
      ? scenario.trigger?.kind === "follow_up"
        ? await startFollowUp(scenario.trigger, lane, clientTurnId)
        : scenario.trigger?.kind === "recovery_email"
          ? await startRecoveryEmail(scenario.trigger, lane, clientTurnId)
          : scenario.cusoRhythm
            ? await startCusoRhythmTurn(lane, scenario.cusoRhythm)
            : scenario.askedInRoomBy
              ? await startCusoRoomMention(lane, {
                  asker: scenario.askedInRoomBy,
                  content: scenario.prompt,
                  clientMessageId: clientTurnId,
                  ...(scenario.viaEmail ? { viaEmail: true } : {}),
                })
              : (
                  await sokoBotControlPlane.startTurn({
                    network: "mainnet",
                    userId: lane.userId,
                    workspaceId: lane.workspaceId,
                    sokoBotId,
                    clientTurnId,
                    message: scenario.prompt,
                  })
                ).turnId
      : await startLabScenarioTurn(
          scenario,
          {
            bot: { id: sokoBotId, userId: lane.userId },
            workspaceId: lane.workspaceId,
          },
          clientTurnId,
        );
  return { kind: "started", turnId, state };
}

/** What the admin page shows of a scenario turn: the answer and the tools in order. */
function scenarioOutput(
  turn: Pick<
    Awaited<ReturnType<typeof loadLabScenarioTurn>>,
    "finalAnswer" | "route" | "status" | "errorKind" | "toolCalls"
  >,
) {
  return {
    answer: turn.finalAnswer,
    route: turn.route,
    turnStatus: turn.status,
    errorKind: turn.errorKind,
    tools: turn.toolCalls.map((call) => ({
      capability: call.capability,
      status: call.status,
      input: call.input,
    })),
  };
}

async function pollScenario(
  scenario: SokoBotScenario,
  turnId: string,
  lane: EvalLaneRecord,
  context: CaseContext,
  state: unknown,
): Promise<CasePoll> {
  if (isA2aScenario(scenario))
    return pollA2aScenario(scenario, turnId, lane, context);
  const turn = await loadLabScenarioTurn(turnId);
  if (!SETTLED_TURN_STATUSES.includes(turn.status)) {
    if (
      (await databaseNow()).getTime() - context.startedAt.getTime() <
      SCENARIO_TIMEOUT_MS
    )
      return { kind: "waiting" };
    await sokoBotControlPlane
      .cancelTurn(lane.userId, turnId)
      .catch(() => undefined);
    return {
      kind: "done",
      outcome: caseError("The turn did not settle in 20 minutes", [turnId]),
    };
  }
  const infrastructure = infrastructureCaseOutcome(
    turnId,
    turn,
    scenarioOutput(turn),
  );
  if (infrastructure) return { kind: "done", outcome: infrastructure };
  const result = evaluateScenario(scenario, turn);
  if (isSeoEvalCase(scenario.id)) {
    const checks = await seoEvalChecks(scenario.id, lane, turn, state);
    result.checks.push(...checks);
    result.total += checks.length;
    result.passed += checks.filter((check) => check.pass).length;
  }
  const comments = (state as { comments?: Record<string, string> } | null)
    ?.comments;
  if (comments) {
    const extra = commentChecks(turn.toolCalls, comments);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (isCompetitorEvalCase(scenario.id)) {
    const extra = await competitorFeedChecks(
      lane,
      scenario.id,
      context.startedAt,
    );
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === COMPETITOR_ADS_CASE_ID) {
    const extra = await competitorAdChecks(lane);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_ADS_CASE_ID) {
    const extra = await adsChecks(lane);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_WEEKLY_REVIEW_CASE_ID) {
    const extra = weeklyReviewChecks(
      turn.toolCalls,
      turn.finalAnswer ?? "",
      context.startedAt,
    );
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (CMO_SKILL_CASE_IDS.includes(scenario.id)) {
    const extra = await skillChecks(scenario.id, turnId);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (CMO_SHORT_FORM_CASE_IDS.includes(scenario.id)) {
    const extra = await shortFormChecks(scenario.id, turnId);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_CORRECTION_CASE_ID) {
    const extra = await correctionChecks(lane);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_FUNNEL_CASE_ID) {
    const extra = await funnelChecks(lane);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === COMPETITOR_LANDING_PAGE_CASE_ID) {
    const extra = await competitorLandingPageChecks(lane);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === SOKO_BOT_COMPETITOR_CASE_ID) {
    const extra = await sokoBotCompetitorChecks(lane);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CHANGE_THEN_DRAFTS_CASE_ID) {
    const extra = await cmoChangeThenDraftsChecks(lane, context.startedAt);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (STRATEGY_REQUEST_CASE_IDS.includes(scenario.id)) {
    const extra = await cmoStrategyRequestChecks(scenario.id, lane, turnId);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === REPORT_HEADLINE_CASE_ID) {
    const extra = [
      ...(await reportHeadlineChecks(lane, context.startedAt)),
      ...partPatchChecks(turn.toolCalls, turn.finalAnswer ?? ""),
    ];
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (isCmoSeoReportCase(scenario.id)) {
    const extra = await cmoSeoReportChecks(
      lane,
      scenario.id,
      context.startedAt,
      turn.finalAnswer ?? "",
    );
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_POST_WITH_PICTURE_SCENARIO_ID) {
    const extra = await styledPictureChecks(lane, context.startedAt);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (isCmoTrendCase(scenario.id)) {
    const trendPostId =
      state !== null &&
      typeof state === "object" &&
      "trendPostId" in state &&
      typeof state.trendPostId === "string"
        ? state.trendPostId
        : undefined;
    const extra = trendRadarChecks({
      caseId: scenario.id,
      toolCalls: turn.toolCalls,
      trendPostId,
    });
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_MARKETING_COUNCIL_CASE_ID) {
    const extra = marketingCouncilChecks({
      toolCalls: turn.toolCalls,
      finalAnswer: turn.finalAnswer ?? "",
    });
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_AB_LINKEDIN_OPENINGS_CASE_ID) {
    const extra = await cmoAbLinkedInOpeningsChecks(
      lane,
      context.startedAt,
      turn.toolCalls,
    );
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  if (scenario.id === CMO_SCOPED_QUIET_DAY_MOVE_CASE_ID) {
    const extra = await cmoScopedQuietDayMoveChecks(lane, turnId);
    result.checks.push(...extra);
    result.total += extra.length;
    result.passed += extra.filter((check) => check.pass).length;
  }
  const graded = await judgeUnlessExcluded([turnId], scenarioOutput(turn), () =>
    judgeEvalScenarioTurn(turnId, scenario, context.judgeModel).catch(
      (error: unknown) => {
        // The eval cron, or an admin's tick request.
        recordCoreWarning(
          { operation: "eval_tick" },
          {
            message:
              "Could not judge an eval turn, so it is scored by its checks alone",
            why: "Judging the turn threw",
          },
          // An array: one tick judges a turn per lane. Only safe fields: the
          // judge reads the turn's messages, and its error can quote them.
          {
            evalJudgeFailures: [{ turnId, ...messageSafeErrorFields(error) }],
          },
        );
        return null;
      },
    ),
  );
  if ("excluded" in graded) return { kind: "done", outcome: graded.excluded };
  const judged = graded.judged;
  const passed =
    result.passed === result.total && judged?.verdict.verdict !== "fail";
  return {
    kind: "done",
    outcome: {
      status: passed ? "PASSED" : "FAILED",
      checks: result.checks,
      judge: judged?.verdict ?? null,
      judgeModel: judged?.model ?? null,
      output: scenarioOutput(turn),
      turnIds: [turnId],
    },
  };
}

/** An agent-to-agent case: the whole chain of turns, checked and judged as one. */
async function pollA2aScenario(
  scenario: SokoBotScenario,
  turnId: string,
  lane: EvalLaneRecord,
  context: CaseContext,
): Promise<CasePoll> {
  const step = await pollA2aChain({
    scenario,
    firstTurnId: turnId,
    lane,
    startedAt: context.startedAt,
  });
  if (step.kind === "waiting") return step;
  // Every exit ends the case first: nothing of it may still run, post or
  // cost once it is scored, and its world closes whatever happens next.
  try {
    const end = await endA2aCase(step.turnIds);
    return {
      kind: "done",
      outcome: await a2aOutcome(scenario, step, end, lane, context),
    };
  } finally {
    await closeA2aWorld(lane);
  }
}

function a2aInfrastructureError(
  infrastructure: EvalInfrastructureFailure,
  end: A2aCaseEnd,
): CaseOutcome {
  return {
    status: "ERROR",
    checks: [],
    output: {
      infrastructure,
      notExecuted: false,
      ...(end.unsettled.length
        ? { unsettledTurnIds: end.unsettled, caseTurnIds: end.scope.turnIds }
        : {}),
    },
    error: `${infrastructure.message}: ${infrastructure.detail}`,
    turnIds: end.scope.turnIds,
  };
}

async function a2aOutcome(
  scenario: SokoBotScenario,
  step: Exclude<A2aPoll, { kind: "waiting" }>,
  end: A2aCaseEnd,
  lane: EvalLaneRecord,
  context: CaseContext,
): Promise<CaseOutcome> {
  if (step.kind === "undelivered")
    return a2aInfrastructureError(
      {
        code: "chat_delivery_failed",
        stopsRun: false,
        message: "A chat message of the case was never delivered",
        detail: step.detail,
      },
      end,
    );
  // Still running after the wait: its score and cost would be read too early.
  if (end.unsettled.length)
    return a2aInfrastructureError(
      {
        code: "case_unsettled",
        stopsRun: false,
        message: "The case's turns were still running after it was cancelled",
        detail: end.unsettled.join(", "),
      },
      end,
    );
  const { turnIds, timedOut } = step;
  const { scope } = end;
  const { turns, merged } = await loadA2aChain(turnIds);
  const output = {
    ...scenarioOutput(merged),
    chain: turns.map((turn, index) => ({
      turnId: turnIds[index],
      status: turn.status,
      answer: turn.finalAnswer,
      tools: turn.toolCalls.map((call) => call.capability),
    })),
  };
  const infrastructure = infrastructureCaseOutcome(turnIds[0]!, merged, output);
  if (infrastructure) return { ...infrastructure, turnIds: scope.turnIds };
  const result = evaluateScenario(scenario, merged);
  const extra = await a2aChecks({
    scenario,
    lane,
    startedAt: context.startedAt,
    turnIds,
    timedOut,
  });
  result.checks.push(...extra);
  result.total += extra.length;
  result.passed += extra.filter((check) => check.pass).length;
  const roomLog = await a2aRoomLog(lane, context.startedAt, scope);
  await closeA2aWorld(lane);
  const graded = await judgeUnlessExcluded(
    scope.turnIds,
    { ...output, roomLog },
    () =>
      judgeEvalChain(turnIds, scenario, roomLog, context.judgeModel).catch(
        (error: unknown) => {
          recordCoreWarning(
            { operation: "eval_tick" },
            {
              message:
                "Could not judge an eval chain, so it is scored by its checks alone",
              why: "Judging the chain threw",
            },
            {
              evalJudgeFailures: [
                { turnId: turnIds.at(-1), ...messageSafeErrorFields(error) },
              ],
            },
          );
          return null;
        },
      ),
  );
  if ("excluded" in graded) return graded.excluded;
  const judged = graded.judged;
  const passed =
    result.passed === result.total && judged?.verdict.verdict !== "fail";
  return {
    status: passed ? "PASSED" : "FAILED",
    checks: result.checks,
    judge: judged?.verdict ?? null,
    judgeModel: judged?.model ?? null,
    output: { ...output, roomLog },
    turnIds: scope.turnIds,
  };
}

export async function startEvalCase(
  evalCase: EvalCase,
  lane: EvalLaneRecord,
  context: CaseContext,
): Promise<CaseStart> {
  if (evalCase.requires)
    return {
      kind: "done",
      outcome: skipped(
        evalCase.requires === "mailbox"
          ? "Needs a connected mailbox and calendar"
          : "Meta ads are not offered",
      ),
    };
  if (evalCase.kind === "scenario")
    return startScenario(
      evalCase.scenario,
      evalCase.bot,
      lane,
      context,
      evalCase.prepare,
    );
  if (evalCase.kind === "standup")
    return startStandupCase(evalCase.setup, lane);
  if (evalCase.kind === "journey")
    return startJourney(evalCase.journey, lane, context);
  return startCmoCase(evalCase, lane, context);
}

export async function pollEvalCase(
  evalCase: EvalCase,
  lane: EvalLaneRecord,
  result: { turnId: string | null; state: unknown },
  context: CaseContext,
): Promise<CasePoll> {
  if (evalCase.kind === "scenario") {
    if (!result.turnId)
      return { kind: "done", outcome: caseError("The case has no turn") };
    return pollScenario(
      evalCase.scenario,
      result.turnId,
      lane,
      context,
      result.state,
    );
  }
  if (evalCase.kind === "standup")
    return pollStandupCase(evalCase.setup, lane, result.state);
  if (evalCase.kind === "journey")
    return pollJourney(evalCase.journey, lane, result.state, context);
  return pollCmoCase(evalCase, lane, result, context);
}
