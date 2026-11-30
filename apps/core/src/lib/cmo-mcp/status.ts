import { setTimeout as delay } from "node:timers/promises";

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { cmoPaidFor } from "@/services/cmo-billing.service";
import {
  CmoConflictError,
  CmoForbiddenError,
  CmoNotFoundError,
  type Cuso,
  requireCuso,
} from "@/services/cmo-cuso.service";
import {
  type CmoOverview,
  getCmoOverview,
} from "@/services/cmo-overview.service";
import {
  settledTurnStatus,
  TURN_ROW_SELECT,
} from "@/services/soko-bot-turn-progress.service";

import type { CmoMcpCaller } from "./auth";

export const CMO_MCP_STATUS_SECTIONS = [
  "overview",
  "brand_brain",
  "strategy",
  "calendar",
  "production",
  "drafts",
  "channels",
  "billing",
] as const;

export type CmoMcpStatusSection = (typeof CMO_MCP_STATUS_SECTIONS)[number];

export const CMO_MCP_WAIT_TARGETS = [
  "subscription",
  "research",
  "strategy",
  "turn",
  "production",
] as const;

export type CmoMcpWaitTarget = (typeof CMO_MCP_WAIT_TARGETS)[number];

export type CmoMcpStage =
  | "awaiting_subscription"
  | "researching"
  | "brand_brain_ready"
  | "planning"
  | "strategy_ready"
  | "producing"
  | "active";

/**
 * Enforces project-level authorization for every authenticated CMO MCP call:
 * 1. If authenticated with a self-registered `cmo_agent_...` token, strictly
 *    pins access to `caller.boundProjectId`.
 * 2. Calls Core's `requireCuso({ userId, projectId })` to verify organization
 *    membership and live Cuso state.
 */
export async function requireCmoMcpCuso(
  caller: CmoMcpCaller,
  projectId: string,
): Promise<Cuso> {
  if (caller.boundProjectId && caller.boundProjectId !== projectId) {
    throw new CmoForbiddenError(
      "This CMO.xyz agent token is scoped to a different project.",
    );
  }
  return requireCuso({ userId: caller.userId, projectId });
}

/**
 * Prevents Polar-first pending projects from burning LLM tokens before their
 * Polar subscription (or tester credits) activates.
 */
export async function assertCmoMcpPaidForWork(
  cuso: Pick<Cuso, "projectId" | "sokoBotId">,
): Promise<void> {
  const bot = await prisma.sokoBot.findUnique({
    where: { id: cuso.sokoBotId },
    select: { status: true },
  });
  if (bot?.status !== "PAUSED") return;
  const paid = await cmoPaidFor(
    cuso.projectId,
    new Date(),
    createNetworkScope("mainnet"),
  );
  if (!paid.subscribed && !paid.testerCreditsLeft) {
    throw new CmoConflictError(
      "This Cuso is waiting for an active CMO.xyz subscription before running work. Call cuso_get_checkout_link and share the checkoutUrl with the owner, then wait with cuso_wait(target='subscription').",
    );
  }
}

export function isAwaitingInitialSubscription(overview: CmoOverview): boolean {
  return (
    overview.botStatus === "PAUSED" &&
    overview.billing.status !== "active" &&
    !overview.billing.hasTesterCredits &&
    overview.brandBrain === null
  );
}

export function deriveCmoMcpStage(overview: CmoOverview): CmoMcpStage {
  if (isAwaitingInitialSubscription(overview)) {
    return "awaiting_subscription";
  }
  if (!overview.brandBrain) {
    return "researching";
  }
  if (
    overview.work?.kind === "strategy" &&
    overview.work.status === "running"
  ) {
    return "planning";
  }
  if (!overview.approvedStrategy) {
    return overview.strategy ? "strategy_ready" : "brand_brain_ready";
  }
  if (
    overview.production.state === "planning" ||
    overview.production.state === "starting" ||
    overview.production.state === "running"
  ) {
    return "producing";
  }
  return "active";
}

