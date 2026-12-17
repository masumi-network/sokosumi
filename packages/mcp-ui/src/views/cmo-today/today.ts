import { z } from "zod";
import { type CmoMessageKey, ct } from "../../cmo/text.ts";

/**
 * `cuso_get_status`'s overview (Core's `formatCmoMcpStatus`), as far as Today
 * reads it. Other fields pass through; `nextAction` is the agent's, never shown.
 */
export const CmoTodayResult = z.looseObject({
  projectId: z.string(),
  businessName: z.string(),
  websiteUrl: z.string().nullish(),
  stage: z.string(),
  onboardingStep: z.string().nullish(),
  botStatus: z.string().nullish(),
  timeZone: z.string().nullish(),
  learning: z.string().nullish(),
  brandBrainConfirmed: z.boolean().default(false),
  viewerCanApprove: z.boolean().default(false),
  production: z
    .looseObject({
      state: z.string(),
      ready: z.number().default(0),
      total: z.number().default(0),
    })
    .nullish(),
  activeChannels: z
    .array(
      z.looseObject({
        provider: z.string(),
        handle: z.string().nullish(),
        displayName: z.string().nullish(),
      }),
    )
    .default([]),
  waitingDraftCount: z.number().default(0),
  upNext: z
    .array(
      z.looseObject({
        id: z.string(),
        date: z.string(),
        channel: z.string(),
        title: z.string(),
        status: z.string(),
      }),
    )
    .default([]),
});
export type CmoToday = z.infer<typeof CmoTodayResult>;

const STAGE_HEADLINES: Record<string, CmoMessageKey> = {
  awaiting_subscription: "today.stage.awaiting_subscription",
  researching: "today.stage.researching",
  brand_brain_ready: "today.stage.brand_brain_ready",
  planning: "today.stage.planning",
  strategy_ready: "today.stage.strategy_ready",
  producing: "today.stage.producing",
  active: "today.stage.active",
};

/**
 * Whether the owner's next step is paying: an agent sign-up before research
 * (ADR 0088), or a web owner whose strategy is approved (Core's `checkout`).
 */
function waitsForSubscription(data: CmoToday): boolean {
  return (
    data.stage === "awaiting_subscription" || data.onboardingStep === "checkout"
  );
}

/** The one headline: where Cuso stands, in the owner's words. */
export function stageHeadline(data: CmoToday): CmoMessageKey {
  if (waitsForSubscription(data)) return "today.stage.awaiting_subscription";
  if (data.stage === "researching" && data.learning === "failed") {
    return "today.stage.researchFailed";
  }
  // An agent sign-up waits PAUSED for its checkout; that is not a pause.
  if (data.botStatus === "PAUSED" && data.stage !== "awaiting_subscription") {
    return "today.stage.paused";
  }
  return STAGE_HEADLINES[data.stage] ?? "today.stage.active";
}

/** CMO's step markers, as `apps/cmo/src/components/onboarding/step.ts` names them. */
const STEP_KEYS = [
  "research",
  "brand",
  "strategy",
  "subscribe",
  "launch",
] as const;
type StepKey = (typeof STEP_KEYS)[number];
interface HiringStep {
  key: StepKey;
  state: "done" | "current" | "next";
}

/** Core's onboarding step, as CMO's five step markers name it. */
const STEP_OF: Record<string, StepKey> = {
  brandBrain: "brand",
  strategy: "strategy",
  checkout: "subscribe",
  accounts: "launch",
};

/**
 * CMO's step markers (Research, Brand, Strategy, Subscribe, Launch) while Cuso is
 * being hired; none once he is, and none while an agent sign-up waits to pay
 * (ADR 0088): it pays before research starts.
 */
export function hiringSteps(data: CmoToday): HiringStep[] {
  // Before an agent sign-up pays, no step before Subscribe is done: Needs you
  // says what is next, and the markers wait for research.
  if (
    data.onboardingStep === "done" ||
    data.stage === "awaiting_subscription"
  ) {
    return [];
  }
  const current: StepKey =
    data.stage === "researching"
      ? "research"
      : (STEP_OF[data.onboardingStep ?? ""] ?? "brand");
  const at = STEP_KEYS.indexOf(current);
  return STEP_KEYS.map((key, index) => ({
    key,
    state: index < at ? "done" : index === at ? "current" : "next",
  }));
}

export interface Need {
  key: "subscribe" | "research" | "drafts" | "strategy" | "brand" | "connect";
  title: string;
  detail: string;
  action: string;
  /** The CMO page that answers it, under the app's base URL; the view adds the Cuso. */
  path: string;
}

/**
 * What waits for the owner, most urgent first, as Today's "Needs you" lists
 * it. Nothing here approves: each opens the page in CMO (ADR 0077).
 */
export function needsYou(data: CmoToday): Need[] {
  if (waitsForSubscription(data)) {
    return [
      {
        key: "subscribe",
        title: ct("today.needs.subscribe"),
        detail: ct("today.needs.subscribe.detail"),
        action: ct("today.action.subscribe"),
        path: "/",
      },
    ];
  }
  const needs: Need[] = [];
  if (data.waitingDraftCount > 0) {
    needs.push({
      key: "drafts",
      title:
        data.waitingDraftCount === 1
          ? ct("today.needs.drafts.one")
          : ct("today.needs.drafts.other", { count: data.waitingDraftCount }),
      detail: ct("today.needs.drafts.detail"),
      action: ct("today.action.drafts"),
      path: "/calendar",
    });
  }
  if (data.stage === "researching" && data.learning === "failed") {
    needs.push({
      key: "research",
      title: ct("today.needs.research"),
      detail: ct("today.needs.research.detail"),
      action: ct("today.action.research"),
      path: "/brand-brain",
    });
  }
  if (
    data.stage === "brand_brain_ready" &&
    !data.brandBrainConfirmed &&
    data.viewerCanApprove
  ) {
    needs.push({
      key: "brand",
      title: ct("today.needs.brand"),
      detail: ct("today.needs.brand.detail"),
      action: ct("today.action.brand"),
      path: "/brand-brain",
    });
  }
  if (data.stage === "strategy_ready" && data.viewerCanApprove) {
    needs.push({
      key: "strategy",
      title: ct("today.needs.strategy"),
      detail: ct("today.needs.strategy.detail"),
      action: ct("today.action.strategy"),
      path: "/strategy",
    });
  }
  const hired =
    data.onboardingStep === "accounts" || data.onboardingStep === "done";
  if (hired && data.activeChannels.length === 0) {
    needs.push({
      key: "connect",
      title: ct("today.needs.connect"),
      detail: ct("today.needs.connect.detail"),
      action: ct("today.action.connect"),
      path: "/channels",
    });
  }
  return needs;
}

interface MonthLine {
  text: string;
  ready?: number;
  total?: number;
  note?: string;
}

/** The month's one count (design-system.md, Number), or what happens before there is one. */
export function monthLine(data: CmoToday): MonthLine | null {
  const production = data.production;
  if (!production) return null;
  if (production.state === "planning") {
    return { text: ct("today.month.planning") };
  }
  if (production.total === 0) {
    return production.state === "starting"
      ? { text: ct("today.month.starting") }
      : null;
  }
  return {
    text: ct("today.month.made", {
      ready: production.ready,
      total: production.total,
    }),
    ready: production.ready,
    total: production.total,
    ...((production.state === "stuck" || production.state === "blocked") && {
      note: ct("today.month.stuck"),
    }),
  };
}
