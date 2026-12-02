/**
 * Pure, Prisma-free helpers for Core's custom-schedule runtime framing block.
 * Kept free of database/runtime imports so `owner-schedule-taint.ts` and the
 * sandbox runner bundle stay strictly Prisma-free (`RUNNER_PRISMA_REFS=0`).
 */

export const CUSTOM_SCHEDULE_RULES_MARKER = "[Scheduled check rules]";
export const MAX_LAST_DELIVERED_CHARS = 600;

export interface LastDeliveredScheduleMessage {
  scheduledFor: Date;
  text: string;
}

/**
 * Removes the Core-appended custom-schedule runtime guidance block so retries
 * never double-wrap the prompt and owner-schedule room-permission parsing
 * inspects only the original schedule occurrence prompt.
 */
export function stripCustomSchedulePromptFraming(prompt: string): string {
  const inlineIndex = prompt.indexOf(`\n\n${CUSTOM_SCHEDULE_RULES_MARKER}\n`);
  if (inlineIndex >= 0) return prompt.slice(0, inlineIndex);
  if (
    prompt.startsWith(`${CUSTOM_SCHEDULE_RULES_MARKER}\n`) ||
    prompt === CUSTOM_SCHEDULE_RULES_MARKER
  ) {
    return "";
  }
  return prompt;
}

function truncateExcerpt(text: string, maxChars: number): string {
  const normalized = text.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Wraps a custom schedule's runtime prompt with concise silence rules and,
 * when available, an excerpt of the last chat message actually delivered by
 * this same schedule.
 */
export function buildCustomSchedulePrompt(input: {
  schedulePrompt: string;
  lastDelivered: LastDeliveredScheduleMessage | null;
}): string {
  const base = stripCustomSchedulePromptFraming(input.schedulePrompt).trimEnd();
  const lines = [
    CUSTOM_SCHEDULE_RULES_MARKER,
    "This is a recurring scheduled check. Report ONLY what is genuinely new, changed, or needs the owner's action since the last update.",
    "Do NOT repeat status items or open questions you already reported unless something changed or the schedule explicitly asks for an unconditional report every run (for example, a fixed reminder or an unconditional daily digest).",
    "If nothing new happened and no action is needed, reply with the exact sentinel `Nothing to add.` (never translate it, and never write a 'no new changes found' summary).",
  ];
  const excerpt = input.lastDelivered?.text.trim()
    ? truncateExcerpt(input.lastDelivered.text, MAX_LAST_DELIVERED_CHARS)
    : null;
  if (excerpt && input.lastDelivered) {
    lines.push(
      `Last delivered update (${input.lastDelivered.scheduledFor.toISOString()}):`,
      excerpt,
    );
  }
  return `${base}\n\n${lines.join("\n")}`;
}