function nextActionForStage(stage: CmoMcpStage, overview: CmoOverview): string {
  switch (stage) {
    case "awaiting_subscription":
      return "Share the Polar checkout URL with the owner (or call cuso_get_checkout_link) and wait with cuso_wait(target='subscription').";
    case "researching":
      return overview.learning === "failed"
        ? "Brand Brain research did not finish. Check recent chat history or retry onboarding."
        : "Cuso is researching the website. Call cuso_wait(target='research') to wait for the Brand Brain.";
    case "brand_brain_ready":
      return overview.cuso.brandBrainConfirmedAt
        ? "Brand Brain is confirmed. Call cuso_strategy_request to build the 4-week marketing strategy."
        : "Review the Brand Brain with the owner, answer open questions via cuso_brand_update, and confirm with action='confirm'.";
    case "planning":
      return "Cuso is writing the 4-week marketing strategy. Call cuso_wait(target='strategy').";
    case "strategy_ready":
      return "Review the strategy and open assumptions with the owner, then call cuso_strategy_approve(confirm=true) once they approve.";
    case "producing":
      return "Cuso is writing posts and generating visuals for the month. Call cuso_wait(target='production') or connect channels via cuso_connect_channel.";
    case "active":
      return overview.drafts.length > 0
        ? `Cuso is active with ${overview.drafts.length} draft(s) waiting for owner approval. Review them with cuso_get_status(section='drafts').`
        : overview.channels.filter((ch) => ch.status === "ACTIVE").length === 0
          ? "Cuso is active, but no social channel is connected yet. Call cuso_connect_channel."
          : "Cuso is active and running on schedule.";
  }
}

export async function requireCmoMcpOverview(
  caller: CmoMcpCaller,
  projectId: string,
): Promise<CmoOverview> {
  await requireCmoMcpCuso(caller, projectId);
  const overview = await getCmoOverview({ userId: caller.userId, projectId });
  if (!overview) {
    throw new CmoNotFoundError("Cuso project was not found.");
  }
  return overview;
}

/**
 * Formats one clean, zero-Sokosumi slice of Cuso's state for MCP tools and
 * `cuso://` resources (omits Sokosumi web URLs such as `connectChannelUrl`).
 */
export function formatCmoMcpStatus(
  overview: CmoOverview,
  section: CmoMcpStatusSection = "overview",
): Record<string, unknown> {
  const stage = deriveCmoMcpStage(overview);
  const base = {
    projectId: overview.cuso.projectId,
    businessName: overview.cuso.businessName,
    websiteUrl: overview.cuso.websiteUrl,
    stage,
    nextAction: nextActionForStage(stage, overview),
  };

  switch (section) {
    case "overview":
      return {
        ...base,
        onboardingStep: overview.onboardingStep,
        botStatus: overview.botStatus,
        timeZone: overview.timeZone,
        learning: isAwaitingInitialSubscription(overview)
          ? "awaiting_subscription"
          : overview.learning,
        activity: overview.activity,
        work: overview.work
          ? {
              kind: overview.work.kind,
              change: overview.work.change,
              status: overview.work.status,
              sectionsSaved: overview.work.sectionsSaved,
              sectionsTotal: overview.work.sectionsTotal,
              recentSteps: overview.work.steps.slice(-5).map((step) => ({
                label: step.label,
                status: step.status,
              })),
            }
          : null,
        brandBrainConfirmed: overview.cuso.brandBrainConfirmedAt !== null,
        hasStrategy: overview.strategy !== null,
        hasApprovedStrategy: overview.approvedStrategy !== null,
        viewerCanApprove: overview.viewerCanApprove,
        subscriptionActive: overview.subscriptionActive,
        billing: {
          tier: overview.billing.tier,
          interval: overview.billing.interval,
          status: overview.billing.status,
          availableCredits: overview.billing.availableCredits,
          periodEnd: overview.billing.periodEnd?.toISOString() ?? null,
          cancelAtPeriodEnd: overview.billing.cancelAtPeriodEnd,
        },
        production: overview.production,
        activeChannels: overview.channels
          .filter((channel) => channel.status === "ACTIVE")
          .map((channel) => ({
            id: channel.id,
            provider: channel.provider,
            handle: channel.externalHandle,
            displayName: channel.displayName,
          })),
        waitingDraftCount: overview.drafts.length,
        upNext: overview.upNext,
        postCounts: overview.posts,
      };

    case "brand_brain":
      return {
        ...base,
        confirmedAt: overview.cuso.brandBrainConfirmedAt?.toISOString() ?? null,
        updatedAt: overview.cuso.brandBrainUpdatedAt?.toISOString() ?? null,
        brandBrain: overview.brandBrain,
        work: overview.work?.kind === "research" ? overview.work : null,
      };

    case "strategy":
      return {
        ...base,
        viewerCanApprove: overview.viewerCanApprove,
        strategyShort: overview.strategyShort,
        strategyCalendarIncomplete:
          overview.strategyCalendarIncomplete ?? false,
        currentVersion: overview.strategyVersions[0]
          ? {
              id: overview.strategyVersions[0].id,
              createdAt: overview.strategyVersions[0].createdAt.toISOString(),
              approvedAt:
                overview.strategyVersions[0].approvedAt?.toISOString() ?? null,
            }
          : null,
        strategy: overview.strategy,
        approvedStrategyId:
          overview.strategyVersions.find((v) => v.approvedAt !== null)?.id ??
          null,
      };

    case "calendar": {
      const activePlan = overview.approvedStrategy ?? overview.strategy;
      return {
        ...base,
        isApprovedPlan: overview.approvedStrategy !== null,
        postRevisions: overview.postRevisions,
        calendar: activePlan?.calendar ?? [],
        upNext: overview.upNext,
        media: overview.media,
      };
    }

    case "production":
      return {
        ...base,
        production: overview.production,
        activity: overview.activity,
        postCounts: overview.posts,
      };

    case "drafts":
      return {
        ...base,
        drafts: overview.drafts.map((draft) => ({
          ...draft,
          scheduledAt: draft.scheduledAt?.toISOString() ?? null,
        })),
      };

    case "channels":
      return {
        ...base,
        channels: overview.channels,
        adProviders: overview.adProviders,
        tiktokEnabled: overview.tiktokEnabled,
        measurement: overview.measurement,
      };

    case "billing":
      return {
        ...base,
        subscriptionActive: overview.subscriptionActive,
        billing: {
          tier: overview.billing.tier,
          interval: overview.billing.interval,
          status: overview.billing.status,
          pendingTier: overview.billing.pendingTier,
          periodEnd: overview.billing.periodEnd?.toISOString() ?? null,
          cancelAtPeriodEnd: overview.billing.cancelAtPeriodEnd,
          availableCredits: overview.billing.availableCredits,
          hasTesterCredits: overview.billing.hasTesterCredits,
          viewerCanManage: overview.billing.viewerCanManage,
        },
      };
  }
}

