import type { CmoShortFormTool } from "@sokosumi/soko-bot";
import {
  type LanguageModel,
  type ModelMessage,
  stepCountIs,
  type ToolSet,
} from "ai";
import {
  invokedToolName,
  unwrapDeferredToolCall,
} from "../lib/soko-bot/deferred-tools";
import {
  endedByShortForm,
  fullToolRoundAllowed,
  shortFormsIn,
  withShortForms,
} from "../lib/soko-bot/short-forms";
import {
  modelReasoningSummaryOptions,
  stepReasoningSummary,
  streamModelCall,
  withPromptCache,
} from "../lib/soko-bot/stream-model-call";
import {
  classifyCoreToolError,
  formatToolErrorRecoveryNote,
  type ToolErrorRecoveryEntry,
  TypedToolError,
} from "../lib/soko-bot/tool-errors";
import {
  PART_OUT_OF_BUDGET_NOTE,
  StepAdmission,
  type TurnTokenBudget,
} from "../lib/soko-bot/turn-budget";
import { endedByTool, toolEndedTurn } from "../lib/soko-bot/turn-parts";
import { compactHistory } from "./history";
import {
  FOREGROUND_BOUNCED_TIME_UP_PROMPT,
  FOREGROUND_REPORT_RESERVE_MS,
  FOREGROUND_TIME_UP_PROMPT,
  isFinalReport,
  isIdleRound,
  KEEP_GOING_PROMPT,
  MAX_IDLE_ROUNDS,
  MAX_KEEP_GOING_ROUNDS,
  MIN_ROUND_TIME_MS,
  REPORT_RESERVE_MS,
  reportText,
  TIME_UP_PROMPT,
  UNSENT_DRAFT_REPLY_REMINDER,
} from "./rounds";
import {
  type StallDetection,
  stallBlockedPrompt,
  stallNudgePrompt,
  TurnStallDetector,
  type TurnStallEvent,
} from "./stall-detector";
import type { TurnPicture } from "./turn-picture";

export interface TurnLoopInput {
  /** The provider's prompt cache key for this system and tool set. */
  cacheKey?: string | null;
  /** The key once the full save tools replace their short forms. */
  fullCacheKey?: string | null;
  model: LanguageModel;
  system: string;
  message: string;
  /** Pictures sent with the message, shown to the model after its words. */
  pictures?: readonly TurnPicture[];
  tools: ToolSet;
  maxSteps: number;
  /**
   * Input tokens the whole turn may spend, shared by its parts and its main
   * loop; none from an older Core.
   */
  budget?: TurnTokenBudget;
  /**
   * A turn part: when the allowance runs out it hands back what it has, or
   * a note, and makes no wrap-up call; the turn's own loop makes the one.
   */
  part?: boolean;
  background: boolean;
  /** Epoch ms by which the turn must have answered. */
  deadline: number;
  stopped: AbortSignal;
  /** Told each step's reasoning summary as the step ends, when it has one. */
  onReasoning?: (summary: string) => Promise<void>;
  historyAfterRound?: (
    messages: ModelMessage[],
    steps: Awaited<ReturnType<typeof streamModelCall>>["steps"],
  ) => ModelMessage[];
  now?: () => number;
  /**
   * Save tools offered in their short form until one is called; the next
   * round offers the full tool (cmo-v24).
   */
  shortForms?: readonly CmoShortFormTool[];
  /** Core's plan for the request (planLoop); none on other versions. */
  plan?: TurnLoopPlan;
  /** E8 deterministic stall detector; off on versions without the flag. */
  stallDetector?: boolean;
  /**
   * Capabilities callable on this turn (including deferred tools behind
   * `call_tool`), so nudges know whether `wait_for` or `update_plan` can run.
   */
  offeredCapabilities?: readonly string[];
  /** Told when the stall detector nudges or stops a turn. */
  onStall?: (event: TurnStallEvent) => void | Promise<void>;
  /** Deliver typed tool-error recovery hints as a fresh user-side note (E5). */
  typedToolErrors?: boolean;
}

