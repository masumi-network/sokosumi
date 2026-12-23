import type { CmoOverview } from "@sokosumi/core-client";

import type { CusoMessage } from "./chat-messages";
import type { ChatWork } from "./chat-work";
import { strategyApproved } from "./strategy";
import type { CusoTrace } from "./trace";

type Update = CmoOverview["updates"][number];

/**
 * One item in the chat thread. Messages come from the chat with Cuso; cards
 * come from what Cuso saved (Brand Brain, strategy, reports) and from the
 * owner's own steps (approval). Nothing here is invented: every card is a
 * record in Core. What Cuso makes in chat (a picture, a video, a
 * voice-over) sits where he started it, and fills in once it is made.
 */
export type ThreadItem =
  | { kind: "message"; at: string; message: CusoMessage }
  | { kind: "welcome"; at: string }
  | { kind: "learning"; at: string; done: boolean }
  | { kind: "brandBrain"; at: string }
  | { kind: "strategy"; at: string }
  | { kind: "connect"; at: string }
  | { kind: "production"; at: string }
  | { kind: "work"; at: string; work: ChatWork }
  | {
      kind: "update";
      at: string;
      update: Update;
      superseded?: boolean;
      trace?: CusoTrace | null;
    };

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

/**
 * The thread in time order. A card that waits for the owner (connect) sits
 * right after the step that made it relevant. Hiring already showed the
 * research, Brand Brain and plan, so once a plan is approved the thread
 * starts with one welcome instead of replaying them.
 */