export interface CmoWaitEvaluation {
  reached: boolean;
  stage: CmoMcpStage;
  progressMessage: string;
  detail: Record<string, unknown>;
  nextAction: string;
}

async function evaluateWaitTarget(input: {
  caller: CmoMcpCaller;
  projectId: string;
  target: CmoMcpWaitTarget;
  turnId?: string;
}): Promise<CmoWaitEvaluation> {
  const overview = await requireCmoMcpOverview(input.caller, input.projectId);
  const stage = deriveCmoMcpStage(overview);
  const nextAction = nextActionForStage(stage, overview);

  if (input.target === "subscription") {
    const paid =
      overview.billing.status === "active" ||
      overview.billing.hasTesterCredits ||
      !isAwaitingInitialSubscription(overview);
    return {
      reached: paid,
      stage,
      progressMessage: paid
        ? "Subscription confirmed; Cuso is ready."
        : "Waiting for Polar subscription confirmation...",
      detail: {
        billingStatus: overview.billing.status,
        tier: overview.billing.tier,
        hasTesterCredits: overview.billing.hasTesterCredits,
        botStatus: overview.botStatus,
      },
      nextAction,
    };
  }

  if (input.target === "research") {
    const done =
      overview.brandBrain !== null ||
      (!isAwaitingInitialSubscription(overview) &&
        (overview.learning === "done" || overview.learning === "failed"));
    const saved = overview.work?.sectionsSaved ?? 0;
    const total = overview.work?.sectionsTotal ?? 0;
    return {
      reached: done,
      stage,
      progressMessage: done
        ? overview.brandBrain
          ? "Brand Brain research finished."
          : "Brand Brain research stopped; inspect recent chat or retry."
        : isAwaitingInitialSubscription(overview)
          ? "Waiting for subscription before research starts..."
          : `Researching business (${saved}/${total || "?"} sections saved)...`,
      detail: {
        learning: isAwaitingInitialSubscription(overview)
          ? "awaiting_subscription"
          : overview.learning,
        hasBrandBrain: overview.brandBrain !== null,
        sectionsSaved: saved,
        sectionsTotal: total,
        activity: overview.activity,
      },
      nextAction,
    };
  }

  if (input.target === "strategy") {
    const running =
      overview.work?.kind === "strategy" && overview.work.status === "running";
    const reached = !running && overview.strategy !== null;
    return {
      reached,
      stage,
      progressMessage: reached
        ? "Marketing strategy is ready for review."
        : "Writing 4-week marketing strategy...",
      detail: {
        hasStrategy: overview.strategy !== null,
        workStatus: overview.work?.status ?? null,
        activity: overview.activity,
        strategyVersionId: overview.strategyVersions[0]?.id ?? null,
      },
      nextAction,
    };
  }

  if (input.target === "production") {
    const terminal =
      overview.production.state === "ready" ||
      overview.production.state === "stuck";
    return {
      reached: terminal,
      stage,
      progressMessage: terminal
        ? overview.production.state === "ready"
          ? "Monthly content production is complete."
          : "Monthly production stopped; check status for details."
        : `Producing month (${overview.production.written}/${overview.production.total} written, ${overview.production.pictured}/${overview.production.needPictures} visuals)...`,
      detail: {
        production: overview.production,
        activity: overview.activity,
      },
      nextAction,
    };
  }

  // target === "turn"
  if (input.turnId) {
    const turn = await prisma.sokoBotTurn.findFirst({
      where: {
        id: input.turnId,
        sokoBotId: overview.cuso.sokoBotId,
      },
      select: TURN_ROW_SELECT,
    });
    if (!turn) {
      throw new CmoNotFoundError("That Cuso turn was not found.");
    }
    const status = await settledTurnStatus(turn);
    const done = status !== "running";
    return {
      reached: done,
      stage,
      progressMessage: done
        ? `Cuso turn finished (${status}).`
        : (overview.activity?.step ?? "Cuso is working on your request..."),
      detail: {
        turnId: input.turnId,
        turnStatus: status,
        activity: overview.activity,
      },
      nextAction,
    };
  }

  const idle = overview.activity === null;
  return {
    reached: idle,
    stage,
    progressMessage: idle
      ? "Cuso finished the current turn."
      : (overview.activity?.step ?? "Cuso is working..."),
    detail: {
      activity: overview.activity,
      botStatus: overview.botStatus,
    },
    nextAction,
  };
}

