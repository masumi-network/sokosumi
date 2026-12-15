/**
 * When a recovery email is due (docs/features/cmo-recovery-emails.md): a
 * founder who stopped partway through hiring Cuso gets a few emails from
 * him, each naming the one step that waits, and a person who signed up and
 * never hired gets a fixed one. Every timing rule lives here; the runner in
 * `cuso-email-asks.service.ts` reads the state and sends.
 */

import { CMO_RECOVERY_STAGES, type CmoRecoveryStage } from "@sokosumi/utils";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Each email's delay after the step started; the list's length is how many. */
export const CMO_RECOVERY_DELAYS_MS: Record<
  CmoRecoveryStage,
  readonly number[]
> = {
  // Signed up through CMO, never hired.
  a: [2 * HOUR_MS, 3 * DAY_MS],
  // Brand Brain read, not confirmed.
  b: [1 * DAY_MS, 3 * DAY_MS],
  // Strategy written, not approved.
  c: [1 * HOUR_MS, 2 * DAY_MS],
  // Strategy approved, not paid.
  d: [2 * HOUR_MS, 1 * DAY_MS, 3 * DAY_MS],
  // Paid, no social network connected.
  e: [1 * DAY_MS, 3 * DAY_MS, 7 * DAY_MS],
  // Hired and running, the founder has not opened CMO: day 14, day 28, stop.
  f: [14 * DAY_MS, 28 * DAY_MS],
};

/** How long without a visit before F, and the window its posts out count in. */
export const CMO_RECOVERY_IDLE_MS = 14 * DAY_MS;

/** Local hours an email may go out: from 09:00 to before 18:00. */
const DAY_STARTS_AT = 9;
const DAY_ENDS_AT = 18;

/** Why a Cuso gets no recovery email at all. */
export type CmoRecoveryExclusion =
  | "test_copy"
  | "archived"
  | "paused_for_payment"
  | "unverified_email"
  | "turned_off";

/** Where one of the person's Cusos stands, as the runner read it. */
export interface CmoRecoveryState {
  /** Null for stage A: the person has no Cuso yet. */
  sokoBotId: string | null;
  /** The step he waits at, or null for a step with no recovery email. */
  stage: CmoRecoveryStage | null;
  /** When Core moved into the step: the strategy version, the approval, the payment. */
  stepStartedAt: Date;
  /** What started the step, so a Cuso that goes back a step and stops again is asked again. */
  stepStartId: string;
  /** The Cuso's `ingestTimezone`; UTC for stage A. */
  timeZone: string;
  exclusion: CmoRecoveryExclusion | null;
  /** F only: posts that went out in the last 14 days. F waits while none do. */
  postsOut?: number;
  /**
   * F only: the hirer's newest use of Cuso through a CMO MCP client (Claude,
   * Cursor, Codex). It counts as opening CMO, so F waits on it too.
   */
  lastMcpUse?: { id: string; at: Date } | null;
}

/** A recovery email already claimed for the person, sent or dropped. */
export interface CmoRecoverySent {
  askKey: string;
  createdAt: Date;
}

export interface CmoRecoveryEmailDue {
  sokoBotId: string | null;
  stage: CmoRecoveryStage;
  /** 1 for the first email of the step. */
  number: number;
  askKey: string;
}

export function cmoRecoveryAskKey(
  stage: CmoRecoveryStage,
  number: number,
  stepStartId: string,
): string {
  return `recovery:${stage}:${number}:${stepStartId}`;
}

export function parseCmoRecoveryAskKey(
  key: string,
): { stage: CmoRecoveryStage; number: number; stepStartId: string } | null {
  const match = /^recovery:([a-z]):([1-9]\d*):(.+)$/.exec(key);
  if (!match) return null;
  const [, stage, number, stepStartId] = match;
  if (!isRecoveryStage(stage) || !number || !stepStartId) return null;
  return { stage, number: Number(number), stepStartId };
}

function isRecoveryStage(value: string | undefined): value is CmoRecoveryStage {
  return (CMO_RECOVERY_STAGES as readonly string[]).includes(value ?? "");
}

const localFormatters = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone: building one costs ten times a format. */
function localFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = localFormatters.get(timeZone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
      });
    } catch {
      // An unknown zone reads as UTC rather than stopping the sweep.
      formatter = localFormatter("UTC");
    }
    if (localFormatters.size > 500) localFormatters.clear();
    localFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Whether `now` is daytime (09:00 to 18:00) in the zone: when an email may go out. */
export function isCmoRecoveryDaytime(now: Date, timeZone: string): boolean {
  const { hour } = localDayAndHour(now, timeZone);
  return hour >= DAY_STARTS_AT && hour < DAY_ENDS_AT;
}

function localDayAndHour(at: Date, timeZone: string) {
  const parts = localFormatter(timeZone).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    hour: Number(part("hour")),
  };
}

/**
 * Where the Cuso's step started. For F, the later of the hirer's last CMO
 * visit (or the plan's start) and their last use of Cuso through MCP, and
 * never before launch: a founder idle since before it counts from it.
 */
export function cmoRecoveryStepStart(
  state: Pick<
    CmoRecoveryState,
    "stage" | "stepStartedAt" | "stepStartId" | "lastMcpUse"
  >,
): Pick<CmoRecoveryState, "stepStartedAt" | "stepStartId"> {
  const own = {
    stepStartedAt: state.stepStartedAt,
    stepStartId: state.stepStartId,
  };
  if (state.stage !== "f") return own;
  const mcp = state.lastMcpUse;
  const start =
    mcp && mcp.at > state.stepStartedAt
      ? { stepStartedAt: mcp.at, stepStartId: mcp.id }
      : own;
  return start.stepStartedAt < CMO_RECOVERY_LAUNCH_AT
    ? {
        stepStartedAt: CMO_RECOVERY_LAUNCH_AT,
        stepStartId: `${start.stepStartId}@launch`,
      }
    : start;
}

