import {
  capabilitiesForClassification,
  isSokoBotCapability,
  isSokoBotSandboxCapability,
  limitSokoBotWrites,
  SOKO_BOT_CAPABILITIES,
  type SokoBotCapability,
} from "@sokosumi/soko-bot";
import {
  PRESET_VERSION,
  type PresetRoute,
  presetClassificationResult,
  storedWriteScope,
} from "./classifier";
import {
  capabilitiesForDelegationFollowUp,
  DELEGATION_EVENT_TURN_PREFIX,
  intersectScheduleRouteCapabilities,
} from "./owner-authority";

export { DELEGATION_EVENT_TURN_PREFIX };

const MEETING_PREP_REASON = "Meeting prep: brief the owner, change nothing.";

/**
 * A mail check may also file attachments the owner's saved rules ask for
 * ("put invoices in Finance/Invoices"); nothing else it reads can change.
 */
function withMailFiling(preset: PresetRoute): PresetRoute {
  return {
    ...preset,
    capabilities: [
      ...capabilitiesForClassification(
        presetClassificationResult("", preset).classification,
      ),
      "save_email_attachment",
    ],
  };
}

/**
 * The delegation event route plus the writes of the owner's request that
 * attached the follow-up, filtered through `OwnerAuthority`
 * (`draft_and_workspace` + `draft_only` ceiling: never inherits outward sends,
 * hiring, runs, deletions, or sandbox). A post it makes stays a draft (`social.ts`).
 */
export function inheritedFollowUpRoute(
  ownerGranted: readonly string[],
): PresetRoute {
  const preset = SYSTEM_TURN_ROUTES.events;
  const inherited = capabilitiesForDelegationFollowUp(ownerGranted);
  if (!inherited.length) return preset;
  return {
    ...preset,
    reason: "Delegation event: carry out the owner's follow-up plan.",
    capabilities: [
      ...new Set([
        ...capabilitiesForClassification(
          presetClassificationResult("", preset).classification,
        ),
        ...inherited,
      ]),
    ],
  };
}

/**
 * Routes for turns whose prompt Core writes itself. Core knows what each one
 * is for, so it grants that directly instead of asking a classifier to guess
 * from text it composed, much of it quoted from untrusted mail and task
 * comments. None of them may hire: that is the owner's call.
 */
export const SYSTEM_TURN_ROUTES = {
  /** New activity on followed or assigned Tasks: comment, update, follow up. */
  taskboard: {
    route: "DELEGATE_TASK",
    reason: "Taskboard update: work followed and assigned Tasks.",
  },
  /** Coworker and Job events on work the bot delegated. */
  events: {
    route: "DELEGATE_TASK",
    reason: "Delegation event: follow up on delegated work.",
  },
  /** New mail: flag what matters, file what the owner's rules say. */
  "ingest:delta": withMailFiling({
    route: "DIRECT_RESPONSE",
    reason:
      "Inbox check: report what matters; file attachments only as the owner's saved rules say.",
  }),
  /** Morning briefing: brief, update memory follow-ups, propose work. */
  "ingest:briefing": withMailFiling({
    route: "MANAGE_WORK",
    writeScope: "MEMORY",
    reason:
      "Morning briefing: brief, update memory follow-ups, and file attachments the owner's saved rules ask for.",
  }),
  /**
   * Daily stand-up: brief, nudge stuck work, start one Task when it is worth
   * it. No schedules, chat posts or files: on a quiet morning those tools
   * invited busywork in the behaviour lab.
   */
  standup: {
    route: "DELEGATE_TASK",
    writes: [
      "create_task",
      "assign_task",
      "find_coworkers",
      "reply_to_task",
      "link_tasks",
      "update_memory",
    ],
    reason: "Daily stand-up: nudge stuck work and draft requested Tasks.",
  },
  /** Weekly wrap: summarise and bring memory up to date. */
  "weekly-wrap": {
    route: "MANAGE_WORK",
    writeScope: "MEMORY",
    reason: "Weekly wrap: summarise and update memory.",
  },
  /** Brief before an external meeting: read and report, change nothing. */
  "meeting-prep": {
    systemKey: "meeting-prep",
    capabilities: [],
    route: "DIRECT_RESPONSE",
    reason: MEETING_PREP_REASON,
  },
  "end-of-day": {
    route: "MANAGE_WORK",
    writeScope: "MEMORY",
    reason: "End of day: summarise and note priorities.",
  },
  /** A Task the owner follows completed: read it and report, change nothing. */
  "task-summary": {
    route: "DIRECT_RESPONSE",
    reason:
      "Task summary: report what a followed Task delivered, change nothing.",
  },
  /** Offers drafts in chat; sending stays the owner's. */
  "follow-ups": {
    route: "DIRECT_RESPONSE",
    reason: "Follow-up chaser: report what waits, change nothing.",
  },
  "monday-plan": {
    route: "MANAGE_WORK",
    writeScope: "MEMORY",
    reason: "Monday plan: plan the week and note it in memory.",
  },
  "monthly-review": {
    route: "MANAGE_WORK",
    writeScope: "MEMORY",
    reason: "Monthly review: summarise and update memory.",
  },
  dreaming: {
    route: "MANAGE_WORK",
    writeScope: "MEMORY",
    reason: "Dreaming: learn from recent activity and tidy memory.",
  },
  /**
   * CMO daily run: keeps the month the production run made current (gaps,
   * comments, news). Publishing is still gated by the approved strategy and
   * the subscription inside the social tools.
   */
  "cmo-daily-run": {
    route: "MANAGE_WORK",
    writeScope: "WORK",
    reason: "CMO daily run: finish gaps, reply to comments, adjust for news.",
  },
  /** CMO weekly review: measure, then improve or propose a better plan. */
  "cmo-weekly-review": {
    route: "MANAGE_WORK",
    writeScope: "WORK",
    reason: "CMO weekly review: measure and improve the strategy.",
  },
  /** CMO monthly strategy: plan next month from what was learned. */
  "cmo-monthly-strategy": {
    route: "MANAGE_WORK",
    writeScope: "WORK",
    reason: "CMO monthly strategy: write next month's strategy.",
  },
  /** CMO Brand Brain refresh: reads the open web, so it may not post. */
  "cmo-brand-refresh": {
    route: "MANAGE_WORK",
    writeScope: "WORK",
    sandbox: true,
    reason: "CMO Brand Brain refresh: re-read the website and update it.",
  },
  /** CMO strategy reminder: one friendly line, no tools. */
  "cmo-strategy-nudge": {
    route: "DIRECT_RESPONSE",
    reason: "CMO strategy reminder: remind the owner once.",
  },
} as const satisfies Record<string, PresetRoute>;