export interface WaitForCmoTargetOptions {
  caller: CmoMcpCaller;
  projectId: string;
  target: CmoMcpWaitTarget;
  turnId?: string;
  timeoutSeconds?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  onProgress?: (event: {
    progress: number;
    total: number;
    message: string;
  }) => Promise<void> | void;
}

export async function waitForCmoMcpTarget(
  options: WaitForCmoTargetOptions,
): Promise<{
  reached: boolean;
  timedOut: boolean;
  target: CmoMcpWaitTarget;
  stage: CmoMcpStage;
  detail: Record<string, unknown>;
  nextAction: string;
}> {
  const timeoutSeconds = Math.min(
    Math.max(Math.round(options.timeoutSeconds ?? 20), 1),
    25,
  );
  const pollIntervalMs = Math.max(options.pollIntervalMs ?? 2_000, 10);
  const deadline = Date.now() + timeoutSeconds * 1_000;
  const totalSteps = Math.max(
    1,
    Math.ceil((timeoutSeconds * 1_000) / pollIntervalMs),
  );
  let step = 0;

  while (true) {
    const check = await evaluateWaitTarget({
      caller: options.caller,
      projectId: options.projectId,
      target: options.target,
      turnId: options.turnId,
    });
    step += 1;

    if (options.onProgress) {
      await options.onProgress({
        progress: check.reached ? totalSteps : Math.min(step, totalSteps),
        total: totalSteps,
        message: check.progressMessage,
      });
    }

    if (check.reached) {
      return {
        reached: true,
        timedOut: false,
        target: options.target,
        stage: check.stage,
        detail: check.detail,
        nextAction: check.nextAction,
      };
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0 || options.signal?.aborted) {
      return {
        reached: false,
        timedOut: true,
        target: options.target,
        stage: check.stage,
        detail: check.detail,
        nextAction: `Still waiting on ${options.target}. Call cuso_wait again to continue waiting. ${check.nextAction}`,
      };
    }

    const sleepMs = Math.min(pollIntervalMs, remainingMs);
    try {
      await delay(sleepMs, undefined, {
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch {
      return {
        reached: false,
        timedOut: true,
        target: options.target,
        stage: check.stage,
        detail: check.detail,
        nextAction: check.nextAction,
      };
    }
  }
}