export interface TurnLoopPlan {
  /**
   * The turn started with a plan from earlier in its request. Without one,
   * Core is asked nothing until the turn calls update_plan itself, so a
   * simple turn pays no extra call.
   */
  inherited: boolean;
  /**
   * Ask doneCheck before a foreground turn answers even when no plan exists
   * yet (experiment E3 completionDecider). openSteps still waits for a plan.
   */
  checkWithoutPlan?: boolean;
  /**
   * Asked once when a foreground turn is about to answer: a prompt sends it
   * back for one more round, null lets the answer through.
   */
  doneCheck: (draft: string) => Promise<string | null>;
  /** The plan's open steps, for the keep-going nudge and the time-up report. */
  openSteps: () => Promise<string | null>;
  /** Tools whose completed call Core records as a change (a receipt). */
  changeTools: ReadonlySet<string>;
}

const PLAN_ANSWER_TIMEOUT_MS = 10_000;
/** The time-up report waits at most this long for the open steps. */
const REPORT_PLAN_WAIT_MS = 2_000;

/** A nudge or time-up prompt that names the plan's open steps, when there are any. */
async function withOpenSteps(
  prompt: string,
  plan: TurnLoopPlan | undefined,
  withinMs: number,
): Promise<string> {
  const steps = plan ? await planAnswer(plan.openSteps, withinMs) : null;
  return steps ? `${prompt}\n\n${steps}` : prompt;
}

/**
 * Core's answer on the plan, or null when it does not come within the time
 * the turn can spare: an optional read never takes the answer's time.
 */
