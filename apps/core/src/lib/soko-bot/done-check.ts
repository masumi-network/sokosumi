import { SOKO_BOT_TOOL_REFUSED } from "@sokosumi/soko-bot";
import { z } from "zod";
import prisma from "@/lib/db/prisma";
import { STUDIO_JOB_CAPABILITIES } from "@/lib/soko-bot/action-receipts";
import {
  parseActionNarrativeText,
  type RecoverableCall,
  sameEffect,
} from "@/lib/soko-bot/action-response";
import {
  buildCompletionBouncePrompt,
  COMPLETION_DECIDER_EVENT,
  type CompletionDeciderContext,
  type CompletionReadSummary,
  type CompletionReadyWaitSummary,
  type CompletionReceiptSummary,
  type CompletionRefusalSummary,
  decideCompletionWithJev,
  receiptToRuntimeEventData,
  UNSENT_DRAFT_REPLY_REMINDER,
} from "@/lib/soko-bot/completion-decider";
import { isOwnerRequest } from "@/lib/soko-bot/owner-request";
import {
  type ChainPlan,
  type PlanStep,
  readRequestPlan,
  resolveRequestId,
} from "@/lib/soko-bot/request-chain";
import { isStoredSystemTurnRoute } from "@/lib/soko-bot/system-routes";
import { isExternalEffectToolCall } from "@/lib/soko-bot/tool-effects";
import {
  CHANGE_CLAIM,
  changeTools,
  RECORDED_SAVES,
  RuntimeEventLog,
  runtimeEvent,
} from "@/lib/soko-bot/turn-loop";
import { resolveSokoBotVersion } from "@/services/soko-bot-version.service";

/** Recorded before the one bounce, so a restarted runner never bounces again. */
export const DONE_CHECK_BOUNCED_EVENT = "done_check.bounced";

const ACTIVE_RUN_STATUSES = ["QUEUED", "STARTING", "RUNNING"] as const;

function openSteps(plan: ChainPlan): PlanStep[] {
  return plan.steps.filter(
    (step) => step.status === "pending" || step.status === "in_progress",
  );
}

/**
 * The open steps, each beside the confirmed saves of a file it names. Core
 * never closes a step by name: a saved file proves the save, not that it
 * was attached, sent or finished, so the bot decides what the step needed.
 */
function stepList(
  steps: readonly PlanStep[],
  saves: readonly SaveReceipt[] = [],
): string {
  const done = saves.filter((save) => save.outcome === "done");
  return steps
    .map((step) => {
      const files = [
        ...new Set(
          done.flatMap((save) =>
            save.names.filter((name) => names(step, name)),
          ),
        ),
      ];
      return `- ${step.id} [${step.status}] ${step.step}${
        files.length
          ? ` (Core saved ${files.join(", ")}: that proves the save only)`
          : ""
      }`;
    })
    .join("\n");
}

const OWNER_TURN = {
  sokoBotId: true,
  versionId: true,
  source: true,
  classifierVersion: true,
  classification: true,
  chainDepth: true,
  askedByUserId: true,
  requestedByUserId: true,
  parentTurnId: true,
  parentTurn: {
    select: {
      source: true,
      chainDepth: true,
      askedByUserId: true,
      requestedByUserId: true,
    },
  },
} as const;

async function turnPlan(turnId: string) {
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: OWNER_TURN,
  });
  if (!turn || !(await resolveSokoBotVersion(turn.versionId)).planLoop)
    return null;
  const requestId = await resolveRequestId(turnId);
  const plan = await readRequestPlan(turn.sokoBotId, requestId);
  return plan ? { turn, requestId, plan } : null;
}

/**
 * The turn is the owner's own request, or a Core wake (a hand-over's
 * follow-up, a watch) that belongs to one: its request's first turn was
 * the owner's. A wake of Core's own, or one on a teammate's request, is not.
 */
async function ownerRequest(
  turnId: string,
  found: NonNullable<Awaited<ReturnType<typeof turnPlan>>>,
): Promise<boolean> {
  if (
    !isStoredSystemTurnRoute(found.turn) &&
    isOwnerRequest(found.turn, { schedules: true })
  )
    return true;
  if (found.turn.source !== "EVENT" || found.requestId === turnId) return false;
  const first = await prisma.sokoBotTurn.findUnique({
    where: { id: found.requestId },
    select: OWNER_TURN,
  });
  return (
    first?.sokoBotId === found.turn.sokoBotId &&
    !isStoredSystemTurnRoute(first) &&
    isOwnerRequest(first, { schedules: true })
  );
}

/**
 * The plan's open steps, for the keep-going nudge and the time-up report,
 * so they name what is left rather than "the brief". Null without any.
 */
export async function openStepsNote(turnId: string): Promise<string | null> {
  const found = await turnPlan(turnId);
  if (!found || !openSteps(found.plan).length) return null;
  const saves = await savesSince(
    found,
    await requestTurnIds(found.turn.sokoBotId, found.requestId, turnId),
  );
  return [
    `Open steps in your plan (revision ${found.plan.revision}):\n${stepList(openSteps(found.plan), saves)}`,
    savedNote(saves, found.plan.revision).trim(),
  ]
    .filter(Boolean)
    .join("\n");
}

function savesSince(
  found: NonNullable<Awaited<ReturnType<typeof turnPlan>>>,
  turnIds: readonly string[],
  revision = found.plan.revision,
) {
  return savesSincePlan(
    found.turn.sokoBotId,
    found.requestId,
    revision,
    turnIds,
  );
}

