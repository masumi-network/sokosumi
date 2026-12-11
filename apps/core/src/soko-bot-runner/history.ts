import type { ModelMessage } from "ai";
import { invokedToolName } from "../lib/soko-bot/deferred-tools";

/**
 * About 20k tokens. Past it, old tool results and call inputs are cut down:
 * a background run takes hundreds of steps, and every step pays for the whole
 * history again. At 160k with only results shortened, a six-hour Gmail run
 * averaged 170k input tokens a step.
 */
export const HISTORY_BUDGET_CHARS = 140_000;
/** The newest messages stay whole: the model is usually working on them. */
const RECENT_MESSAGES = 6;
/**
 * The boundary moves in blocks, so the shortened prefix stays byte-identical
 * for several steps and the provider's prompt cache keeps hitting.
 */
const BOUNDARY_BLOCK = 8;
const KEPT_CHARS = 1_200;
const SHORTENED_NOTE =
  " … [shortened to save room; call the tool again if you need it]";

function shorten(value: unknown): string | null {
  const text = JSON.stringify(value) ?? "";
  return text.length > KEPT_CHARS + SHORTENED_NOTE.length
    ? text.slice(0, KEPT_CHARS) + SHORTENED_NOTE
    : null;
}

/**
 * A skill the model read is an instruction for the rest of the turn, like a
 * section of its prompt: it stays whole.
 */
const KEPT_WHOLE: ReadonlySet<string> = new Set([
  "read_skill",
  "read_writing_skill",
]);

function toolNamesByCallId(
  messages: readonly ModelMessage[],
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content))
      continue;
    for (const part of message.content) {
      if (part.type !== "tool-call") continue;
      const actual = invokedToolName(part.toolName, part.input);
      if (actual !== part.toolName) names.set(part.toolCallId, actual);
    }
  }
  return names;
}

function shortenMessage(
  message: ModelMessage,
  keptCallId: string | null,
  unwrappedNames: ReadonlyMap<string, string>,
): ModelMessage {
  if (message.role === "tool")
    return {
      ...message,
      content: message.content.map((part) => {
        if (
          part.type !== "tool-result" ||
          KEPT_WHOLE.has(
            unwrappedNames.get(part.toolCallId) ?? part.toolName,
          ) ||
          part.toolCallId === keptCallId
        )
          return part;
        const short = shorten(part.output);
        // A shortened error is still an error: compacted again, a refused
        // call must not read as one that worked.
        const failed = part.output.type.startsWith("error");
        return short
          ? {
              ...part,
              output: {
                type: failed ? ("error-text" as const) : ("text" as const),
                value: short,
              },
            }
          : part;
      }),
    };
  if (message.role === "assistant" && Array.isArray(message.content))
    return {
      ...message,
      // Old reasoning is never replayed for its content; a call's input is
      // already done (a batch of table rows can be thousands of characters).
      content: message.content
        .filter((part) => part.type !== "reasoning")
        .map((part) => {
          if (part.type !== "tool-call") return part;
          const short = shorten(part.input);
          return short ? { ...part, input: { shortened: short } } : part;
        }),
    };
  return message;
}

/**
 * The history with old tool results, call inputs and reasoning shortened, or
 * null while it still fits. Calls and results stay paired, so every provider
 * accepts the replay.
 */
export function compactHistory(
  messages: readonly ModelMessage[],
  budgetChars = HISTORY_BUDGET_CHARS,
  options: {
    /** The latest plan stays whole: Core keeps it for the request (planLoop). */
    keepLatestPlan?: boolean;
  } = {},
): ModelMessage[] | null {
  // The first message is the turn's own (on cmo-v24 on, with its packet and
  // preloaded skills) and is never shortened: only what the turn added
  // since counts against the budget.
  if (JSON.stringify(messages.slice(1)).length <= budgetChars) return null;
  const oldEnd = Math.max(
    0,
    Math.floor((messages.length - RECENT_MESSAGES) / BOUNDARY_BLOCK) *
      BOUNDARY_BLOCK,
  );
  const unwrappedNames = toolNamesByCallId(messages);
  const plan = options.keepLatestPlan
    ? latestPlanCallId(messages, unwrappedNames)
    : null;
  return messages.map((message, index) =>
    index < oldEnd ? shortenMessage(message, plan, unwrappedNames) : message,
  );
}

/** The latest update_plan Core accepted; a refused one is not the plan. */
function latestPlanCallId(
  messages: readonly ModelMessage[],
  unwrappedNames: ReadonlyMap<string, string>,
): string | null {
  for (const message of [...messages].reverse()) {
    if (message.role !== "tool") continue;
    const accepted = message.content.findLast(
      (part) =>
        part.type === "tool-result" &&
        (unwrappedNames.get(part.toolCallId) ?? part.toolName) ===
          "update_plan" &&
        !part.output.type.startsWith("error") &&
        part.output.type !== "execution-denied",
    );
    if (accepted && "toolCallId" in accepted) return accepted.toolCallId;
  }
  return null;
}