async function planAnswer(
  ask: () => Promise<string | null>,
  withinMs: number,
): Promise<string | null> {
  if (withinMs <= 0) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ask(),
      new Promise<null>((resolve) => {
        timer = setTimeout(
          () => resolve(null),
          Math.min(PLAN_ANSWER_TIMEOUT_MS, withinMs),
        );
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface TurnLoopResult {
  text: string;
  finishReason: string;
}

/**
 * Runs the model until it answers. A background run is nudged to keep going
 * until it reports DONE, stops working REPORT_RESERVE_MS before its deadline,
 * and then writes its report without tools.
 */
function modelIdOf(model: TurnLoopInput["model"]): string {
  return typeof model === "string" ? model : model.modelId;
}

function recoveryNoteForLastStep(
  steps: readonly {
    content: readonly {
      type: string;
      toolCallId?: string;
      toolName?: string;
      input?: unknown;
      error?: unknown;
    }[];
  }[],
): string | null {
  const last = steps.at(-1);
  if (!last) return null;
  const callInputs = new Map<string, unknown>();
  for (const part of last.content) {
    if (
      part.type === "tool-call" &&
      typeof part.toolCallId === "string" &&
      part.input !== undefined
    ) {
      callInputs.set(part.toolCallId, part.input);
    }
  }
  const entries: ToolErrorRecoveryEntry[] = [];
  for (const part of last.content) {
    if (part.type !== "tool-error" || typeof part.toolName !== "string")
      continue;
    const rawInput =
      part.input !== undefined
        ? part.input
        : typeof part.toolCallId === "string"
          ? callInputs.get(part.toolCallId)
          : undefined;
    const toolName = unwrapDeferredToolCall({
      toolName: part.toolName,
      input: rawInput,
    }).toolName;
    if (part.error instanceof TypedToolError) {
      entries.push({ toolName, payload: part.error.payload });
      continue;
    }
    if (
      part.error instanceof Error &&
      (part.error.name === "AI_InvalidToolInputError" ||
        part.error.name === "AI_NoSuchToolError" ||
        part.error.name === "ZodError")
    ) {
      entries.push({
        toolName,
        payload: classifyCoreToolError({
          errorName: part.error.name,
          message: part.error.message,
        }),
      });
    }
  }
  return entries.length > 0 ? formatToolErrorRecoveryNote(entries) : null;
}

export async function runTurnLoop(
  input: TurnLoopInput,
  callModel: typeof streamModelCall = streamModelCall,
): Promise<TurnLoopResult> {
  const now = input.now ?? Date.now;
  const signal = () =>
    AbortSignal.any([
      input.stopped,
      AbortSignal.timeout(Math.max(1_000, input.deadline - now())),
    ]);
  const remainingMs = Math.max(0, input.deadline - now());
  const reportReserve = input.background
    ? Math.min(REPORT_RESERVE_MS, remainingMs / 3)
    : Math.min(FOREGROUND_REPORT_RESERVE_MS, remainingMs / 5);
  const reportAt = input.deadline - reportReserve;
  const minRoundMs = Math.min(MIN_ROUND_TIME_MS, reportReserve);
  const timeUp = () => now() >= reportAt;
  const admission = new StepAdmission(input.budget);
  // Set once a step is refused: the allowance is spent, and the one call
  // left is the wrap-up below, without tools.
  let refused = false;
  const budgetSpent = () => {
    if (!admission.admit()) refused = true;
    return refused;
  };
  // Usage a call's steps carry beyond what its step callbacks booked: every
  // input token counts once, whichever way the model call reported it.
  let booked = 0;
  const bookUnreported = (
    steps: readonly { usage?: { inputTokens?: number | undefined } }[],
  ) => {
    const total = steps.reduce(
      (sum, step) => sum + (step.usage?.inputTokens ?? 0),
      0,
    );
    if (total > booked) admission.settle(total - booked);
    booked = 0;
    if (!admission.admit()) refused = true;
    else admission.release();
  };
  let messages: ModelMessage[] = [
    {
      role: "user",
      content: input.pictures?.length
        ? [
            { type: "text", text: input.message },
            ...input.pictures.map((picture) => ({
              type: "file" as const,
              ...picture,
            })),
          ]
        : input.message,
    },
  ];
  let stepsLeft = input.maxSteps;
  let text = "";
  let finishReason = "";
  let idleRounds = 0;
  let short = shortFormsIn(input.tools, input.shortForms ?? []);
  // A tool that ran in the done check's extra round counts as work even when
  // the model call around it then fails.
  const tools: ToolSet = input.plan
    ? Object.fromEntries(
        Object.entries(input.tools).map(([name, each]) => {
          const execute = each.execute;
          if (!execute) return [name, each];
          return [
            name,
            {
              ...each,
              execute: async (...args: Parameters<typeof execute>) => {
                const output = await execute(...args);
                if (draft) {
                  workedAfterCheck = true;
                  if (
                    input.plan?.changeTools.has(invokedToolName(name, args[0]))
                  )
                    changedAfterCheck = true;
                }
                return output;
              },
            },
          ];
        }),
      )
    : input.tools;
  const historyOptions = { keepLatestPlan: input.plan !== undefined };
  const compact = (history: readonly ModelMessage[]) =>
    compactHistory(history, undefined, historyOptions);
  let doneChecked = false;
  const stallDetector =
    input.stallDetector && !input.part ? new TurnStallDetector() : undefined;
  const offeredCapabilities = new Set(input.offeredCapabilities ?? []);
  let stalledOut: StallDetection | null = null;
  // Core is asked about the plan only once there is one: inherited, or
  // written in this turn.
  let activePlan = input.plan?.inherited ? input.plan : undefined;
  /** The reply the done check sent back, kept in case the extra round fails. */
  let draft: TurnLoopResult | undefined;
  /** The extra round called tools: the reply sent back no longer tells it all. */
  let workedAfterCheck = false;
  let changedAfterCheck = false;
  const roomForAnotherRound = () =>
    !refused &&
    stepsLeft > 1 &&
    reportAt - now() > minRoundMs &&
    // The extra round's step, and the wrap-up it may still need.
    (!input.budget ||
      input.budget.limit - input.budget.used - input.budget.reserved >=
        2 * input.budget.perStep);
  const fullKey = input.fullCacheKey ?? input.cacheKey;
  for (let round = 0; ; round++) {
    // The turn's other calls may have spent the allowance already.
    if (budgetSpent()) break;
    let roundStepCursor = 0;
    let pendingStall: StallDetection | null = null;
    const result = await callModel({
      model: input.model,
      system: input.system,
      messages: compact(messages) ?? messages,
      tools: short.length ? withShortForms(tools, short) : tools,
      // The budget is checked last, so it reserves room only for a step
      // that will run.
      stopWhen: [
        stepCountIs(stepsLeft),
        timeUp,
        endedByTool,
        endedByShortForm(short),
        ...(stallDetector
          ? [
              ({
                steps,
              }: {
                steps: readonly {
                  toolResults?: readonly {
                    toolName: string;
                    input: unknown;
                    output: unknown;
                  }[];
                }[];
              }) => {
                const hit = stallDetector.observeSteps(steps, roundStepCursor);
                roundStepCursor = steps.length;
                if (hit) {
                  pendingStall = hit;
                  return true;
                }
                return false;
              },
            ]
          : []),
        budgetSpent,
      ],
      prepareStep: ({ steps, messages: current }) => {
        const compacted = compact(current);
        const base = compacted ?? current;
        const note = input.typedToolErrors
          ? recoveryNoteForLastStep(steps)
          : null;
        if (note) {
          return { messages: [...base, { role: "user", content: note }] };
        }
        return compacted ? { messages: compacted } : {};
      },
      // Ask for the provider's reasoning summary (never raw thoughts) so the
      // chat can show what the bot considered, as Coworker replies do.
      providerOptions: withPromptCache(
        modelReasoningSummaryOptions(input.model),
        short.length ? input.cacheKey : fullKey,
        modelIdOf(input.model),
      ),
      onStepFinish: async (step) => {
        booked += step.usage.inputTokens ?? 0;
        admission.settle(step.usage.inputTokens);
        const summary = stepReasoningSummary(step);
        if (summary) await input.onReasoning?.(summary);
      },
      abortSignal: signal(),
      maxRetries: 1,
    })
      .finally(() => admission.release())
      // The done check's extra round is optional: if it fails, the answer
      // the check sent back stands.
      .catch((error: unknown) => {
        if (draft) return null;
        throw error;
      });
    if (!result) {
      // Failed before doing anything: the reply the check sent back stands.
      // After a tool ran, it no longer tells the whole story: the wrap-up
      // below writes the answer from what Core recorded.
      if (!workedAfterCheck) return draft as TurnLoopResult;
      text = "";
      finishReason = "error";
      break;
    }
    bookUnreported(result.steps);
    if (draft && result.steps.some((step) => step.toolCalls.length > 0))
      workedAfterCheck = true;
    if (
      input.plan &&
      !activePlan &&
      // Only a plan Core accepted: a refused write is a tool error.
      result.steps.some((step) =>
        step.toolResults.some(
          (call) =>
            invokedToolName(call.toolName, call.input) === "update_plan",
        ),
      )
    )
      activePlan = input.plan;
    stepsLeft -= result.steps.length;
    // A model can answer in one step and end on an empty one; `text` is
    // only the last step's.
    const ended = toolEndedTurn(result.steps);
    if (ended) return { text: ended, finishReason: result.finishReason };
    text =
      result.text ||
      (result.steps.findLast((step) => step.text.trim())?.text ?? "");
    finishReason = result.finishReason;
    idleRounds = isIdleRound(result.steps.flatMap((step) => step.toolCalls))
      ? idleRounds + 1
      : 0;
    // Every step's messages: `response.messages` holds the last step's alone,
    // and a nudged round that cannot see its own calls does the brief again.
    messages = input.historyAfterRound
      ? input.historyAfterRound(messages, result.steps)
      : [...messages, ...result.responseMessages];
    // A short-form save ended the round: the next offers the full tool, as
    // long as steps, time and tokens all leave room for it.
    if (
      fullToolRoundAllowed({
        steps: result.steps,
        shortForms: short,
        stepsLeft,
        tokensLeft: refused
          ? 0
          : input.budget
            ? input.budget.limit - input.budget.used - input.budget.reserved
            : Number.POSITIVE_INFINITY,
        timeUp: timeUp(),
      })
    ) {
      short = [];
      continue;
    }
    if (
      stallDetector &&
      !pendingStall &&
      roundStepCursor < result.steps.length
    ) {
      pendingStall = stallDetector.observeSteps(result.steps, roundStepCursor);
    }
    if (pendingStall && stallDetector) {
      const strike = stallDetector.recordStrike();
      if (strike === 1 && roomForAnotherRound()) {
        await input.onStall?.({ ...pendingStall, strike, action: "nudged" });
        stallDetector.resetWindow();
        messages.push({
          role: "user",
          content: await withOpenSteps(
            stallNudgePrompt(pendingStall, {
              background: input.background,
              hasWaitFor:
                "wait_for" in tools || offeredCapabilities.has("wait_for"),
              hasUpdatePlan:
                "update_plan" in tools ||
                offeredCapabilities.has("update_plan"),
            }),
            activePlan,
            reportAt - now() - minRoundMs,
          ),
        });
        continue;
      }
      await input.onStall?.({ ...pendingStall, strike, action: "stopped" });
      stalledOut = pendingStall;
      break;
    }
    const keepGoing =
      input.background &&
      !isFinalReport(text) &&
      idleRounds < MAX_IDLE_ROUNDS &&
      round < MAX_KEEP_GOING_ROUNDS &&
      stepsLeft > 0 &&
      !refused &&
      reportAt - now() > minRoundMs;
    if (!keepGoing) {
      // The done check: a foreground answer with open plan steps (or with
      // completionDecider active even without a plan) goes back once, only
      // while steps, time and tokens leave room for that round and a wrap-up
      // after it, checked again once Core has answered.
      const plan =
        activePlan ?? (input.plan?.checkWithoutPlan ? input.plan : undefined);
      if (
        plan &&
        !doneChecked &&
        !input.background &&
        !input.part &&
        finishReason !== "tool-calls" &&
        text.trim() &&
        roomForAnotherRound()
      ) {
        doneChecked = true;
        const prompt = await planAnswer(
          () => plan.doneCheck(text),
          reportAt - now() - minRoundMs,
        );
        if (prompt && roomForAnotherRound()) {
          draft = { text, finishReason };
          messages.push({ role: "user", content: prompt });
          continue;
        }
      }
      break;
    }
    messages.push({
      role: "user",
      content: await withOpenSteps(
        KEEP_GOING_PROMPT,
        activePlan,
        reportAt - now() - minRoundMs,
      ),
    });
  }
  // A turn that ran out of steps, time or tokens while still calling tools
  // has no answer yet: one call without tools writes it.
  const cutOff = stepsLeft <= 0 || timeUp() || refused;
  // The latest complete answer wins. The one the done check sent back stands
  // only when the extra round did nothing and wrote nothing new; once it
  // worked, that reply is stale and the wrap-up below writes a new one.
  const noNewAnswer = finishReason === "tool-calls" || !text.trim();
  if (draft && !workedAfterCheck && noNewAnswer) return draft;
  // A part never makes a wrap-up call, whatever stopped it: the turn's own
  // loop makes the one, from what the parts handed back.
  if (cutOff && input.part)
    return {
      text:
        finishReason === "tool-calls" || !text.trim()
          ? PART_OUT_OF_BUDGET_NOTE
          : text,
      finishReason: finishReason || "budget",
    };
  const needsReport =
    stalledOut !== null ||
    (input.background
      ? !isFinalReport(text) && idleRounds < MAX_IDLE_ROUNDS
      : (cutOff || workedAfterCheck) && noNewAnswer);
  if (needsReport) {
    const wrapUpPrompt = stalledOut
      ? !input.background && draft
        ? `${stallBlockedPrompt(stalledOut, false)} ${UNSENT_DRAFT_REPLY_REMINDER}`
        : stallBlockedPrompt(stalledOut, input.background)
      : input.background
        ? TIME_UP_PROMPT
        : draft
          ? FOREGROUND_BOUNCED_TIME_UP_PROMPT
          : FOREGROUND_TIME_UP_PROMPT;
    const result = await callModel({
      model: input.model,
      system: input.system,
      messages: [
        ...(compact(messages) ?? messages),
        {
          role: "user",
          content: await withOpenSteps(
            wrapUpPrompt,
            activePlan,
            Math.min(REPORT_PLAN_WAIT_MS, (input.deadline - now()) / 10),
          ),
        },
      ],
      tools: input.tools,
      toolChoice: "none",
      providerOptions: withPromptCache({}, fullKey, modelIdOf(input.model)),
      abortSignal: signal(),
      maxRetries: 1,
    }).catch((error: unknown) => {
      // Past the done check, the reply it sent back is still an answer.
      if (draft) return null;
      throw error;
    });
    // After a change, the reply the check sent back is stale: an empty answer
    // lets Core's receipts say what was done.
    if (!result)
      return changedAfterCheck
        ? { text: "", finishReason: "error" }
        : (draft as TurnLoopResult);
    // The one wrap-up call: never refused, always booked.
    for (const step of result.steps) admission.settle(step.usage.inputTokens);
    text = result.text || text;
    finishReason = result.finishReason;
  }
  return {
    text: input.background ? reportText(text) : text,
    finishReason,
  };
}