/**
 * Saves of the request that did not end done and that no later done call
 * made good (the same effect: input covering the failed call's, a retry of
 * the same message, or a target/field-aware retry; the same target alone is
 * not): refused, failed, unconfirmed, or a Studio job still running with
 * nothing waiting on it. Unconfirmed (`UNKNOWN`) saves are never silently
 * cleared by a later done call because they still require read-back. All of
 * them count, however many the request made.
 */
function unsettled(saves: readonly SaveReceipt[]): SaveReceipt[] {
  return saves.filter(
    (save) =>
      save.outcome !== "done" &&
      (save.outcome === "unconfirmed" ||
        !saves.some(
          (later) =>
            later.outcome === "done" && sameEffect(save.call, later.call),
        )) &&
      (save.outcome !== "started" ||
        STUDIO_JOB_CAPABILITIES.has(save.capability)),
  );
}

/**
 * Every step is marked done (or done + skipped with none blocked), yet Core's
 * receipts for the request disagree: the turn goes back once to recover, or
 * to mark the step blocked and say so, rather than answering that it all
 * worked.
 */
/**
 * The reply says the bot itself made a change ("I scheduled", "we've
 * published"), in the claim check's words; a report of what someone else
 * did ("Jamie scheduled it") is not one, nor are quoted words, blockquotes,
 * code spans, conditional hypotheses ("If I scheduled..."), or generic
 * chat-delivery verbs ("I prepared a summary below") without a tool artifact.
 */
const OWN_CHANGE_CLAIM = new RegExp(
  String.raw`\b(?:I|we)(?:'ve| have| just| also| now){0,4}\s+${CHANGE_CLAIM.source}`,
  "gi",
);
const QUOTED = /“[^“”]*”|"[^"]*"|«[^«»]*»|„[^„“”]*[“”]/g;
const BLOCKQUOTE_LINE = /^[ \t]*>.*$/gm;
const CONDITIONAL_PREFIX =
  /\b(?:if|unless|whether|suppose|assuming|in case)\s+$/i;
const GENERIC_DELIVERY_VERBS = new Set(["prepared", "made", "started"]);
const TOOL_ARTIFACT_FOLLOWING =
  /^(?:\s+(?:the|a|an|your|our|this|that|these|those|new|updated|final|\d+)){0,3}\s+(?:social\s+posts?|posts?|threads?|tasks?|schedules?|campaigns?|ad\s+campaigns?|emails?|email\s+drafts?|messages?|files?|folders?|tables?|rows?|columns?|contacts?|projects?|reminders?|newsletters?|issues?|announcements?|strategies|strategy|images?|videos?|voiceovers?|reels?|shorts?|jobs?|runs?|agents?|skills?|brand\s+brain)\b/i;