/**
 * The email the Cuso's step is due for now: the latest one whose time has
 * passed after the last one sent, so a step that waited past several sends
 * only the newest, never a burst. Null when none is due.
 */
function dueEmail(
  state: CmoRecoveryState & { stage: CmoRecoveryStage },
  sent: readonly CmoRecoverySent[],
  now: Date,
): number | null {
  let last = 0;
  for (const row of sent) {
    const key = parseCmoRecoveryAskKey(row.askKey);
    if (key?.stage === state.stage && key.stepStartId === state.stepStartId)
      last = Math.max(last, key.number);
  }
  const delays = CMO_RECOVERY_DELAYS_MS[state.stage];
  let due: number | null = null;
  for (let number = last + 1; number <= delays.length; number += 1) {
    const delay = delays[number - 1] ?? Number.POSITIVE_INFINITY;
    if (state.stepStartedAt.getTime() + delay <= now.getTime()) due = number;
  }
  return due;
}

/**
 * Recovery emails went live then (decision 10): a step that started before
 * it is never due, so nobody stuck before launch is emailed. F, which has
 * no end, counts from it instead (`cmoRecoveryStepStart`). Phases 2 and 3
 * share it. Set to the release date.
 */
export const CMO_RECOVERY_LAUNCH_AT = new Date("2026-12-16T00:00:00Z");

/**
 * The recovery email due now for one person, across all the Cusos they
 * hired, or null. One a person a local day; the earliest step wins, then
 * the step that started first. An email due at night waits for 09:00, and
 * a step that waited past several emails gets only the latest.
 */
export function cmoRecoveryEmailDue(
  states: readonly CmoRecoveryState[],
  sent: readonly CmoRecoverySent[],
  now: Date,
): CmoRecoveryEmailDue | null {
  const due = states.flatMap((state) => {
    if (state.exclusion !== null || state.stage === null) return [];
    if (state.stage === "f" && !state.postsOut) return [];
    const stage = state.stage;
    const started = { ...state, ...cmoRecoveryStepStart(state), stage };
    if (started.stepStartedAt < CMO_RECOVERY_LAUNCH_AT) return [];
    const number = dueEmail(started, sent, now);
    if (number === null) return [];
    if (!isCmoRecoveryDaytime(now, state.timeZone)) return [];
    const local = localDayAndHour(now, state.timeZone);
    const sentToday = sent.some(
      (row) =>
        parseCmoRecoveryAskKey(row.askKey) !== null &&
        localDayAndHour(row.createdAt, state.timeZone).day === local.day,
    );
    if (sentToday) return [];
    return [{ state: started, stage, number }];
  });
  due.sort(
    (a, b) =>
      CMO_RECOVERY_STAGES.indexOf(a.stage) -
        CMO_RECOVERY_STAGES.indexOf(b.stage) ||
      a.state.stepStartedAt.getTime() - b.state.stepStartedAt.getTime() ||
      (a.state.sokoBotId ?? "").localeCompare(b.state.sokoBotId ?? ""),
  );
  const [first] = due;
  if (!first) return null;
  return {
    sokoBotId: first.state.sokoBotId,
    stage: first.stage,
    number: first.number,
    askKey: cmoRecoveryAskKey(
      first.stage,
      first.number,
      first.state.stepStartId,
    ),
  };
}

/**
 * What the runner reads of a person who signed up through CMO's own clients
 * (sign-up origin `cmo`, ADR 0052) to decide stage A.
 */
export interface CmoSignupRecoveryInput {
  /** The person's sign-up context row: A's clock and key. */
  signUpId: string;
  signedUpAt: Date;
  /** `mayHireCuso`: false while CMO is invite-only for them. */
  mayHire: boolean;
  /** They created a Cuso, archived ones included. */
  hiredCuso: boolean;
  /** They can open a live Cuso, someone else's included. */
  worksWithCuso: boolean;
  emailVerified: boolean;
  recoveryEmailsOn: boolean;
}

/**
 * Stage A for a person who signed up through CMO and never hired Cuso, or
 * no stage. A CMO sign-up through a third-party MCP client records origin
 * `unknown`, so it never gets here. Core keeps no time zone before a hire,
 * so A goes out in UTC daytime.
 */
export function cmoSignupRecoveryState(
  input: CmoSignupRecoveryInput,
): CmoRecoveryState {
  const neverHired = input.mayHire && !input.hiredCuso && !input.worksWithCuso;
  return {
    sokoBotId: null,
    stage: neverHired ? "a" : null,
    stepStartedAt: input.signedUpAt,
    stepStartId: input.signUpId,
    timeZone: "UTC",
    exclusion: !input.emailVerified
      ? "unverified_email"
      : !input.recoveryEmailsOn
        ? "turned_off"
        : null,
  };
}

/** `clientTurnId` prefix of the Cuso turn that writes one recovery email. */
export const CMO_RECOVERY_TURN_PREFIX = "cmo:recovery:";

/**
 * The runtime event Core writes with a recovery turn: what the email is
 * about. Only Core starts a turn with it, so it is also what lets the turn
 * run past a checkout pause for free.
 */
export const CMO_RECOVERY_EMAIL_EVENT = "cmo.recovery_email.brief";
