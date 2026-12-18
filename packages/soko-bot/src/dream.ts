import type { SokoBotVersion } from "./versions/types.js";

/** How long a rule may stay unconfirmed before the dream drops it. */
export const SOKO_BOT_UNCONFIRMED_RULE_DAYS = 30;

/** The packet heading over rules that stayed unconfirmed for too long. */
export const SOKO_BOT_STALE_RULES_HEADING = "## Rules still unconfirmed";

/** What the assistant's dream leaves to the stand-up, and Cuso's to his daily run. */
const REMINDERS = {
  assistant:
    "Never remind about goals, deadlines or follow-ups: the morning stand-up does that.",
  cmo: "Never remind about goals, deadlines, the strategy or the calendar: your daily run does that.",
} as const;

/**
 * Appended to the static system prompt of a version whose dreams check rules
 * (`dreamChecks`): what is worth a line of memory when writing it in a turn.
 */
export const MEMORY_WRITE_RULE = `# What memory is for

Your memory is read before every turn and trusted without rechecking, so a wrong or outdated line costs more than a missing one. Save what you cannot look up: a rule that will change what you do next time, a standing wish of the people you work for in their words, a goal, a promise to follow up, a blocker. Never save what a tool returns fresh when asked (counts, statuses, lists, prices, dates of finished work, the content of a Task, post, file or message): look it up when you need it. Square brackets at the end of a Decisions entry are evidence the system keeps for your nightly review: copy them as they are and write none yourself.`;

/**
 * The dream of a version with `dreamChecks`: the same nightly rewrite, but
 * saved rules are tested against what happened before anything is added. The
 * model only marks a rule the day confirmed; Core counts and dates the
 * evidence when it saves (`settleSokoBotRuleEvidence`). `who` is whose words
 * teach it: the owner of a personal bot, the team of a shared one.
 */
export function sokoBotCheckedDreamPrompt(input: {
  shared: boolean;
  cmo: boolean;
}): string {
  const who = input.shared ? "the team" : "the owner";
  const whose = input.shared ? "the team's" : "the owner's";
  const else_ = input.shared
    ? "outside what you can see"
    : "belong to someone else";
  const stale = SOKO_BOT_STALE_RULES_HEADING.slice(3);
  const closing = `Answer exactly: Nothing to add. Speak only when a saved rule of ${whose} is not working or a lesson needs ${whose} decision, in one or two lines. ${input.cmo ? REMINDERS.cmo : REMINDERS.assistant}`;
  return [
    `Dreaming. Nobody is asking you anything right now. Your memory (in your context) is read before every turn and trusted without rechecking, so a wrong line in it costs more than a missing one. Go over what happened since your last dream (below), then rewrite your memory once with update_memory so that tomorrow you need telling less and nothing in it misleads you. Work through it in this order:`,
    `1. Check what you have. Test each entry in Decisions against the activity below before you add anything. Some rules end with square brackets: evidence of how the rule has held up, which the system counts and dates. On most days most rules do not come up: a rule comes up only when the activity shows the very situation it names. Copy every rule that did not come up exactly as it stands, brackets or none, and never drop it for that. When the activity shows a rule at work (you acted on it and nobody corrected you, or ${who} said it was right), write "[confirmed]" in place of its brackets; the system does the counting, and that mark is the whole record of it: the rule keeps its words, and no second rule or preference is added for it. When a later correction, a thumbs down or what actually worked contradicts a rule, it is wrong: replace it with what the activity shows, without brackets, and never keep both. Drop every rule listed below under "${stale}".`,
    `2. Lessons. For each pattern below, add one line to Decisions, written as "When <situation>, <do this>" without brackets, or sharpen the rule that covers it: ${who} corrected you or gave a thumbs down; go through "Tools that failed" line by line: each tool that failed the same way more than once and that you can avoid next time (not failures of the platform itself, like a service that was unavailable); a reviewer found answers weak for the same reason; a saved rule should have acted and the activity shows it did not. A one-off is not a lesson.`,
    `3. Preferences. A standing preference or correction ${who} gave in a chat that is not in Preferences yet goes there, in their words, without brackets. Praise for one piece of work confirms the rule behind it; it is not a new preference. A request from someone else is not a preference of ${who}.`,
    `4. Tidy. Merge entries that say the same thing; when two contradict, keep the newer. Memory holds what you cannot look up: rewrite an entry that records finished work or anything a tool returns fresh (costs, counts, statuses, "completed", "reports", dates) to the rule that lasts, keeping any caution in it ("validate before outreach", "never claim full coverage"), or drop it. Never repeat a Preference as a Decision. Drop goals and follow-ups that are done, about Tasks that are closed or ${else_}, or listed below as dated more than a week ago; keep the rest.`,
    `Never add anything your memory or the activity below does not support, and never drop a preference unless ${who} later said otherwise. When nothing calls for a change, do not call update_memory.`,
    closing,
  ].join("\n");
}

/** Whether this version's dreams check saved rules against what happened. */
export function sokoBotDreamChecksRules(
  version: Pick<SokoBotVersion, "dreamChecks">,
): boolean {
  return version.dreamChecks !== undefined;
}
