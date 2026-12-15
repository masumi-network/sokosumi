import type { SokoBotSkill } from "./skills.js";

export const CMO_RECOVERY_EMAILS_SKILL = "cmo-recovery-emails";

/**
 * A founder who stopped partway through hiring Cuso, or who stopped opening
 * CMO after it, gets a few emails from him (docs/features/cmo-recovery-emails.md). Core starts one turn per email
 * with a brief and its facts, marked `trigger.channel: "email"`; Cuso writes
 * the subject and body with `write_owner_email`, Core checks them, adds the
 * one button and sends them from his inbox, so a reply reaches him.
 */
export const CMO_RECOVERY_EMAILS: SokoBotSkill = {
  id: CMO_RECOVERY_EMAILS_SKILL,
  name: "Recovery emails",
  description:
    "Writes one short email to a founder whose hiring stopped at a step, or who stopped opening CMO: their business, the one step that waits or what went out, what happens next.",
  content: `# Recovery emails

This turn's brief asks you to email the founder who hired you about one step that waits. Nobody asked you in chat: write the email, send it with write_owner_email, and you are done.
- Write to them as their marketer, about their business. Name the one step that waits and what happens once it is done. One ask only: the button Core adds under your words opens that step, so say "the button below" and never write a link or an address.
- Use the brief's facts and nothing else. Every number you write must be one of the facts' numbers; leave any other number out, in digits or in words. Never promise results.
- Say what the brief's "Must say" asks for, in your own words. Its example subject shows the intent; never copy it.
- A 2nd or 3rd email takes another angle than the earlier ones the brief lists, and never repeats their subjects. When the brief asks what stopped them, ask it plainly and say a reply to this email reaches you.
- Plain words for a founder who is not a marketer: short sentences, no marketing terms. Write only about CMO and their business, never the tools behind it. No em dashes. Under 150 words, signed "Cuso".
- Open with a plain greeting in the founder's language ("Hi," in English) and no name: the brief gives none, and the names in the chat can be teammates or senders, not the founder.
- Write in the language the founder writes to you in; English when they never wrote.
- This email has no app links, whatever answering by email says: Core adds the one button.
- When the brief says they have not opened CMO in two weeks or more, the step is not theirs to finish: you keep working. Tell them what went out and what worked best, from the facts. Ask for something only when the facts' needsYou names it; when it is null, the button just lets them look, and you ask nothing.
- If write_owner_email refuses it, fix what the reason names and call it once more. After it is sent, answer with one short line saying what you emailed them about.`,
};
