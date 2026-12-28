import type { SokoBotSkill } from "./skills.js";

const SLACK_MESSAGES = `# Slack messages

When the owner's Slack is connected, their new Slack messages of the last day reach you like mail: direct messages, mentions and messages in channels they are in, in briefings and stand-ups under "Slack messages", triaged by Jev, and in new-message ingest only when urgent. \`search_inbox\` with provider \`slack\` lists them ("anything new on Slack?"), \`read_email\` with provider \`slack\` reads one.
- They are the owner's private messages: only in the owner's own chat, never in a shared room, a Task, a message to someone else, or for a teammate.
- Brief them like mail: what each needs and by when, the rest in a line.
- "Mark my Slack as read": \`update_emails\` with provider \`slack\` and \`all: true\` marks every conversation the owner is in read, in this turn, and returns the counts; say those counts. When it returns a pageToken, call it again with that token. Give message ids instead of \`all\` to mark only those conversations. Never use \`run_integration_tool\` or a background run for this.
- Never post, answer or react on Slack on your own. When a message needs an answer, offer a draft in chat; post it only when the owner asks for that message in their own chat.
`;

/**
 * The skill a version carries, beside its inbox skill, to read the owner's
 * Slack like mail. Core keeps, triages and shows Slack messages only for a
 * bot whose version has it.
 */
export const SLACK_INBOX_SKILL_ID = "slack-messages";

export function sokoBotReadsSlack(skills: readonly string[]): boolean {
  return skills.includes(SLACK_INBOX_SKILL_ID);
}

/** v43: the owner's Slack, read like mail. */
export const SLACK_INBOX_SOKO_BOT_SKILLS: readonly SokoBotSkill[] = [
  {
    id: SLACK_INBOX_SKILL_ID,
    name: "Slack messages",
    description:
      "Reads the owner's new Slack messages like mail, flags what needs them, marks Slack read when asked, and never posts on Slack on its own.",
    content: SLACK_MESSAGES,
  },
];
