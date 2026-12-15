import { CMO_RECOVERY_EMAILS_SKILL } from "./cmo-recovery-emails-skill.js";
import { cmoV39 } from "./cmo-v39.js";
import type { SokoBotVersion } from "./types.js";

export const cmoV40: SokoBotVersion = {
  ...cmoV39,
  id: "cmo-v40",
  name: "cmo-v40 · Reminders about unfinished steps",
  createdAt: "2026-12-15",
  summary:
    "Cuso emails the founder who hired him when hiring stops at a step (a Brand Brain to check, a strategy to approve, a plan to pick, an account to connect), in his own words, with one button to that step.",
  whatsNew: [
    "Emails you when a step of hiring waits: your Brand Brain, the strategy, the plan or your accounts.",
    "Each email is about your business and opens the step in one click.",
    "Reply to it and Cuso answers. Turn the reminders off in Settings.",
  ],
  releaseNote:
    "When a step of hiring me waits, I now email you about it: your Brand Brain to check, your strategy to approve, a plan to pick, or an account to connect. Each email opens that step, and a reply reaches me. You can turn these reminders off in Settings.",
  capabilities: [...(cmoV39.capabilities ?? []), "write_owner_email"],
  skills: [...cmoV39.skills, CMO_RECOVERY_EMAILS_SKILL],
};

/** Whether a Cuso on this version writes recovery emails. */
export function cmoWritesRecoveryEmails(
  version: Pick<SokoBotVersion, "skills">,
): boolean {
  return version.skills.includes(CMO_RECOVERY_EMAILS_SKILL);
}
