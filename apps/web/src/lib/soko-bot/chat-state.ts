import type {
  SokoBot,
  SokoBotDelegation,
  SokoBotEvent,
  SokoBotPendingDecision,
  SokoBotSchedule,
  SokoBotStatus,
  SokoBotToolCall,
  SokoBotTurn,
  SokoBotTurnRoute,
  SokoBotTurnStatus,
} from "@sokosumi/core-client";

import { findMarkdownLinks } from "@sokosumi/utils";

import { parseMentions } from "@/lib/utils/mention-parser";

/**
 * JSON-safe projection of the Soko Bot chat surface. The server page renders
 * it once; the client polls `/api/personal-assistant/state` for the same
 * shape while a turn is running. Dates are ISO strings so the two paths stay
 * identical after serialisation.
 */

export interface ChatTurnEvent {
  id: string;
  sequence: number;
  type: string;
  summary: string | null;
  toolName: string | null;
  toolStatus: string | null;
  durationMs: number | null;
  createdAt: string;
  payload: Record<string, unknown> | null;
}

export interface ChatToolCall {
  id: string;
  capability: string;
  input: unknown;
  status: SokoBotToolCall["status"];
  result: unknown;
  errorKind: string | null;
  errorDetail: string | null;
  createdAt: string;
}

export interface ChatContextSummary {
  projects: number;
  tasks: number;
  coworkers: number;
  agents: number;
  jobs: number;
  recentTurns: number;
  memoryVersion: number;
  bytes: number;
}

export interface ChatDecision {
  id: string;
  turnId: string;
  toolName: string;
  proposal: Record<string, unknown>;
  reason: string;
  status: SokoBotPendingDecision["status"];
  expiresAt: string;
  resolvedAt: string | null;
  resultingEntityId: string | null;
  createdAt: string;
}

export interface ChatDelegation {
  id: string;
  kind: SokoBotDelegation["kind"];
  action: string;
  outcome: string | null;
  error: string | null;
  taskId: string | null;
  jobId: string | null;
}

export interface ChatTurn {
  resultPreviews?: SokoBotTurn["resultPreviews"];
  id: string;
  source: SokoBotTurn["source"];
  status: SokoBotTurnStatus;
  route: SokoBotTurnRoute | null;
  userMessage: string;
  finalAnswer: string | null;
  errorKind: string | null;
  errorDetail: string | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  createdAt: string;
  events: ChatTurnEvent[];
  delegations: ChatDelegation[];
  decisions: ChatDecision[];
  /** Teammate who asked in chat; null when the owner asked. */
  requestedBy: { id: string; name: string | null; image: string | null } | null;
  /** Room a chat-started turn came from. */
  chatRoom: { id: string; name: string | null; kind: string } | null;
  /**
   * What the person typed, kept by Core at dispatch; `userMessage` is the
   * prompt built around it. Null for turns no chat message started and for
   * turns from before Core kept it.
   */
  question?: string | null;
  /** Schedule a scheduled turn ran for; null otherwise or once deleted. */
  schedule: { name: string; systemKey: string | null } | null;
  /** Judge model's 1–5 overall score, once graded. */
  qualityScore: number | null;
}

/** Detail route only: everything the owner needs to explain a turn. */
export interface ChatTurnDetail extends ChatTurn {
  classification: Record<string, unknown> | null;
  classifierModel: string | null;
  classifierLatencyMs: number | null;
  classificationFailed: boolean;
  capabilityNames: string[];
  modelId: string | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  } | null;
  toolCalls: ChatToolCall[];
  contextSummary: ChatContextSummary | null;
  /** Exactly what the runtime received: context packet and version. */
  contextPacket: unknown;
  versionId: string | null;
}

export interface ChatSchedule {
  id: string;
  name: string;
  enabled: boolean;
  timezone: string;
  cronExpression: string;
  prompt: string;
  systemKey: string | null;
  nextRunAt: string;
  lastRunAt: string | null;
  consecutiveFailures: number;
}

export interface ChatMemory {
  version: number;
  markdown: string;
  createdAt: string;
}

