import type { SokoBotTurnStatus } from "@sokosumi/database";
import {
  CMO_PRODUCTION_TURN_PREFIX,
  type SokoBotVersion,
  type TurnClassification,
} from "@sokosumi/soko-bot";
import {
  cmoStrategyStepTurn,
  STRATEGY_TURN_PREFIX,
} from "@/services/marketing-strategy.service";
import type { ReasoningEffort } from "./reasoning-effort";

/**
 * Why a turn runs on the model it does. Stored on the turn beside `modelId`.
 * `default` is the version's own model; every other reason is its stronger
 * or wake model.
 */
export type TurnModelReason =
  | "default"
  | "brand_brain"
  | "strategy"
  | "background_run"
  | "orchestration"
  | "creative_or_multi_step"
  | "complex"
  | "complex_thread"
  | "owner_chat"
  | "owner_followup"
  | "owner_schedule"
  | "post_rewrite"
  | "cmo_production";

const CMO_ONBOARDING_TURN_PREFIX = "cmo:onboarding:";
const CMO_BRAND_REFRESH_SYSTEM_KEY = "cmo-brand-refresh";

/**
 * Whether a turn builds or refreshes the CMO Brand Brain: initial onboarding
 * (`cmo:onboarding:*`) or the monthly `cmo-brand-refresh` schedule.
 */
export function isCmoBrandBrainTurn(
  clientTurnId: string,
  presetSystemKey?: string | null,
): boolean {
  return (
    clientTurnId.startsWith(CMO_ONBOARDING_TURN_PREFIX) ||
    presetSystemKey === CMO_BRAND_REFRESH_SYSTEM_KEY ||
    clientTurnId.startsWith(`schedule:${CMO_BRAND_REFRESH_SYSTEM_KEY}:`)
  );
}

/**
 * Whether `clientTurnId` is a CMO month-review rewrite run (single or chunked:
 * `cmo:production:<botId>:<approvedAtMs>:review:<ready>` or `…:<chunk>`).
 */
export function isCmoMonthReviewRewriteTurn(clientTurnId: string): boolean {
  return (
    clientTurnId.startsWith(CMO_PRODUCTION_TURN_PREFIX) &&
    /:review:\d+(?::\d+)?$/.test(clientTurnId)
  );
}

const STRONG_REASONS: ReadonlySet<string> = new Set<TurnModelReason>([
  "orchestration",
  "creative_or_multi_step",
  "complex",
  "complex_thread",
]);

/**
 * Jev's COMPLEX share at or above which a chat turn goes up. Calibrated on
 * 120 hand-labelled production chat turns (2026-11-21): with the rules
 * below, 73% of complex turns go up, and 2 of 43 simple ones.
 * Those figures predate the winning-label and creative work signals.
 */
export const MIN_COMPLEX_PROBABILITY = 0.5;
/** A follow-up this soon after a strong turn may be the same conversation. */
export const COMPLEX_THREAD_WINDOW_MS = 30 * 60_000;
/**
 * …when Jev reads it as pointing back at it. Without this, an unrelated
 * question minutes after a complex one stayed up (7 of 18 eval cases).
 */
export const MIN_REFERS_TO_EARLIER = 0.7;

export interface TurnModelInput {
  recovery?: boolean;
  version: Pick<
    SokoBotVersion,
    | "model"
    | "strongModel"
    | "wakeModel"
    | "profile"
    | "strongOwnerChat"
    | "strongOwnerFollowUps"
    | "selectiveOwnerWakes"
    | "strongPostWriter"
  >;
  clientTurnId: string;
  /** Core wrote the turn's route itself: a rhythm, a sync or a CMO step. */
  preset: boolean;
  /** Built-in schedule/rhythm key on `presetRoute` (e.g. `"cmo-brand-refresh"`). */
  presetSystemKey?: string | null;
  /** Set for a run another turn started (`start_background_run`, CMO production). */
  background: boolean;
  /**
   * Direct top-level human CHAT turn (not preset, background, schedule/event/
   * ingest, bot-to-bot, or a teammate on a personal bot).
   */
  ownerChat?: boolean;
  /**
   * Owner-request follow-up wake (`event:*` Coworker/Job reply or decline, or
   * `watch:*` follow-up tied to an owner's active request; never system
   * rhythms, mail syncs, or CMO production runs).
   */
  ownerFollowUp?: boolean;
  /**
   * True when an owner-originated `event:*` delegation wake carries either a
   * `COMPLETED` change with a non-empty pending `followUp` plan or a
   * `DECLINED` / `FAILED` change needing grounded decline-option handling.
   * Checked when `version.selectiveOwnerWakes` is enabled so cancellations,
   * no-followUp completions, and status pings stay on `version.model`.
   */
  ownerWakeEligibleFollowUp?: boolean;
  /**
   * Owner-authored non-system schedule run (`schedule.systemKey === null`;
   * never built-in dreaming, stand-up, briefing, or CMO system rhythms).
   */
  ownerSchedule?: boolean;
  creativeOrMultiStepProbability?: number;
  /** Jev's complexity label for a chat turn; Core-started turns have none. */
  classification: Pick<TurnClassification, "route" | "complexity" | "signals">;
  /** The bot's last foreground chat turn for the same person, if any. */
  previous: {
    modelReason: string | null;
    createdAt: Date;
    status?: SokoBotTurnStatus;
  } | null;
  now: Date;
}