export function buildThread(
  overview: CmoOverview,
  messages: CusoMessage[],
  work: ChatWork[] = [],
): ThreadItem[] {
  // A report is a message in the room; it shows as its card below.
  const reports = new Set(overview.updates.map((update) => update.id));
  const requestReportIds = new Set(
    overview.updates
      .filter((update) => update.kind === "request")
      .map((update) => update.id),
  );
  // Map each report message back to its turn so a request card and Cuso's
  // plain-text reply from the same turn never show as two duplicate bubbles.
  const updateTurnById = new Map<string, string>();
  const requestReportTurns = new Set<string>();
  const traceByTurn = new Map<string, CusoTrace>();
  for (const message of messages) {
    if (!message.turnId) continue;
    if (reports.has(message.id)) {
      updateTurnById.set(message.id, message.turnId);
    }
    if (requestReportIds.has(message.id)) {
      requestReportTurns.add(message.turnId);
    }
    if (
      message.fromCuso &&
      !reports.has(message.id) &&
      message.trace &&
      !traceByTurn.has(message.turnId)
    ) {
      traceByTurn.set(message.turnId, message.trace);
    }
  }
  const hired = iso(overview.hiredAt);
  // A background run's report is its card: the card holds the result.
  const runs = new Set(
    work.flatMap((made) =>
      made.turnId && made.state !== "making" ? [made.turnId] : [],
    ),
  );
  // Tool-created work (pictures, videos, audio) stores its originating chat
  // turn in `sourceTurnId` rather than `turnId`. Track per-turn work state
  // separately so we never hide plain-text replies on non-report turns.
  const workTurns = new Set<string>();
  const makingWorkTurns = new Set<string>();
  for (const made of work) {
    const workTurnId = made.sourceTurnId ?? made.turnId;
    if (!workTurnId) continue;
    workTurns.add(workTurnId);
    if (made.state === "making") makingWorkTurns.add(workTurnId);
  }
  const isSuppressedRequestEcho = (message: CusoMessage) =>
    Boolean(
      message.fromCuso &&
        message.turnId &&
        requestReportTurns.has(message.turnId) &&
        !message.failed &&
        !message.week &&
        !(message.replies && message.replies.length > 0),
    );
  const items: ThreadItem[] = messages
    .filter(
      (message) =>
        !reports.has(message.id) &&
        !isSuppressedRequestEcho(message) &&
        !(message.turnId && runs.has(message.turnId)) &&
        (!hired || message.createdAt > hired),
    )
    .map((message) => ({
      kind: "message",
      at: message.createdAt,
      message,
    }));
  const created = iso(overview.createdAt) ?? new Date(0).toISOString();
  if (hired) {
    items.push({ kind: "welcome", at: hired });
  } else {
    items.push({
      kind: "learning",
      at: created,
      done: overview.brandBrain !== null,
    });
    const brainAt = iso(overview.brandBrainUpdatedAt);
    if (overview.brandBrain && brainAt) {
      items.push({ kind: "brandBrain", at: brainAt });
    }
  }
  // After hiring, the plan shows here only while a change waits for approval.
  const strategyAt = iso(overview.strategyVersion?.updatedAt);
  if (
    overview.strategy &&
    strategyAt &&
    (!hired || !strategyApproved(overview))
  ) {
    items.push({ kind: "strategy", at: strategyAt });
  }
  // Hired, the month runs on the approved plan even while a newer version
  // waits for approval: the connect and production cards stay.
  const approvedAt = hired ?? iso(overview.strategyVersion?.approvedAt);
  if (
    approvedAt &&
    !overview.production.publishing &&
    !overview.channels.some(
      (channel) => channel.status.toUpperCase() === "ACTIVE",
    )
  ) {
    items.push({ kind: "connect", at: approvedAt });
  }
  // Making the month shows as one progress card, not Cuso's own reports on
  // each round: it sits where the newest of them would.
  const production = overview.updates.filter(
    (update) => update.kind === "production",
  );
  if (
    approvedAt &&
    (overview.production.publishing ||
      overview.production.total > 0 ||
      overview.production.state === "planning")
  ) {
    const latest = production.map((update) => iso(update.at) ?? created).sort();
    items.push({ kind: "production", at: latest.at(-1) ?? approvedAt });
  }
  // A file shown where Cuso made it is not shown again under his report.
  const shown = new Set(work.map((made) => made.url));
  const requestUpdateAtByTurn = new Map<string, string>();
  let latestRequestAt: string | null = null;
  for (const update of overview.updates) {
    if (update.kind !== "request") continue;
    const at = iso(update.at) ?? created;
    if (!latestRequestAt || at > latestRequestAt) latestRequestAt = at;
    const turnId = updateTurnById.get(update.id);
    if (turnId) {
      const prev = requestUpdateAtByTurn.get(turnId);
      if (!prev || at > prev) requestUpdateAtByTurn.set(turnId, at);
    }
  }
  for (const update of overview.updates) {
    if (update.kind === "production") continue;
    const at = iso(update.at) ?? created;
    const turnId = updateTurnById.get(update.id);
    const turnStillMaking = Boolean(turnId && makingWorkTurns.has(turnId));
    const turnWorkFinished = Boolean(
      turnId && workTurns.has(turnId) && !turnStillMaking,
    );
    // An earlier "underway" request note's upNext is history once its turn's
    // work finished or a newer request report arrived (unless its own work is
    // still running).
    const superseded =
      update.kind === "request" &&
      !turnStillMaking &&
      (turnWorkFinished || (latestRequestAt !== null && at < latestRequestAt));
    const trace =
      update.kind === "request" && turnId
        ? (traceByTurn.get(turnId) ?? null)
        : null;
    items.push({
      kind: "update",
      at,
      ...(superseded ? { superseded: true } : {}),
      ...(trace ? { trace } : {}),
      update: {
        ...update,
        media: update.media.filter((file) => !shown.has(file.url)),
      },
    });
  }
  // Core returns work newest-first; sort oldest-first before placing so
  // multiple items from the same turn keep their chronological order.
  const orderedWork = [...work].sort((a, b) =>
    (iso(a.at) ?? created).localeCompare(iso(b.at) ?? created),
  );
  for (const made of orderedWork) {
    const rawAt = iso(made.at) ?? created;
    const workTurnId = made.sourceTurnId ?? made.turnId;
    // A report_update fired at the end of the same turn that started this job
    // ("is underway") belongs above the finished asset card, never below it.
    const sameTurnRequestAt = workTurnId
      ? requestUpdateAtByTurn.get(workTurnId)
      : undefined;
    const at =
      sameTurnRequestAt && sameTurnRequestAt > rawAt
        ? sameTurnRequestAt
        : rawAt;
    if (!hired || rawAt > hired) items.push({ kind: "work", at, work: made });
  }
  // Stable: cards built at the same moment keep the order pushed above.
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.at.localeCompare(b.item.at) || a.index - b.index)
    .map(({ item }) => item);
}

