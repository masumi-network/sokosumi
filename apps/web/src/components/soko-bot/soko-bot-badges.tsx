import type {
  SokoBotDelegation,
  SokoBotPendingDecision,
  SokoBotScheduleRun,
  SokoBotStatus,
  SokoBotToolCall,
  SokoBotTurnRoute,
  SokoBotTurnStatus,
} from "@sokosumi/core-client";
import { useTranslations } from "next-intl";

import {
  STATUS_TONE_DOT_CLASS,
  StatusBadge,
  type StatusTone,
} from "./status-badge";

/** A Soko Bot status's tone, wherever the status is drawn. */
export const SOKO_BOT_STATUS_TONE: Record<SokoBotStatus, StatusTone> = {
  IDLE: "neutral",
  RUNNING: "working",
  PAUSED: "warning",
  ERROR: "danger",
};

/**
 * The dot at a Soko Bot's face, everywhere the sidebar draws one. An idle bot
 * is online, as every AI member is (ADR-0003), so it takes presence's green:
 * a grey dot beside "Active just now" read as away. The rest take the
 * status's tone.
 */
export const SOKO_BOT_DOT_CLASS: Record<SokoBotStatus, string> = {
  IDLE: STATUS_TONE_DOT_CLASS.success,
  RUNNING: STATUS_TONE_DOT_CLASS[SOKO_BOT_STATUS_TONE.RUNNING],
  PAUSED: STATUS_TONE_DOT_CLASS[SOKO_BOT_STATUS_TONE.PAUSED],
  ERROR: STATUS_TONE_DOT_CLASS[SOKO_BOT_STATUS_TONE.ERROR],
};

const TURN_STATUS_TONE: Record<SokoBotTurnStatus, StatusTone> = {
  QUEUED: "neutral",
  STARTING: "working",
  RUNNING: "working",
  CANCEL_REQUESTED: "warning",
  COMPLETED: "success",
  CANCELLED: "neutral",
  FAILED: "danger",
};

const LIVE_TURN_STATUSES = new Set<SokoBotTurnStatus>([
  "STARTING",
  "RUNNING",
  "CANCEL_REQUESTED",
]);

/**
 * A route is what the turn decided to do, not whether anything is running.
 * `MANAGE_WORK` read `working` after the info role was folded away, which made
 * a category label claim work was in flight. It is a sibling of
 * `DELEGATE_TASK` and `HIRE_AGENT`, so it takes their tone.
 */
const ROUTE_TONE: Record<NonNullable<SokoBotTurnRoute>, StatusTone> = {
  DIRECT_RESPONSE: "neutral",
  CLARIFY: "warning",
  DELEGATE_TASK: "accent",
  HIRE_AGENT: "accent",
  MANAGE_WORK: "accent",
  MIXED: "warning",
};

const DECISION_TONE: Record<SokoBotPendingDecision["status"], StatusTone> = {
  PENDING: "warning",
  PROCESSING: "working",
  ACCEPTED: "success",
  REJECTED: "neutral",
  EXPIRED: "neutral",
};

const RUN_TONE: Record<SokoBotScheduleRun["status"], StatusTone> = {
  PENDING: "neutral",
  CLAIMED: "working",
  RUNNING: "working",
  COMPLETED: "success",
  FAILED: "danger",
  DEAD_LETTER: "danger",
};

const TOOL_TONE: Record<SokoBotToolCall["status"], StatusTone> = {
  PENDING: "working",
  COMPLETED: "success",
  FAILED: "danger",
};

export function SokoBotStatusBadge({ status }: { status: SokoBotStatus }) {
  const t = useTranslations("Components.SokoBot.BotStatus");
  return (
    <StatusBadge
      tone={SOKO_BOT_STATUS_TONE[status]}
      live={status === "RUNNING"}
    >
      {t(status)}
    </StatusBadge>
  );
}

export function TurnStatusBadge({ status }: { status: SokoBotTurnStatus }) {
  const t = useTranslations("Components.SokoBot.TurnStatus");
  return (
    <StatusBadge
      tone={TURN_STATUS_TONE[status]}
      live={LIVE_TURN_STATUSES.has(status)}
    >
      {t(status)}
    </StatusBadge>
  );
}

export function TurnRouteBadge({ route }: { route: SokoBotTurnRoute }) {
  const t = useTranslations("Components.SokoBot.Route");
  if (!route) {
    return <StatusBadge tone="neutral">{t("UNCLASSIFIED")}</StatusBadge>;
  }
  return <StatusBadge tone={ROUTE_TONE[route]}>{t(route)}</StatusBadge>;
}

export function DecisionStatusBadge({
  status,
}: {
  status: SokoBotPendingDecision["status"];
}) {
  const t = useTranslations("Components.SokoBot.DecisionStatus");
  return (
    <StatusBadge tone={DECISION_TONE[status]} live={status === "PROCESSING"}>
      {t(status)}
    </StatusBadge>
  );
}

export function ScheduleRunStatusBadge({
  status,
}: {
  status: SokoBotScheduleRun["status"];
}) {
  const t = useTranslations("Components.SokoBot.RunStatus");
  return (
    <StatusBadge tone={RUN_TONE[status]} live={status === "RUNNING"}>
      {t(status)}
    </StatusBadge>
  );
}

export function ToolCallStatusBadge({
  status,
}: {
  status: SokoBotToolCall["status"];
}) {
  const t = useTranslations("Components.SokoBot.ToolStatus");
  return (
    <StatusBadge tone={TOOL_TONE[status]} live={status === "PENDING"}>
      {t(status)}
    </StatusBadge>
  );
}

export function DelegationKindBadge({
  kind,
}: {
  kind: SokoBotDelegation["kind"];
}) {
  const t = useTranslations("Components.SokoBot.DelegationKind");
  return <StatusBadge tone="accent">{t(kind)}</StatusBadge>;
}