/**
 * Picks the turn's model once, at its start: every step of a turn runs on
 * it, so the prompt cache holds. Routines (dreaming, stand-ups, mail deltas,
 * CMO production and its review) stay on the version's model.
 * Versions can opt into a wake model for production and a strong review
 * writer. Strong owner chat exempts only confident standalone simple reads.
 */
export function chooseTurnModel(input: TurnModelInput): {
  model: string;
  reason: TurnModelReason;
} {
  return (
    selectTurnModel(input) ?? { model: input.version.model, reason: "default" }
  );
}

/** Runs a bot started itself with `start_background_run`. */
export const BACKGROUND_RUN_CLIENT_TURN_PREFIX = "background:";
const WATCH_CLIENT_TURN_PREFIX = "watch:";

function isWatchTurnId(clientTurnId: string): boolean {
  return (
    clientTurnId.startsWith(WATCH_CLIENT_TURN_PREFIX) &&
    clientTurnId.length > WATCH_CLIENT_TURN_PREFIX.length
  );
}

function isComplexClassification(
  classification: Pick<TurnClassification, "complexity">,
): boolean {
  const complexity = classification.complexity;
  if (!complexity) return false;
  return (
    complexity.label === "COMPLEX" ||
    (complexity.probabilities.COMPLEX ?? 0) >= MIN_COMPLEX_PROBABILITY
  );
}

function selectTurnModel(
  input: TurnModelInput,
): { model: string; reason: TurnModelReason } | null {
  const strong = input.version.strongModel;
  const wakeTarget = input.version.wakeModel ?? strong;
  const creativeOrMultiStep =
    (input.creativeOrMultiStepProbability ?? 0) >= 0.5;
  // cmo-v25: Core's step writes on the strong model; the turn only calls it.
  if (cmoStrategyStepTurn(input.clientTurnId)) return null;
  // Every strategy turn: a plan, a patch, a Brand Brain fix or a finish round
  // (owner, 2026-11-21). Sol passed all 11 strategy cases, Luna 7.
  if (strong && input.clientTurnId.startsWith(STRATEGY_TURN_PREFIX)) {
    return { model: strong, reason: "strategy" };
  }
  // Brand Brain onboarding research (including its parallel research parts and
  // synthesis) and monthly Brand Brain refreshes run on strongModel.
  if (
    strong &&
    isCmoBrandBrainTurn(input.clientTurnId, input.presetSystemKey)
  ) {
    return { model: strong, reason: "brand_brain" };
  }
  if (
    strong &&
    input.version.profile === "cmo" &&
    input.version.strongPostWriter === true &&
    isCmoMonthReviewRewriteTurn(input.clientTurnId)
  ) {
    return { model: strong, reason: "post_rewrite" };
  }
  if (
    strong &&
    input.background &&
    input.clientTurnId.startsWith(BACKGROUND_RUN_CLIENT_TURN_PREFIX)
  ) {
    return { model: strong, reason: "background_run" };
  }
  if (
    input.version.strongOwnerFollowUps === true &&
    !input.clientTurnId.startsWith(CMO_PRODUCTION_TURN_PREFIX)
  ) {
    const selective = input.version.selectiveOwnerWakes === true;
    const isWatch = isWatchTurnId(input.clientTurnId);
    if (input.ownerFollowUp === true) {
      if (isWatch) {
        const chatFollowUpTarget = strong ?? wakeTarget;
        if (chatFollowUpTarget) {
          return { model: chatFollowUpTarget, reason: "owner_followup" };
        }
      } else if (
        wakeTarget &&
        (!selective || input.ownerWakeEligibleFollowUp === true)
      ) {
        return { model: wakeTarget, reason: "owner_followup" };
      }
    }
    if (input.ownerSchedule === true && !input.background) {
      if (strong && creativeOrMultiStep) {
        return { model: strong, reason: "creative_or_multi_step" };
      }
      if (
        wakeTarget &&
        (!selective || isComplexClassification(input.classification))
      ) {
        return { model: wakeTarget, reason: "owner_schedule" };
      }
    }
  }
  if (
    input.version.profile === "cmo" &&
    input.version.selectiveOwnerWakes === true &&
    input.version.wakeModel &&
    input.clientTurnId.startsWith(CMO_PRODUCTION_TURN_PREFIX) &&
    !isCmoMonthReviewRewriteTurn(input.clientTurnId)
  ) {
    return { model: input.version.wakeModel, reason: "cmo_production" };
  }
  if (!strong || input.preset) return null;
  const { route, complexity } = input.classification;
  if (route === "HIRE_AGENT" || route === "MIXED") {
    return { model: strong, reason: "orchestration" };
  }
  if (isComplexClassification(input.classification)) {
    return { model: strong, reason: "complex" };
  }
  if (input.ownerChat && !input.background && creativeOrMultiStep) {
    return { model: strong, reason: "creative_or_multi_step" };
  }
  // Stay up while the conversation is complex; drop back on a message Jev
  // reads as simple or as a new subject.
  const previous = input.previous;
  if (
    complexity &&
    complexity.label !== "SIMPLE" &&
    (input.classification.signals?.refersToEarlier ?? 0) >=
      MIN_REFERS_TO_EARLIER &&
    previous?.modelReason &&
    STRONG_REASONS.has(previous.modelReason) &&
    input.now.getTime() - previous.createdAt.getTime() <=
      COMPLEX_THREAD_WINDOW_MS
  ) {
    return { model: strong, reason: "complex_thread" };
  }
  if (
    input.version.strongOwnerChat === true &&
    input.ownerChat === true &&
    !input.background
  ) {
    if (
      route === "DIRECT_RESPONSE" &&
      complexity?.label === "SIMPLE" &&
      (complexity.probabilities.SIMPLE ?? 0) >= 0.9 &&
      (input.creativeOrMultiStepProbability ?? 1) <= 0.1 &&
      (input.classification.signals?.refersToEarlier ?? 1) <= 0.1
    ) {
      return null;
    }
    return { model: strong, reason: "owner_chat" };
  }
  return null;
}

