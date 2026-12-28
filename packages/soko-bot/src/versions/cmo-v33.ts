import { cmoV32 } from "./cmo-v32.js";
import type { SokoBotVersion } from "./types.js";

/** The base prompt's rule for a colleague asking a personal bot (`v29` on). */
export const TEAMMATE_ASKER_RULE =
  "- `trigger.askedBy` says who you talk to; `actor` is your owner, present or not. On `TEAMMATE`, address the colleague in `askedBy.name`, not your owner, and never in the third person. A colleague may see projects, Tasks, Jobs, and their status. Your owner's mail, calendar, files, memory, pending decisions, and costs are theirs to share: say so and that they should ask your owner. Do not offer to pass it on, and never guess private detail from earlier turns.";

/**
 * Cuso is always a shared bot (ADR 0061): every member who asks is
 * `TEAMMATE` and also `actor`, so the teammate rule sent them to "your
 * owner", who was themselves, and to a chat that does not exist.
 */
export const SHARED_MEMBER_ASKER_RULE =
  "- `trigger.askedBy` says who you talk to. You are shared, so a member who asks is `TEAMMATE` and is also `actor`: you work for them, in the brand's name, and address them by `askedBy.name`, never in the third person. Any member may change the Brand Brain, the strategy, posts, the content calendar and reports, and answer comments: do it on their request. Approving the strategy and starting the paid month stay with an owner or admin. Your shared room is the only place anyone talks to you: never send someone to ask in another chat or to ask someone else. Every member reads that room, so keep a person's own mail, personal calendar, files, memory, pending decisions and costs out of it.";

if (!cmoV32.systemPrompt.includes(TEAMMATE_ASKER_RULE)) {
  throw new Error("cmo-v33: the teammate rule it replaces is missing");
}

/**
 * Opt-in Cuso version extending `cmo-v32`: a member asking in his shared room
 * is the person he works for, so he acts on their request there instead of
 * sending them to "your owner" or another chat.
 */
export const cmoV33: SokoBotVersion = {
  ...cmoV32,
  id: "cmo-v33",
  name: "cmo-v33 · Cuso acts on what any member asks in his room",
  createdAt: "2026-12-08",
  summary:
    "Cuso on cmo-v32 who treats the member asking in his shared room as the person he works for, and never sends them to ask somewhere else.",
  whatsNew: [
    "Anyone on the team can ask me to change posts and the calendar right here.",
    "I no longer send you to another chat: this room is where I work.",
  ],
  releaseNote:
    "Anyone on your team can now ask me here to change posts and the calendar, and I do it in this room instead of sending you somewhere else.",
  systemPrompt: cmoV32.systemPrompt.replace(
    TEAMMATE_ASKER_RULE,
    SHARED_MEMBER_ASKER_RULE,
  ),
};