/**
 * x402 on a DIRECT_RESPONSE route lets the bot buy data to answer a person's
 * question. A preset turn (inbox check, summaries, owner schedules) is not
 * one, so it keeps the old rule: no quote and no paid call. A replay of a
 * question that had them (`failedTurnRoute`) names them in `writes`.
 */
export function presetRouteAllows(
  preset: PresetRoute,
  capability: string,
): boolean {
  if (
    preset.route !== "DIRECT_RESPONSE" ||
    (capability !== "quote_x402_resource" &&
      capability !== "call_x402_resource")
  )
    return true;
  return (
    (preset.writes as readonly string[] | undefined)?.includes(capability) ??
    false
  );
}

export function systemScheduleRoute(
  systemKey: string | null,
): PresetRoute | undefined {
  if (!systemKey || !Object.hasOwn(SYSTEM_TURN_ROUTES, systemKey)) {
    return undefined;
  }
  const route =
    SYSTEM_TURN_ROUTES[systemKey as keyof typeof SYSTEM_TURN_ROUTES];
  return "systemKey" in route ? route : { ...route, systemKey };
}

/**
 * The stand-up that may also pay one x402 call to research an outside
 * guest, within `credits`. Its stored classification carries the budget,
 * which `call_x402_resource` reads back with `storedX402Research`.
 */
export function standupResearchRoute(x402Research: {
  since: string;
  credits: number;
}): PresetRoute {
  const standup = SYSTEM_TURN_ROUTES.standup;
  return {
    ...standup,
    systemKey: "standup",
    x402Research,
    capabilities: [
      ...limitSokoBotWrites(
        capabilitiesForClassification(
          presetClassificationResult("", standup).classification,
        ),
        standup.writes,
      ),
      // No quote: each quote sends a request to the seller and only paid
      // calls are counted per turn, so a quote would be an unbounded channel.
      "list_x402_resources",
      "call_x402_resource",
    ],
  };
}

/** The x402 research budget a stand-up turn was started with, if any. */
export function storedX402Research(
  turn: StoredSystemRoute,
): { since: Date; credits: number } | null {
  const record = turn.classification;
  if (
    turn.source !== "SCHEDULE" ||
    turn.classifierVersion !== PRESET_VERSION ||
    !record ||
    typeof record !== "object" ||
    !("systemKey" in record) ||
    record.systemKey !== "standup" ||
    !("x402Research" in record)
  )
    return null;
  const research = record.x402Research;
  if (!research || typeof research !== "object") return null;
  const { since, credits } = research as Record<string, unknown>;
  if (
    typeof since !== "string" ||
    typeof credits !== "number" ||
    !Number.isInteger(credits) ||
    credits <= 0 ||
    credits > 100
  )
    return null;
  const start = new Date(since);
  return Number.isFinite(start.getTime()) && start.toISOString() === since
    ? { since: start, credits }
    : null;
}

