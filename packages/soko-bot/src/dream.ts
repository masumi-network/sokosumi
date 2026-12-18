import { SOKO_BOT_DROPPED_HEADING } from "./memory.js";
import {
  SOKO_BOT_GOAL_OWNERS,
  SOKO_BOT_GOAL_OWNERS_SHARED,
} from "./proactive.js";
import type { SokoBotVersion } from "./versions/types.js";

/**
 * How many nightly reviews may pass over an unconfirmed rule before the dream
 * is told it has not been seen at work. Nothing is dropped for it.
 */
export const SOKO_BOT_UNSEEN_RULE_REVIEWS = 30;

/** The packet heading over unconfirmed rules many reviews have passed over. */
export const SOKO_BOT_UNSEEN_RULES_HEADING =
  "## Rules not seen at work for a long time";

/** The packet heading over saved rules whose words turn up in the day's chats. */
export const SOKO_BOT_RULES_TO_CHECK_HEADING =
  "## Saved rules the chats may have touched";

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

Your memory is read before every turn and trusted without rechecking, so a wrong or outdated line costs more than a missing one. Save what you cannot look up: a rule that will change what you do next time, a standing wish of the people you work for in their words, a goal, a promise to follow up, a blocker. Never save what a tool returns fresh when asked (counts, statuses, lists, prices, dates of finished work, the content of a Task, post, file or message): look it up when you need it. Square brackets at the end of a Decisions entry are evidence the system keeps for your nightly review: copy them as they are, also when you only reword the rule. Write none yourself, with one exception: when you replace what a rule tells you to do with something else, end it with "[unconfirmed]". Never quote these brackets to anyone or mention them in a reply. update_memory replaces the whole memory, so write out every Decision and Preference that stays. To remove one, list it under a last heading "## ${SOKO_BOT_DROPPED_HEADING}" as "<the rule> Reason: <why>"; that heading is only for rules that must go, and the system puts back a rule that is missing without being listed. A preference goes only when that reason gives, in double quotes, the words of the person who changed it.`;

/**
 * The dream of a version with `dreamChecks`: the same nightly rewrite, but
 * saved rules are tested against what happened before anything is added. The
 * model only marks a rule the day confirmed or changed; Core counts and dates
 * the evidence when it saves (`settleSokoBotRuleEvidence`). No rule is dropped
 * for its age: most of a bot's work is not quoted in the packet, so a rule
 * can be at work unseen. `who` is whose words teach it: the owner of a
 * personal bot, the team of a shared one.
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
  const toCheck = SOKO_BOT_RULES_TO_CHECK_HEADING.slice(3);
  const unseen = SOKO_BOT_UNSEEN_RULES_HEADING.slice(3);
  const closing = `Answer exactly: Nothing to add. Speak only when a saved rule of ${whose} is not working or a lesson needs ${whose} decision, in one or two lines, and never mention the square brackets. ${input.cmo ? REMINDERS.cmo : REMINDERS.assistant}`;
  const prompt = [
    `Dreaming. Nobody is asking you anything right now. Your memory (in your context) is read before every turn and trusted without rechecking, so a wrong line in it costs more than a missing one. Go over what happened since your last dream (below), then rewrite your memory once with update_memory so that tomorrow you need telling less and nothing in it misleads you. Work through it in this order:`,
    `1. Check what you have. Test each entry in Decisions against the activity below before you add anything. Some rules end with square brackets: evidence of how the rule has held up, which the system counts and dates. A rule comes up only when the activity shows the very situation it names. Rules listed below under "${toCheck}" share words with what was said, so test those first; the list is a hint, not a verdict. When the activity shows a rule at work (you acted on it and nobody corrected you, or ${who} said it was right), write "[confirmed]" in place of its brackets and save: that mark is the whole record of it, the system does the counting, the rule keeps its words, and no second rule or preference is added for it. When a later correction, a thumbs down or what actually worked contradicts a rule, it is wrong: replace it with what the activity shows, ending in "[unconfirmed]", and never keep both: list the rule you replaced under a last heading "## ${SOKO_BOT_DROPPED_HEADING}" as "<the rule> Reason: <what contradicted it>", or the system keeps it. Copy every other rule exactly as it stands, brackets or none. Never drop a rule because it did not come up or because it is old: your scheduled runs and inbox checks are not quoted below, so a rule can be at work without showing here. Rules listed below under "${unseen}" get the same test and nothing more: confirm one the activity shows at work, replace one it contradicts, keep the rest.`,
    `2. Lessons. For each pattern below, add one line to Decisions, written as "When <situation>, <do this>" without brackets, or sharpen the rule that covers it and keep its brackets: ${who} corrected you or gave a thumbs down; go through "Tools that failed" line by line: each tool that failed the same way more than once and that you can avoid next time (not failures of the platform itself, like a service that was unavailable); a reviewer found answers weak for the same reason; a saved rule should have acted and the activity shows it did not. A one-off is not a lesson.`,
    `3. Preferences. A standing preference or correction ${who} gave in a chat that is not in Preferences yet goes there, in their words, without brackets. When it changes a preference you have, the old one goes under "## ${SOKO_BOT_DROPPED_HEADING}" with their words in double quotes as the reason, or the system keeps both. Praise for one piece of work confirms the rule behind it (step 1) and adds nothing here: it is not a new preference and not a tighter version of an old one. A request from someone else is not a preference of ${who}.`,
    `4. Tidy. Merge entries that say the same thing, keeping the brackets of the one that held up longer; when two contradict, keep the newer. Memory holds what you cannot look up: rewrite an entry that records finished work or anything a tool returns fresh (costs, counts, statuses, "completed", "reports", dates) to the rule that lasts, keeping any caution in it ("validate before outreach", "never claim full coverage"), or drop it. Never repeat a Preference as a Decision. Drop goals and follow-ups that are done, about Tasks that are closed or ${else_}, or listed below as dated more than a week ago; keep the rest. A Decision or Preference you remove outright, not merged or reworded, also goes under "## ${SOKO_BOT_DROPPED_HEADING}" with its reason. That heading is only for rules that must go: every rule that stays is written out in its own section, and the system puts back one that is missing without being listed.`,
    `Never add anything your memory or the activity below does not support, and never drop a preference unless ${who} later said otherwise; then its reason under "## ${SOKO_BOT_DROPPED_HEADING}" gives their words in double quotes. When nothing calls for a change, not even a "[confirmed]", do not call update_memory.`,
    closing,
  ].join("\n");
  if (input.cmo) return prompt;
  return `${prompt} ${input.shared ? SOKO_BOT_GOAL_OWNERS_SHARED : SOKO_BOT_GOAL_OWNERS}`;
}

/** Whether this version's dreams check saved rules against what happened. */
export function sokoBotDreamChecksRules(
  version: Pick<SokoBotVersion, "dreamChecks">,
): boolean {
  return version.dreamChecks !== undefined;
}