export interface ChatBot {
  id: string;
  /** Null for a project or workspace bot, which has no owner. */
  userId: string | null;
  /** Core's answer to whether the viewer may archive, delete or reset it. */
  viewerCanManage: boolean;
  name: string | null;
  avatarSeed: string | null;
  /** Picked Soko Bot avatar image; null → generative orb. */
  avatarImageUrl: string | null;
  /** Feature code of the live SVG avatar; null until the bot has one. */
  avatarCode?: string | null;
  versionId: string | null;
  followWholeBoard: boolean;
  joinsTeamStandup: boolean;
  shareWorkContextInStandup: boolean;
  mailAutoRead: boolean;
  ingestTimezone: string;
  proactivePaused: boolean;
  proactiveDailyLimit: number;
  dailyCreditCap: number | null;
  meetingPrep: MeetingPrepSettings;
  status: SokoBotStatus;
  memoryVersion: number;
  memory: ChatMemory | null;
  lastActivityAt: string | null;
  schedules: ChatSchedule[];
  pendingDecisions: ChatDecision[];
}

export interface SokoBotChatState {
  bot: ChatBot;
  /** Newest first, as Core returns them. */
  turns: ChatTurn[];
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/**
 * Lists read only an event's type and tool; its text (reasoning, model
 * output) and raw payload are for Explain, which loads the turn in full.
 */
function toEvent(event: SokoBotEvent, withDetail = false): ChatTurnEvent {
  return {
    id: event.id,
    sequence: event.sequence,
    type: event.type,
    summary: withDetail ? event.summary : null,
    toolName: event.toolName,
    toolStatus: event.toolStatus,
    durationMs: event.durationMs,
    createdAt: event.createdAt.toISOString(),
    payload: withDetail
      ? ((event.payload as Record<string, unknown> | null | undefined) ?? null)
      : null,
  };
}

function toToolCall(call: SokoBotToolCall): ChatToolCall {
  return {
    id: call.id,
    capability: call.capability,
    input: call.input ?? null,
    status: call.status,
    result: call.result ?? null,
    errorKind: call.errorKind,
    errorDetail: call.errorDetail,
    createdAt: call.createdAt.toISOString(),
  };
}

function toDecision(decision: SokoBotPendingDecision): ChatDecision {
  return {
    id: decision.id,
    turnId: decision.turnId,
    toolName: decision.toolName,
    proposal: decision.proposal,
    reason: decision.reason,
    status: decision.status,
    expiresAt: decision.expiresAt.toISOString(),
    resolvedAt: iso(decision.resolvedAt),
    resultingEntityId: decision.resultingEntityId,
    createdAt: decision.createdAt.toISOString(),
  };
}

function toDelegation(delegation: SokoBotDelegation): ChatDelegation {
  return {
    id: delegation.id,
    kind: delegation.kind,
    action: delegation.action,
    outcome: delegation.outcome,
    error: delegation.error,
    taskId: delegation.taskId,
    jobId: delegation.jobId,
  };
}

/**
 * What the person asked, as they wrote it: a mention token
 * (`@<id>:<handle>`) reads as `@handle`, a file or link as its name. Falls
 * back to the stored prompt.
 */
export function turnQuestion(
  turn: Pick<ChatTurn, "question" | "userMessage">,
): string {
  const question = turn.question;
  if (!question) return turn.userMessage;
  let text = "";
  let last = 0;
  for (const mention of parseMentions(question)) {
    if (!mention.hasLegacyFormat) continue;
    text += `${question.slice(last, mention.start)}@${mention.slug}`;
    last = mention.end;
  }
  return linksAsNames(text + question.slice(last));
}

/** A file or link reads as its name, as the chat shows it. */
function linksAsNames(text: string): string {
  let named = "";
  let last = 0;
  for (const link of findMarkdownLinks(text)) {
    const start = text[link.index - 1] === "!" ? link.index - 1 : link.index;
    named += text.slice(last, start) + link.text;
    last = link.index + link.match.length;
  }
  return named + text.slice(last);
}

function toChatTurn(turn: SokoBotTurn): ChatTurn {
  return {
    id: turn.id,
    resultPreviews: turn.resultPreviews,
    source: turn.source,
    status: turn.status,
    route: turn.route,
    userMessage: turn.userMessage,
    finalAnswer: turn.finalAnswer,
    errorKind: turn.errorKind,
    errorDetail: turn.errorDetail,
    startedAt: iso(turn.startedAt),
    completedAt: iso(turn.completedAt),
    durationMs: turn.durationMs,
    createdAt: turn.createdAt.toISOString(),
    events: (turn.events ?? [])
      .map((event) => toEvent(event))
      .sort((a, b) => a.sequence - b.sequence),
    delegations: (turn.delegations ?? []).map(toDelegation),
    decisions: (turn.pendingDecisions ?? []).map(toDecision),
    requestedBy: turn.requestedBy ?? null,
    chatRoom: turn.chatRoom ?? null,
    question: turn.question ?? null,
    schedule: turn.schedule ?? null,
    qualityScore: turn.qualityScore ?? null,
  };
}

export function toChatTurnDetail(turn: SokoBotTurn): ChatTurnDetail {
  return {
    ...toChatTurn(turn),
    events: (turn.events ?? [])
      .map((event) => toEvent(event, true))
      .sort((a, b) => a.sequence - b.sequence),
    classification: turn.classification,
    classifierModel: turn.classifierModel,
    classifierLatencyMs: turn.classifierLatencyMs,
    classificationFailed: turn.classificationFailed,
    capabilityNames: turn.capabilityNames,
    modelId: turn.modelId,
    usage: turn.usage
      ? {
          inputTokens: turn.usage.inputTokens,
          outputTokens: turn.usage.outputTokens,
          costUsd: turn.usage.costUsd,
        }
      : null,
    toolCalls: (turn.toolCalls ?? []).map(toToolCall),
    contextSummary: turn.contextSummary ?? null,
    contextPacket: turn.contextPacket ?? null,
    versionId: turn.versionId ?? null,
  };
}

/** Meeting prep in the daily brief; 100 credits = $1. Mirrors Core's `meetingPrep`. */
export interface MeetingPrepSettings {
  inBrief: boolean;
  guestResearch: boolean;
  researchCredits: number;
}

export const DEFAULT_MEETING_PREP: MeetingPrepSettings = {
  inBrief: true,
  guestResearch: true,
  researchCredits: 50,
};

function toSchedule(schedule: SokoBotSchedule): ChatSchedule {
  return {
    id: schedule.id,
    name: schedule.name,
    enabled: schedule.enabled,
    timezone: schedule.timezone,
    cronExpression: schedule.cronExpression,
    prompt: schedule.prompt,
    systemKey: schedule.systemKey ?? null,
    nextRunAt: schedule.nextRunAt.toISOString(),
    lastRunAt: iso(schedule.lastRunAt),
    consecutiveFailures: schedule.consecutiveFailures,
  };
}

function toChatBot(bot: SokoBot): ChatBot {
  const memory = bot.memory ?? null;
  return {
    id: bot.id,
    userId: bot.userId,
    viewerCanManage: bot.viewerCanManage ?? false,
    name: bot.name,
    avatarSeed: bot.avatarSeed,
    avatarImageUrl: bot.avatarImageUrl ?? null,
    avatarCode: bot.avatarCode ?? null,
    versionId: bot.versionId ?? null,
    followWholeBoard: bot.followWholeBoard ?? false,
    joinsTeamStandup: bot.joinsTeamStandup ?? true,
    shareWorkContextInStandup: bot.shareWorkContextInStandup ?? true,
    mailAutoRead: bot.mailAutoRead ?? false,
    ingestTimezone: bot.ingestTimezone ?? "Europe/Berlin",
    proactivePaused: bot.proactivePaused ?? false,
    proactiveDailyLimit: bot.proactiveDailyLimit ?? 20,
    dailyCreditCap: bot.dailyCreditCap ?? null,
    meetingPrep: bot.meetingPrep ?? DEFAULT_MEETING_PREP,
    status: bot.status,
    memoryVersion: bot.memoryVersion,
    memory: memory
      ? {
          version: memory.version,
          markdown: memory.markdown,
          createdAt: memory.createdAt.toISOString(),
        }
      : null,
    lastActivityAt: iso(bot.lastActivityAt),
    schedules: (bot.schedules ?? []).map(toSchedule),
    pendingDecisions: (bot.pendingDecisions ?? []).map(toDecision),
  };
}

export function toSokoBotChatState(
  bot: SokoBot,
  turns: SokoBotTurn[],
): SokoBotChatState {
  return { bot: toChatBot(bot), turns: turns.map(toChatTurn) };
}