/** Strips Markdown fenced code blocks and inline backtick code spans in O(n) time. */
function stripCodeSpans(text: string): string {
  const lines = text.split("\n");
  const keptLines: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (fenceChar === null) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed);
      if (open?.[1]) {
        fenceChar = open[1][0] as "`" | "~";
        fenceLen = open[1].length;
        continue;
      }
      keptLines.push(line);
    } else {
      const close =
        fenceChar === "`"
          ? /^(`{3,})\s*$/.exec(trimmed)
          : /^(~{3,})\s*$/.exec(trimmed);
      if (close?.[1] && close[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
  const withoutFences = keptLines.join("\n");
  if (!withoutFences.includes("`")) return withoutFences;
  const runs: Array<{ start: number; end: number; len: number }> = [];
  const byLen = new Map<number, number[]>();
  for (let i = 0; i < withoutFences.length; ) {
    if (withoutFences[i] !== "`") {
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < withoutFences.length && withoutFences[end] === "`") {
      end += 1;
    }
    const len = end - i;
    const idx = runs.length;
    runs.push({ start: i, end, len });
    const bucket = byLen.get(len);
    if (bucket) bucket.push(idx);
    else byLen.set(len, [idx]);
    i = end;
  }
  const cursors = new Map<number, number>();
  let out = "";
  let pos = 0;
  for (let r = 0; r < runs.length; r++) {
    const open = runs[r];
    if (!open || open.start < pos) continue;
    const bucket = byLen.get(open.len);
    if (!bucket) continue;
    let cursor = cursors.get(open.len) ?? 0;
    while (cursor < bucket.length && (bucket[cursor] ?? 0) <= r) cursor += 1;
    cursors.set(open.len, cursor);
    if (cursor >= bucket.length) continue;
    const closeIdx = bucket[cursor];
    const close = closeIdx !== undefined ? runs[closeIdx] : undefined;
    if (!close) continue;
    cursors.set(open.len, cursor + 1);
    out += withoutFences.slice(pos, open.start);
    pos = close.end;
  }
  return out + withoutFences.slice(pos);
}

/** Whether `draft` makes an unquoted, non-conditional first-person change claim. */
export function hasOwnChangeClaim(draft: string): boolean {
  const raw = parseActionNarrativeText(draft)?.message ?? draft;
  const words = stripCodeSpans(raw.replace(BLOCKQUOTE_LINE, "")).replace(
    QUOTED,
    "",
  );
  for (const match of words.matchAll(OWN_CHANGE_CLAIM)) {
    const index = match.index ?? 0;
    const before = words.slice(Math.max(0, index - 32), index);
    if (CONDITIONAL_PREFIX.test(before)) continue;
    const verb = (match[1] ?? "").toLowerCase();
    if (!GENERIC_DELIVERY_VERBS.has(verb)) return true;
    const after = words.slice(
      index + match[0].length,
      index + match[0].length + 80,
    );
    if (TOOL_ARTIFACT_FOLLOWING.test(after)) return true;
  }
  return false;
}

async function receiptsDisagree(
  planRef: { sokoBotId: string; requestId: string; plan: ChainPlan },
  turnIds: readonly string[],
  draft: string,
): Promise<string | null> {
  if (
    openSteps(planRef.plan).length > 0 ||
    planRef.plan.steps.some((step) => step.status === "blocked") ||
    !planRef.plan.steps.some((step) => step.status === "done")
  ) {
    return null;
  }
  // Query ALL request change calls across turnIds with no rev-1 createdAt
  // cutoff so writes made before or concurrently with update_plan(rev 1) are
  // never dropped.
  const saves = await savesSincePlan(
    planRef.sokoBotId,
    planRef.requestId,
    undefined,
    turnIds,
  );
  // A plan can be all reading and answering; but one whose reply says the
  // bot made a change, with no change even tried anywhere in the request,
  // is done only in words. A change on record, however it ended, is judged
  // by its receipt below (read back an unconfirmed one, never redo it).
  if (!saves.length && hasOwnChangeClaim(draft))
    return `Your plan marks every step done and your reply says you made or changed something, but Core has no record of any change in this request. If the owner asked for that change in this request, make it now with the tools, or call update_plan (revision ${planRef.plan.revision}) and mark its step blocked with the reason. If they did not ask for it, or those are someone else's words, change nothing: reword the reply so it does not say you made a change, and say whose words they are.\n${UNSENT_DRAFT_REPLY_REMINDER}`;
  const left = unsettled(saves);
  if (!left.length) return null;
  const lines = receiptLines(left);
  return `Your plan marks every step done, but Core's receipts for this request show:\n${lines}\nBefore you answer, put each right. A save that did not happen: do it again if you can. One Core could not confirm: read back whether it happened, and never repeat it blind. A Studio job still running: wait_for it so its result follows. One you cannot put right: call update_plan (revision ${planRef.plan.revision}) and mark its step blocked with the reason. Then reply, saying plainly what did not happen.\n${UNSENT_DRAFT_REPLY_REMINDER}`;
}

const MAX_REQUEST_DEPTH = 6;
const MAX_REQUEST_TURNS = 100;

/**
 * Every turn of the request below its first: background runs, Coworker or
 * Agent follow-up wakes and watch wakes, finished ones included, since a run
 * that ended may have left a watch or a hand-over behind.
 */
async function requestTurnIds(
  sokoBotId: string,
  requestId: string,
  turnId: string,
): Promise<string[]> {
  const found = new Set([requestId, turnId]);
  let frontier = [...found];
  for (
    let depth = 0;
    depth < MAX_REQUEST_DEPTH &&
    frontier.length &&
    found.size < MAX_REQUEST_TURNS;
    depth++
  ) {
    const [children, handedOver, watched] = await Promise.all([
      prisma.sokoBotTurn.findMany({
        where: { sokoBotId, parentTurnId: { in: frontier } },
        select: { id: true },
        take: MAX_REQUEST_TURNS,
      }),
      prisma.sokoBotDelegation.findMany({
        where: { turnId: { in: frontier }, followUpTurnId: { not: null } },
        select: { followUpTurnId: true },
        take: MAX_REQUEST_TURNS,
      }),
      prisma.sokoBotWatch.findMany({
        where: { turnId: { in: frontier }, firedTurnId: { not: null } },
        select: { firedTurnId: true },
        take: MAX_REQUEST_TURNS,
      }),
    ]);
    const next = [
      ...children.map((row) => row.id),
      ...handedOver.map((row) => row.followUpTurnId),
      ...watched.map((row) => row.firedTurnId),
    ].filter((id): id is string => id !== null && !found.has(id));
    for (const id of next) found.add(id);
    frontier = [...new Set(next)];
  }
  return [...found];
}

/**
 * The request still waits on someone else, from any of its turns: a
 * hand-over whose follow-up has not come back, a watch, or a background run.
 * Pushing the bot on would only make it poll.
 */
async function waitingOnOthers(
  turnId: string,
  turnIds: readonly string[],
): Promise<boolean> {
  const ids = [...turnIds];
  const [delegation, watch, run] = await Promise.all([
    prisma.sokoBotDelegation.findFirst({
      where: {
        turnId: { in: ids },
        followUp: { not: null },
        followUpTurnId: null,
      },
      select: { id: true },
    }),
    prisma.sokoBotWatch.findFirst({
      where: { turnId: { in: ids }, status: "WAITING" },
      select: { id: true },
    }),
    prisma.sokoBotTurn.findFirst({
      where: {
        parentTurnId: { in: ids },
        id: { not: turnId },
        status: { in: [...ACTIVE_RUN_STATUSES] },
      },
      select: { id: true },
    }),
  ]);
  return Boolean(delegation || watch || run);
}

/** A receipt's outcome as Core recorded it, and what the bot should do. */
type ReceiptOutcome = "done" | "started" | "not done" | "unconfirmed";

interface SaveReceipt {
  capability: string;
  /** What it was about: the file's name, and Core's id for it. */
  label: string;
  /** The artifact's name as a step might say it, lower case. */
  names: string[];
  outcome: ReceiptOutcome;
  /** The call itself, to match a recovery to the effect it was for. */
  call: RecoverableCall;
}

const SHOWN_RECEIPTS = 20;

/** One line per receipt, the newest last, cut to a readable number. */
function receiptLines(saves: readonly SaveReceipt[]): string {
  const shown = saves.slice(-SHOWN_RECEIPTS);
  const hidden = saves.length - shown.length;
  return [
    ...(hidden ? [`- (${hidden} earlier not shown)`] : []),
    ...shown.map(
      (save) =>
        `- ${save.capability}${save.label ? ` (${save.label})` : ""}: ${OUTCOME_WORDS[save.outcome]}`,
    ),
  ].join("\n");
}

const nameSchema = z.object({
  filename: z.string().optional(),
  name: z.string().optional(),
  title: z.string().optional(),
});

/** The artifact a receipt is about, so two saves of one tool tell apart. */
function artifactName(result: unknown): string | undefined {
  const named = nameSchema.safeParse(result).data;
  return (named?.filename ?? named?.name ?? named?.title)
    ?.replace(/\s+/g, " ")
    .slice(0, 80);
}

const pendingStrategyApprovalSchema = z.object({
  notApplied: z.string().optional(),
  upcomingPosts: z.string().optional(),
});

function isPendingStrategyApprovalResult(
  capability: string | undefined,
  result: unknown,
): boolean {
  if (capability !== "write_strategy") return false;
  const parsed = pendingStrategyApprovalSchema.safeParse(result).data;
  if (!parsed) return false;
  return (
    Boolean(parsed.notApplied?.trim()) ||
    (typeof parsed.upcomingPosts === "string" &&
      parsed.upcomingPosts.startsWith("unchanged:"))
  );
}

function receiptLabel(
  targetId: string | null,
  result: unknown,
  capability?: string,
): string {
  const name = artifactName(result);
  // A strategy save has no ledger target; its version is what it made.
  const version = z.object({ versionId: z.string() }).safeParse(result)
    .data?.versionId;
  const id = targetId ?? version;
  const pendingApproval = isPendingStrategyApprovalResult(capability, result)
    ? "pending owner approval"
    : null;
  return [name ? `"${name}"` : null, id ? `id ${id}` : null, pendingApproval]
    .filter(Boolean)
    .join(", ");
}

/** "Minutes.md" is named "minutes.md". */
function receiptNames(result: unknown): string[] {
  const name = artifactName(result)?.toLowerCase().trim();
  return name && name.length >= 3 ? [name] : [];
}

const FILE_NAME = /[\w-]+(?:\.[\w-]+)*\.[a-z0-9]{1,5}\b/gi;

function namesIn(text: string): string[] {
  return (text.toLowerCase().match(FILE_NAME) ?? []).map((name) =>
    name.replace(/\.$/, ""),
  );
}

/** The step names this file: as a whole file token, not a shared word. */
function names(step: PlanStep, name: string): boolean {
  return name.includes(" ")
    ? step.step.toLowerCase().includes(name)
    : namesIn(step.step).includes(name);
}

const STUDIO_RUNNING = new Set(["PENDING", "SUBMITTING", "QUEUED", "RUNNING"]);
const STUDIO_NOT_MADE = new Set(["FAILED", "CANCELED", "ORPHANED"]);

function isRecordedChangeCall(
  call: { capability: string; disposition: string | null; input: unknown },
  writes: ReadonlySet<string>,
): boolean {
  return (
    writes.has(call.capability) ||
    call.disposition === "UNKNOWN" ||
    isExternalEffectToolCall(call.capability, call.input)
  );
}

/**
 * Loads Studio job statuses in a single batched query so receipt resolution
 * never issues N+1 `projectImageJob.findUnique` calls.
 */
async function loadStudioJobStatuses(
  calls: ReadonlyArray<{
    capability: string;
    status?: string;
    disposition: string | null;
    targetId: string | null;
    result: unknown;
  }>,
): Promise<Map<string, string>> {
  const studioIds = [
    ...new Set(
      calls
        .filter(
          (call) =>
            call.disposition !== "REJECTED" &&
            call.disposition !== "UNKNOWN" &&
            call.status !== "FAILED" &&
            call.status !== "PENDING" &&
            !z.object({ writing: z.literal(true) }).safeParse(call.result)
              .success &&
            !RECORDED_SAVES[call.capability] &&
            STUDIO_JOB_CAPABILITIES.has(call.capability) &&
            typeof call.targetId === "string" &&
            call.targetId.length > 0,
        )
        .map((call) => call.targetId as string),
    ),
  ];
  if (studioIds.length === 0) return new Map();
  const jobs = await prisma.projectImageJob.findMany({
    where: { id: { in: studioIds } },
    select: { id: true, status: true },
  });
  return new Map(jobs.map((job) => [job.id, job.status]));
}

/**
 * The outcome Core recorded. Refused is not done; uncertain is unconfirmed,
 * since it may have happened. A Studio job is done only once it made its
 * asset. A Core-checked save (#8278's recorded saves) is done when its own
 * check says so; anything else completed is done.
 */
function receiptOutcome(
  call: {
    capability: string;
    status?: string;
    disposition: string | null;
    targetId: string | null;
    result: unknown;
  },
  studioStatuses: ReadonlyMap<string, string>,
): ReceiptOutcome {
  if (call.disposition === "REJECTED") return "not done";
  if (call.disposition === "UNKNOWN") return "unconfirmed";
  if (call.status === "FAILED") return "not done";
  if (call.status === "PENDING") return "unconfirmed";
  // A save Core is still writing (write_strategy's { writing: true }).
  if (z.object({ writing: z.literal(true) }).safeParse(call.result).success)
    return "started";
  const recorded = RECORDED_SAVES[call.capability];
  if (recorded)
    return !recorded.confirmed || recorded.confirmed(call.result)
      ? "done"
      : "not done";
  if (!STUDIO_JOB_CAPABILITIES.has(call.capability)) return "done";
  if (!call.targetId) return "unconfirmed";
  const status = studioStatuses.get(call.targetId);
  if (status === "SUCCEEDED") return "done";
  if (status && STUDIO_RUNNING.has(status)) return "started";
  return status && STUDIO_NOT_MADE.has(status) ? "not done" : "unconfirmed";
}

/**
 * What the request saved across `turnIds` (optionally scoped to calls strictly
 * after `update_plan` `revision`, for open-step notes "Since your plan's
 * revision N"), from Core's own receipts and their recorded outcomes. When
 * `revision` is omitted, every recorded change call across the request is
 * included, including writes made before or concurrently with rev 1 and
 * non-`changeTools` external effects matching `completionEvidence`.
 */
async function savesSincePlan(
  sokoBotId: string,
  requestId: string,
  revision: number | undefined,
  turnIds: readonly string[],
): Promise<SaveReceipt[]> {
  let since: Date | undefined;
  if (revision !== undefined) {
    const written = await prisma.sokoBotToolCall.findFirst({
      where: {
        turn: { sokoBotId },
        capability: "update_plan",
        status: { not: "FAILED" },
        AND: [
          { result: { path: ["requestId"], equals: requestId } },
          { result: { path: ["revision"], equals: revision } },
        ],
      },
      select: { createdAt: true },
    });
    if (!written) return [];
    since = written.createdAt;
  }
  const writes = changeTools();
  const calls = await prisma.sokoBotToolCall.findMany({
    where: {
      turnId: { in: [...turnIds] },
      ...(since ? { createdAt: { gt: since } } : {}),
      OR: [
        { status: { in: ["COMPLETED", "FAILED"] } },
        { status: "PENDING", disposition: "UNKNOWN" },
      ],
    },
    orderBy: { createdAt: "asc" },
    select: {
      capability: true,
      status: true,
      disposition: true,
      targetId: true,
      result: true,
      input: true,
      createdAt: true,
    },
  });
  const changeCalls = calls.filter((call) =>
    isRecordedChangeCall(call, writes),
  );
  const studioStatuses = await loadStudioJobStatuses(changeCalls);
  return changeCalls.map((call) => ({
    capability: call.capability,
    label: receiptLabel(call.targetId, call.result, call.capability),
    names: receiptNames(call.result),
    outcome: receiptOutcome(call, studioStatuses),
    call,
  }));
}

const OUTCOME_WORDS: Record<ReceiptOutcome, string> = {
  done: "done",
  started: "started, not finished yet",
  "not done": "did not happen",
  unconfirmed: "Core could not confirm whether it happened",
};

/** The saves the plan does not show yet, and what to do about them. */
function savedNote(saves: readonly SaveReceipt[], revision: number): string {
  if (!saves.length) return "";
  const lines = receiptLines(saves);
  return `Since your plan's revision ${revision}, Core's receipts show:\n${lines}\nA step these saves finished is done: mark it done with update_plan (revision ${revision}), do not do it again, and never call it still to do. A saved file proves only that it was saved: a step that also needs it attached, sent or used is done only once that is done too. A step whose save did not happen is still open: do it again if you can, or mark it blocked with the reason. One whose work only started is under way: do not start it again; wait for it (follow what its tool said) and keep its step in progress until it finishes. One Core could not confirm may have happened: read back whether it did before anything else, never repeat it blind, and if you cannot tell, mark it blocked with the reason and say so.\n`;
}

/** The draft asks the owner something: its clarification, or a question. */
function asksOwner(draft: string): boolean {
  const narrative = parseActionNarrativeText(draft);
  return narrative
    ? narrative.kind === "CLARIFY" || narrative.question !== null
    : /\?(\s|$)/.test(draft);
}

/**
 * The turn still stops on the owner: a decision nobody has answered, or a
 * refusal no later call of the same tool made good.
 */
async function ownerBlocker(turnId: string): Promise<boolean> {
  const decision = await prisma.sokoBotPendingDecision.findFirst({
    where: { turnId, status: "PENDING" },
    select: { id: true },
  });
  if (decision) return true;
  const calls = await prisma.sokoBotToolCall.findMany({
    where: { turnId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { capability: true, status: true, errorKind: true },
  });
  return calls.some(
    (call, index) =>
      call.errorKind === SOKO_BOT_TOOL_REFUSED &&
      !calls
        .slice(index + 1)
        .some(
          (later) =>
            later.capability === call.capability &&
            later.status === "COMPLETED",
        ),
  );
}

const waitForReadyResultSchema = z.object({
  waiting: z.literal(false),
  outcome: z.string().optional(),
  note: z.string().optional(),
});

/**
 * Core write receipts, read summaries, ready `wait_for` results, and unresolved
 * refusals across all turns of a request, for the Jev completion decider (E3).
 */
async function completionEvidence(
  turnId: string,
  turnIds: readonly string[],
): Promise<{
  receipts: CompletionReceiptSummary[];
  readCalls: CompletionReadSummary[];
  readyWaits: CompletionReadyWaitSummary[];
  pendingDecisionCount: number;
  unresolvedRefusals: CompletionRefusalSummary[];
}> {
  const writes = changeTools();
  const [calls, pendingDecisionCount] = await Promise.all([
    prisma.sokoBotToolCall.findMany({
      where: {
        turnId: { in: [...turnIds] },
        OR: [
          { status: { in: ["COMPLETED", "FAILED"] } },
          { status: "PENDING", disposition: "UNKNOWN" },
        ],
      },
      // Read all settled calls plus in-flight uncertain (PENDING/UNKNOWN)
      // external effects so reads never evict earlier writes and unresolved
      // receipts are never dropped.
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        turnId: true,
        capability: true,
        input: true,
        status: true,
        disposition: true,
        targetId: true,
        result: true,
        errorKind: true,
        errorDetail: true,
      },
    }),
    prisma.sokoBotPendingDecision.count({
      where: { turnId, status: "PENDING" },
    }),
  ]);

  const isChangeCall = (call: (typeof calls)[number]) =>
    isRecordedChangeCall(call, writes);

  const writeCalls = calls.filter(isChangeCall);
  const studioStatuses = await loadStudioJobStatuses(writeCalls);
  const receipts: CompletionReceiptSummary[] = writeCalls.map((call) => ({
    capability: call.capability,
    label: receiptLabel(call.targetId, call.result, call.capability),
    outcome: receiptOutcome(call, studioStatuses),
    errorKind: call.errorKind,
    errorDetail: call.errorDetail,
  }));

  const readsByCap = new Map<string, CompletionReadSummary>();
  for (const call of calls) {
    if (
      call.status === "PENDING" ||
      isChangeCall(call) ||
      call.capability === "update_plan"
    )
      continue;
    const entry = readsByCap.get(call.capability) ?? {
      capability: call.capability,
      completedCount: 0,
      failedCount: 0,
    };
    if (call.status === "COMPLETED") entry.completedCount += 1;
    else entry.failedCount += 1;
    readsByCap.set(call.capability, entry);
  }

  const turnCalls = calls.filter((call) => call.turnId === turnId);
  const readyWaits: CompletionReadyWaitSummary[] = [];
  for (const call of turnCalls) {
    if (call.capability !== "wait_for" || call.status !== "COMPLETED") continue;
    const parsed = waitForReadyResultSchema.safeParse(call.result);
    if (!parsed.success) continue;
    readyWaits.push({
      outcome: parsed.data.outcome ?? null,
      note: parsed.data.note ?? null,
    });
  }
  const unresolvedRefusals: CompletionRefusalSummary[] = [];
  for (let index = 0; index < turnCalls.length; index++) {
    const call = turnCalls[index];
    if (!call || call.errorKind !== SOKO_BOT_TOOL_REFUSED) continue;
    const madeGood = turnCalls
      .slice(index + 1)
      .some(
        (later) =>
          later.capability === call.capability &&
          later.status === "COMPLETED" &&
          later.disposition !== "REJECTED" &&
          later.disposition !== "UNKNOWN",
      );
    if (!madeGood) {
      unresolvedRefusals.push({
        capability: call.capability,
        errorDetail: call.errorDetail,
      });
    }
  }

  return {
    receipts,
    readCalls: [...readsByCap.values()],
    readyWaits,
    pendingDecisionCount,
    unresolvedRefusals,
  };
}

/**
 * Turns eligible for the Jev completion decider: direct owner chat/custom
 * schedule requests, plus owner-originated delegation/watch follow-up wakes.
 * Built-in system rhythms (both personal and shared bots) and
 * autonomous/teammate turns stay out.
 */
async function completionTurnEligibility(
  turn: {
    id: string;
    sokoBotId: string;
    source: string;
    classifierVersion?: string | null;
    classification?: unknown;
    chainDepth: number;
    askedByUserId: string | null;
    requestedByUserId: string | null;
    parentTurnId: string | null;
    parentTurn: {
      source: string;
      chainDepth: number;
      askedByUserId: string | null;
      requestedByUserId: string | null;
    } | null;
  },
  requestId: string,
): Promise<{
  eligible: boolean;
  isFollowUpWake: boolean;
  rootRequest: string | null;
}> {
  if (
    turn.requestedByUserId !== null &&
    !isStoredSystemTurnRoute(turn) &&
    isOwnerRequest(turn, { schedules: true })
  ) {
    return { eligible: true, isFollowUpWake: false, rootRequest: null };
  }
  if (turn.source === "EVENT" && requestId !== turn.id) {
    const root = await prisma.sokoBotTurn.findUnique({
      where: { id: requestId },
      select: {
        sokoBotId: true,
        source: true,
        classifierVersion: true,
        classification: true,
        chainDepth: true,
        askedByUserId: true,
        requestedByUserId: true,
        parentTurnId: true,
        userMessage: true,
        parentTurn: {
          select: {
            source: true,
            chainDepth: true,
            askedByUserId: true,
            requestedByUserId: true,
          },
        },
      },
    });
    if (
      root &&
      root.sokoBotId === turn.sokoBotId &&
      root.requestedByUserId !== null &&
      !isStoredSystemTurnRoute(root) &&
      isOwnerRequest(root, { schedules: true })
    ) {
      return {
        eligible: true,
        isFollowUpWake: true,
        rootRequest: root.userMessage,
      };
    }
  }
  return { eligible: false, isFollowUpWake: false, rootRequest: null };
}

async function runPlanLoopDoneCheck(input: {
  turnId: string;
  sessionId: string;
  draft: string;
  sokoBotId: string;
  requestId: string;
  plan: ChainPlan;
  turnIds: readonly string[];
  hasTools: boolean;
}): Promise<string | null> {
  const open = openSteps(input.plan);
  const claim = () =>
    new RuntimeEventLog(input.turnId, input.sessionId).appendUnless(
      runtimeEvent(DONE_CHECK_BOUNCED_EVENT, {
        openSteps: open.map((step) => step.id),
      }),
      [DONE_CHECK_BOUNCED_EVENT],
    );
  if (!open.length) {
    if (!input.hasTools) return null;
    if (await waitingOnOthers(input.turnId, input.turnIds)) return null;
    const disagree = await receiptsDisagree(
      {
        sokoBotId: input.sokoBotId,
        requestId: input.requestId,
        plan: input.plan,
      },
      input.turnIds,
      input.draft,
    );
    return disagree && (await claim()) ? disagree : null;
  }
  const working = open.some((step) => step.status === "in_progress");
  if (!working && (await waitingOnOthers(input.turnId, input.turnIds)))
    return null;
  const onOwner = asksOwner(input.draft) || (await ownerBlocker(input.turnId));
  // Waiting on the owner with one step left: the answer is what that step
  // needs, so the question goes to them now. With more, the rest may not.
  if (onOwner && open.length === 1) return null;
  const saves = await savesSincePlan(
    input.sokoBotId,
    input.requestId,
    input.plan.revision,
    input.turnIds,
  );
  if (!(await claim())) return null;
  const known = savedNote(saves, input.plan.revision);
  if (onOwner)
    return `You are waiting on the owner, and your plan still lists open steps:\n${stepList(open, saves)}\n${known}Call update_plan (revision ${input.plan.revision}) and mark each step that needs their answer blocked, with blockedOn owner and the question as its reason. Do the steps that do not need it now. Then reply, asking your question again.\n${UNSENT_DRAFT_REPLY_REMINDER}`;
  return `Your plan still lists open steps:\n${stepList(open, saves)}\n${known}Do what you can of the rest now. A step that waits on someone: call update_plan (revision ${input.plan.revision}) and mark it blocked, with blockedOn and a reason; one no longer needed: skipped, with a reason. Then reply.\n${UNSENT_DRAFT_REPLY_REMINDER}`;
}

/**
 * The done check (planLoop + optional E3 Jev completion decider):
 * - planLoop only (#8340, #8413): a foreground owner turn about to answer
 *   while its plan still lists steps to do, or when every step is marked done
 *   but Core's receipts disagree, is sent back once.
 * - completionDecider (E3): Jev chooses finish / continue / ask_owner from
 *   Core receipts, the plan (if any), and the draft, with host pre-filtering,
 *   stale re-check, structured decision receipts, and fallback to planLoop or
 *   finish. Works standalone or combined with planLoop (when combined,
 *   deterministic receipt disagreement on an all-done plan runs first on the
 *   same single-bounce lock).
 */
export async function evaluateTurnDoneCheck(input: {
  turnId: string;
  sessionId: string;
  draft: string;
}): Promise<string | null> {
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: input.turnId },
    select: {
      id: true,
      ...OWNER_TURN,
      userMessage: true,
      capabilityNames: true,
    },
  });
  if (!turn) return null;
  const version = await resolveSokoBotVersion(turn.versionId);

  if (!version.completionDecider) {
    if (!version.planLoop) return null;
    const requestId = await resolveRequestId(input.turnId);
    const plan = await readRequestPlan(turn.sokoBotId, requestId);
    if (!plan || !(await ownerRequest(input.turnId, { turn, requestId, plan })))
      return null;
    const turnIds = await requestTurnIds(
      turn.sokoBotId,
      requestId,
      input.turnId,
    );
    return runPlanLoopDoneCheck({
      turnId: input.turnId,
      sessionId: input.sessionId,
      draft: input.draft,
      sokoBotId: turn.sokoBotId,
      requestId,
      plan,
      turnIds,
      hasTools: turn.capabilityNames.length > 0,
    });
  }

  const requestId = await resolveRequestId(input.turnId);
  const eligibility = await completionTurnEligibility(turn, requestId);
  if (!eligibility.eligible) return null;

  const hasPlanLoop = version.planLoop === true;
  const [plan, turnIds, bouncedEvent] = await Promise.all([
    hasPlanLoop
      ? readRequestPlan(turn.sokoBotId, requestId)
      : Promise.resolve(null),
    requestTurnIds(turn.sokoBotId, requestId, input.turnId),
    prisma.sokoBotRuntimeEvent.findFirst({
      where: { turnId: input.turnId, type: DONE_CHECK_BOUNCED_EVENT },
      select: { id: true },
    }),
  ]);
  const open = plan ? openSteps(plan) : [];
  let precheckedWaiting: boolean | undefined;
  if (
    hasPlanLoop &&
    plan &&
    !open.length &&
    bouncedEvent === null &&
    turn.capabilityNames.length > 0
  ) {
    precheckedWaiting = await waitingOnOthers(input.turnId, turnIds);
    if (!precheckedWaiting) {
      const disagree = await receiptsDisagree(
        { sokoBotId: turn.sokoBotId, requestId, plan },
        turnIds,
        input.draft,
      );
      if (disagree) {
        const claimed = await new RuntimeEventLog(
          input.turnId,
          input.sessionId,
        ).appendUnless(
          runtimeEvent(DONE_CHECK_BOUNCED_EVENT, {
            openSteps: [],
          }),
          [DONE_CHECK_BOUNCED_EVENT],
        );
        return claimed ? disagree : null;
      }
    }
  }
  const [waiting, evidence] = await Promise.all([
    precheckedWaiting !== undefined
      ? Promise.resolve(precheckedWaiting)
      : waitingOnOthers(input.turnId, turnIds),
    completionEvidence(input.turnId, turnIds),
  ]);

  const writes = changeTools();
  const availableWriteTools = turn.capabilityNames.filter((name) =>
    writes.has(name),
  );
  const availableReadToolCount = turn.capabilityNames.filter(
    (name) => !writes.has(name) && name !== "update_plan",
  ).length;

  const ctx: CompletionDeciderContext = {
    request: turn.userMessage,
    rootRequest: eligibility.rootRequest,
    isFollowUpWake: eligibility.isFollowUpWake,
    turnSource: turn.source,
    draft: input.draft,
    plan,
    openSteps: open,
    receipts: evidence.receipts,
    readCalls: evidence.readCalls,
    ...(evidence.readyWaits.length > 0
      ? { readyWaits: evidence.readyWaits }
      : {}),
    pendingDecisionCount: evidence.pendingDecisionCount,
    unresolvedRefusals: evidence.unresolvedRefusals,
    waitingOnOthers: waiting,
    availableWriteTools,
    availableReadToolCount,
    alreadyBounced: bouncedEvent !== null,
    hasPlanLoop,
  };

  let recheckedPlan: ChainPlan | null = plan;
  const decision = await decideCompletionWithJev(ctx, {
    recheckState: async () => {
      const [freshBounce, freshWaiting, freshPlan] = await Promise.all([
        prisma.sokoBotRuntimeEvent.findFirst({
          where: { turnId: input.turnId, type: DONE_CHECK_BOUNCED_EVENT },
          select: { id: true },
        }),
        waitingOnOthers(input.turnId, turnIds),
        hasPlanLoop
          ? readRequestPlan(turn.sokoBotId, requestId)
          : Promise.resolve(null),
      ]);
      recheckedPlan = freshPlan;
      const freshOpen = freshPlan ? openSteps(freshPlan) : null;
      return {
        alreadyBounced: freshBounce !== null,
        waitingOnOthers: freshWaiting,
        openStepIds: freshOpen ? freshOpen.map((step) => step.id) : null,
        hasInProgressStep:
          freshOpen?.some((step) => step.status === "in_progress") ?? false,
        hasTools: turn.capabilityNames.length > 0,
      };
    },
  });

  const log = new RuntimeEventLog(input.turnId, input.sessionId);
  const recordReceipt = async (receipt = decision.receipt) => {
    if (
      receipt.validation === "skipped_prefilter" &&
      receipt.validationDetail === "already_bounced"
    )
      return;
    await log
      .append(
        runtimeEvent(
          COMPLETION_DECIDER_EVENT,
          receiptToRuntimeEventData(receipt),
        ),
      )
      .catch(() => undefined);
  };

  if (decision.usePlanLoopFallback && hasPlanLoop) {
    const freshPlan =
      recheckedPlan ??
      (await readRequestPlan(turn.sokoBotId, requestId)) ??
      plan;
    const prompt = freshPlan
      ? await runPlanLoopDoneCheck({
          turnId: input.turnId,
          sessionId: input.sessionId,
          draft: input.draft,
          sokoBotId: turn.sokoBotId,
          requestId,
          plan: freshPlan,
          turnIds,
          hasTools: turn.capabilityNames.length > 0,
        })
      : null;
    await recordReceipt({
      ...decision.receipt,
      outcome: prompt ? "continue" : "finish",
      bounced: prompt !== null,
    });
    return prompt;
  }

  if (
    decision.action === "continue" ||
    decision.action === "ask_owner_bounce"
  ) {
    const effectivePlan = recheckedPlan ?? plan;
    const effectiveOpen = effectivePlan ? openSteps(effectivePlan) : open;
    const claimed = await log.appendUnless(
      runtimeEvent(DONE_CHECK_BOUNCED_EVENT, {
        openSteps: effectiveOpen.map((step) => step.id),
        source: "completion_decider",
        chosenTarget: decision.receipt.chosenTarget,
      }),
      [DONE_CHECK_BOUNCED_EVENT],
    );
    if (!claimed) {
      await recordReceipt({
        ...decision.receipt,
        validation: "stale",
        validationDetail: "bounce_claim_race",
        fallback: true,
        fallbackPolicy: "finish",
        outcome: "finish",
        bounced: false,
      });
      return null;
    }
    const saves = effectivePlan
      ? await savesSincePlan(
          turn.sokoBotId,
          requestId,
          effectivePlan.revision,
          turnIds,
        )
      : [];
    const effectiveCtx: CompletionDeciderContext =
      effectivePlan === plan
        ? ctx
        : { ...ctx, plan: effectivePlan, openSteps: effectiveOpen };
    const prompt = buildCompletionBouncePrompt({
      ctx: effectiveCtx,
      decision,
      openStepsText: effectivePlan ? stepList(effectiveOpen, saves) : "",
      savedNoteText: effectivePlan
        ? savedNote(saves, effectivePlan.revision)
        : "",
    });
    await recordReceipt({
      ...decision.receipt,
      bounced: prompt !== null,
      outcome: prompt ? decision.receipt.outcome : "finish",
    });
    return prompt;
  }

  await recordReceipt();
  return null;
}