const SYSTEM_TURN_ROUTE_VALUES: ReadonlySet<PresetRoute> = new Set(
  Object.values(SYSTEM_TURN_ROUTES),
);
const SYSTEM_TURN_ROUTE_REASONS: ReadonlySet<string> = new Set(
  Object.values(SYSTEM_TURN_ROUTES).map((route) => route.reason),
);

/**
 * Whether `preset` is one of Core's built-in system routes (including shallow
 * copies and `systemKey`-tagged presets such as `meeting-prep`).
 */
export function isSystemTurnRoute(preset: PresetRoute | undefined): boolean {
  if (!preset) return false;
  return (
    preset.systemKey !== undefined ||
    SYSTEM_TURN_ROUTE_VALUES.has(preset) ||
    SYSTEM_TURN_ROUTE_REASONS.has(preset.reason)
  );
}

interface StoredSystemRoute {
  source?: string;
  classifierVersion?: string | null;
  classification?: unknown;
}

/**
 * Whether a classification object came from one of Core's built-in system
 * routes (`SYSTEM_TURN_ROUTES`), via its persisted `systemKey` or fixed
 * preset `rationaleSummary`.
 */
export function isSystemTurnClassification(classification: unknown): boolean {
  if (!classification || typeof classification !== "object") return false;
  if (
    "systemKey" in classification &&
    typeof classification.systemKey === "string" &&
    classification.systemKey.length > 0
  ) {
    return true;
  }
  return (
    "rationaleSummary" in classification &&
    typeof classification.rationaleSummary === "string" &&
    SYSTEM_TURN_ROUTE_REASONS.has(classification.rationaleSummary)
  );
}

/**
 * Whether a persisted turn ran on one of Core's built-in system routes
 * (built-in rhythms, ingest briefings, or system presets) rather than a
 * custom user/bot schedule or chat classification.
 */
export function isStoredSystemTurnRoute(turn: StoredSystemRoute): boolean {
  return (
    turn.classifierVersion === PRESET_VERSION &&
    isSystemTurnClassification(turn.classification)
  );
}

export function storedMeetingPrepKind(
  turn: StoredSystemRoute,
): "current" | "legacy" | null {
  if (turn.source !== "SCHEDULE" && turn.source !== "ADMIN_RETRY") return null;
  const record = turn.classification;
  if (
    turn.classifierVersion !== PRESET_VERSION ||
    !record ||
    typeof record !== "object"
  )
    return null;
  if ("systemKey" in record)
    return record.systemKey === "meeting-prep" ? "current" : null;
  // Before systemKey was stored, Core wrote this fixed reason for its preset.
  return "rationaleSummary" in record &&
    record.rationaleSummary === MEETING_PREP_REASON
    ? "legacy"
    : null;
}

export function isStoredMeetingPrep(turn: StoredSystemRoute): boolean {
  return storedMeetingPrepKind(turn) !== null;
}

/** Only Core's preset for a rebuilt retry can attest to its original slot. */
export function storedMeetingRetrySlot(turn: StoredSystemRoute): Date | null {
  const record = turn.classification;
  if (
    turn.source !== "ADMIN_RETRY" ||
    storedMeetingPrepKind(turn) !== "current" ||
    !record ||
    typeof record !== "object" ||
    !("meetingPrepSlot" in record) ||
    typeof record.meetingPrepSlot !== "string"
  )
    return null;
  const slot = new Date(record.meetingPrepSlot);
  return Number.isFinite(slot.getTime()) &&
    slot.toISOString() === record.meetingPrepSlot
    ? slot
    : null;
}

/** Concurrent builders of the same retry can read different provider data. */
export function matchesReservedTurnMessage(
  turn: StoredSystemRoute & { userMessage: string },
  message: string,
  preset?: PresetRoute,
): boolean {
  if (preset?.systemKey === "meeting-prep" && preset.meetingPrepSlot)
    return (
      storedMeetingRetrySlot(turn)?.toISOString() === preset.meetingPrepSlot
    );
  return turn.userMessage === message;
}

export function storedSystemKey(turn: StoredSystemRoute): string | undefined {
  if (!isStoredSystemTurnRoute(turn)) return undefined;
  const record = turn.classification;
  if (
    record &&
    typeof record === "object" &&
    "systemKey" in record &&
    typeof record.systemKey === "string" &&
    record.systemKey.length > 0
  ) {
    return record.systemKey;
  }
  return undefined;
}

