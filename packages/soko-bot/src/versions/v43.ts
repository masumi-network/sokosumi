import { SLACK_INBOX_SKILL_ID } from "./slack-skills.js";
import type { SokoBotVersion } from "./types.js";
import { v42 } from "./v42.js";

/** Opt-in: v42 that reads the owner's Slack like mail and X direct messages. */
export const v43: SokoBotVersion = {
  ...v42,
  id: "v43",
  name: "v43 · Slack messages",
  createdAt: "2026-12-09",
  summary:
    "v42 that reads the owner's Slack like mail and X direct messages: new direct messages, mentions and channel messages triaged by Jev into the briefing and stand-up, urgent ones flagged between them, bulk ones marked read with auto-read on, listed on request through search_inbox, private to the owner, and never answered on Slack on its own.",
  releaseNote:
    'I now check your Slack like your mail: new messages are in your morning briefing, I tell you right away when one is urgent, and you can ask me "anything new on Slack?" or "mark my Slack as read". They stay between us, and I never post on Slack on my own.',
  skills: [...v42.skills, SLACK_INBOX_SKILL_ID],
};