/**
 * Previous policy follows for context. Admission now stores the tier separately from model selection.
 * Provider options for how hard the model thinks: medium for opted-in
 * `strongPostWriter` CMO month-review rewrites on `strongModel`, low for a
 * chat turn Jev reads as simple or normal on the version's own model. Every
 * other turn keeps the provider's default (medium).
 */
export function chooseTurnReasoningEffort(
  input: TurnModelInput,
  reason: TurnModelReason,
): ReasoningEffort {
  const { clientTurnId, classification, previous } = input;
  const linked =
    (classification.signals?.refersToEarlier ?? 0) >= MIN_REFERS_TO_EARLIER;
  if (
    input.recovery ||
    (linked &&
      previous?.status === "FAILED" &&
      input.now.getTime() - previous.createdAt.getTime() <=
        COMPLEX_THREAD_WINDOW_MS)
  )
    return "high";
  if (cmoStrategyStepTurn(clientTurnId)) return "low";
  if (
    clientTurnId.startsWith(STRATEGY_TURN_PREFIX) ||
    isCmoBrandBrainTurn(clientTurnId, input.presetSystemKey) ||
    (input.background &&
      clientTurnId.startsWith(BACKGROUND_RUN_CLIENT_TURN_PREFIX)) ||
    STRONG_REASONS.has(reason) ||
    isComplexClassification(classification) ||
    (input.creativeOrMultiStepProbability ?? 0) >= 0.5 ||
    (!input.preset &&
      (classification.route === "HIRE_AGENT" ||
        classification.route === "MIXED"))
  )
    return "high";
  if (clientTurnId.startsWith(CMO_PRODUCTION_TURN_PREFIX))
    return isCmoMonthReviewRewriteTurn(clientTurnId) ? "high" : "low";
  if (
    input.ownerFollowUp &&
    input.ownerWakeEligibleFollowUp === false &&
    !isWatchTurnId(clientTurnId)
  )
    return "low";
  if (
    !linked &&
    !input.ownerFollowUp &&
    classification.route === "DIRECT_RESPONSE" &&
    classification.complexity?.label === "SIMPLE"
  )
    return "low";
  return "medium";
}

/**
 * The model a started turn runs on: the one chosen at its start, if it is
 * still one of its version's. Turns from before routing have none stored.
 */
export function turnRunModel(
  version: Pick<SokoBotVersion, "model" | "strongModel" | "wakeModel">,
  modelId: string | null | undefined,
): string {
  return modelId &&
    (modelId === version.strongModel || modelId === version.wakeModel)
    ? modelId
    : version.model;
}