export function failedTurnRoute(
  failed: StoredSystemRoute & {
    route: PresetRoute["route"] | null;
    capabilityNames: readonly string[];
  },
): PresetRoute | undefined {
  if (isStoredMeetingPrep(failed)) return SYSTEM_TURN_ROUTES["meeting-prep"];
  if (!failed.route) return undefined;
  const systemKey = storedSystemKey(failed);
  // Replays on the route the failed turn had, never a wider one.
  return {
    ...(systemKey ? { systemKey } : {}),
    route: failed.route,
    writeScope: storedWriteScope(failed.classification),
    reason: "Operator retry on the failed turn's route.",
    sandbox: failed.capabilityNames.includes("bash"),
    // The failed turn's own writes: a stand-up's narrower set,
    // not its route's.
    writes: failed.capabilityNames.filter(isSokoBotCapability),
  };
}

/** The tools a schedule's run starts from: its stored ones, or a person's. */
export function storedScheduleCapabilities(
  capabilityNames: readonly string[],
): readonly SokoBotCapability[] {
  const stored = capabilityNames.filter(isSokoBotCapability);
  return stored.length ? stored : PERSON_SCHEDULE_CAPABILITIES;
}

/**
 * A follow-up the bot wrote for itself runs with the tools of the turn that
 * wrote it, not a route Jev guesses from its prompt: "continue the CRM table
 * from March" must still be able to write rows. The writing turn had those
 * tools already, so the schedule grants nothing new. A schedule with no
 * stored tools was written by a person before console schedules stored
 * theirs, so it runs with a person's tools like one written today.
 */
export function inheritedScheduleRoute(
  capabilityNames: readonly string[],
): PresetRoute {
  const capabilities = storedScheduleCapabilities(capabilityNames);
  return {
    route: "DELEGATE_TASK",
    reason: "Schedule run, with the tools of whoever wrote it.",
    capabilities,
    sandbox: capabilities.some(isSokoBotSandboxCapability),
  };
}

export interface ScheduleAuthorityRouteInput {
  id: string;
  sokoBotId: string;
  workspaceId: string;
  capabilityNames: readonly string[];
  authority: unknown;
  actingUserId: string | null;
  botUserId: string | null;
  botProjectId: string | null;
  botVersionId: string | null;
  revoked?: boolean;
  now?: Date;
}

/**
 * Computes the route for a user- or bot-created schedule run, intersecting its
 * stored capabilities with persisted `SokoBotSchedule.authority`. Legacy rows
 * (`authority == null`) preserve `inheritedScheduleRoute`; non-null expired,
 * revoked, mismatched, or malformed authorities fail closed without falling
 * back to `PERSON_SCHEDULE_CAPABILITIES`.
 */
export function scheduleAuthorityRoute(
  input: ScheduleAuthorityRouteInput,
): PresetRoute {
  if (input.authority === null || input.authority === undefined) {
    return inheritedScheduleRoute(input.capabilityNames);
  }
  const baseCapabilities = storedScheduleCapabilities(input.capabilityNames);
  const result = intersectScheduleRouteCapabilities({
    scheduleId: input.id,
    sokoBotId: input.sokoBotId,
    workspaceId: input.workspaceId,
    authority: input.authority,
    actingUserId: input.actingUserId,
    botUserId: input.botUserId,
    botProjectId: input.botProjectId,
    botVersionId: input.botVersionId,
    offeredCapabilities: baseCapabilities,
    ...(input.revoked ? { revoked: true } : {}),
    now: input.now,
  });
  return {
    route: "DELEGATE_TASK",
    reason: result.effective
      ? "Schedule run, intersected with its persisted owner authority."
      : `Schedule run restricted by persisted owner authority (${result.denialReason ?? "denied"}).`,
    capabilities: result.capabilities,
    sandbox: result.capabilities.some(isSokoBotSandboxCapability),
  };
}

/**
 * A run of a schedule the bot or owner wrote may always change or remove that
 * schedule, so "check until it is done" can end itself. The runtime limits
 * these extra tools to the run's own schedule.
 */
export const OWN_SCHEDULE_CAPABILITIES = [
  "update_schedule",
  "delete_schedule",
] as const satisfies readonly SokoBotCapability[];

/**
 * A schedule a person wrote in the console runs with the tools that person
 * gets in chat: its prompt is their own words, like a message, and Jev's
 * guess at it must not leave a weekly job read-only. Changing or removing
 * other schedules stays out; a run still reaches its own.
 */
export const PERSON_SCHEDULE_CAPABILITIES: readonly SokoBotCapability[] =
  SOKO_BOT_CAPABILITIES.filter(
    (capability) =>
      !(OWN_SCHEDULE_CAPABILITIES as readonly string[]).includes(capability),
  );

export function withOwnScheduleTools(
  capabilities: readonly SokoBotCapability[],
): SokoBotCapability[] {
  return [...new Set([...capabilities, ...OWN_SCHEDULE_CAPABILITIES])];
}

/**
 * Client turn id prefix of a followed Task's completion summary. Its reply
 * pushes like a Direct the owner never turned off, as other Task notices do.
 */
export const TASK_SUMMARY_CLIENT_TURN_PREFIX = "task-interest:";