/** What Cuso is doing, in the order that decides it. */
export type CusoState =
  | "stopped"
  | "learning"
  | "needs-answers"
  | "paused"
  | "working"
  | "planning"
  | "waiting-approval"
  | "waiting-channel"
  | "blocked"
  | "stuck"
  | "running";

/** How Cuso looks: the pose of his avatar for that state. */
export type CusoPose =
  | "reading"
  | "thinking"
  | "needs-you"
  | "reporting"
  | "done";

/** Each state in a word, for Cuso's status card. */
const CUSO_STATE_LABEL: Record<CusoState, string> = {
  stopped: "Stopped",
  learning: "Learning",
  "needs-answers": "Needs your answers",
  paused: "Paused",
  working: "Working",
  planning: "Planning",
  "waiting-approval": "Waiting for approval",
  "waiting-channel": "Waiting for a channel",
  blocked: "Couldn't start",
  stuck: "Month stopped",
  running: "On schedule",
};

/**
 * The pose each state shows. A state that waits on the owner (or stopped)
 * needs him; "running" has no pose of its own, see `cusoPose`.
 */
const STATE_POSE: Record<Exclude<CusoState, "running">, CusoPose> = {
  stopped: "needs-you",
  learning: "reading",
  "needs-answers": "needs-you",
  paused: "needs-you",
  working: "thinking",
  planning: "thinking",
  "waiting-approval": "needs-you",
  "waiting-channel": "needs-you",
  blocked: "thinking",
  stuck: "thinking",
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function cusoState(overview: CmoOverview): CusoState {
  if (overview.learning === "failed") return "stopped";
  if (overview.learning === "running") return "learning";
  if (!overview.brandBrain) return "needs-answers";
  if (overview.billing.availableCredits <= 0 && strategyApproved(overview)) {
    return "paused";
  }
  if (overview.botStatus === "RUNNING") return "working";
  if (!overview.strategy) return "planning";
  if (!strategyApproved(overview)) return "waiting-approval";
  if (overview.channels.length === 0 && overview.postingMode !== "self")
    return "waiting-channel";
  if (overview.production.state === "paused") return "paused";
  if (overview.production.state === "blocked") return "blocked";
  if (overview.production.state === "stuck") return "stuck";
  return "running";
}

/** Cuso's state in a word, for his status card. */
export function cusoStatus(overview: CmoOverview): string {
  return CUSO_STATE_LABEL[cusoState(overview)];
}

/**
 * Running is steady: reading (active working pose) while research or month
 * planning/generation runs, thinking for other turns, reporting for a day
 * after a report is filed, else done.
 */
export function cusoPose(
  overview: CmoOverview,
  now: Date = new Date(),
): CusoPose {
  const state = cusoState(overview);
  const generatingMonth =
    overview.production.state === "planning" ||
    overview.production.state === "running" ||
    overview.production.state === "starting";
  if ((state === "running" || state === "working") && generatingMonth) {
    return "reading";
  }
  if (state !== "running") return STATE_POSE[state];
  if (overview.work?.kind === "research") return "reading";
  if (overview.work?.status === "running") {
    return "thinking";
  }
  const filed = overview.updates.some(
    (update) => now.getTime() - new Date(update.at).getTime() < DAY_MS,
  );
  return filed ? "reporting" : "done";
}
