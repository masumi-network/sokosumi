import type { SokoBotSkill } from "./skills.js";
import type { SokoBotVersion } from "./types.js";

/** Skill id for pausing and resuming the month's production from chat. */
export const CMO_PRODUCTION_PAUSE_SKILL = "cmo-production-pause";

export const CMO_PRODUCTION_PAUSE_SKILL_DEFINITION: SokoBotSkill = {
  id: CMO_PRODUCTION_PAUSE_SKILL,
  name: "Pause the month",
  description:
    "Pauses and resumes the making of the month's pieces when the owner asks in chat.",
  content: `# Pause the month

When the owner asks you to stop or pause making posts ("stop generating", "hold off until the voice is right", "don't make more for now"), pause it in that same turn: \`pause_production\`, action pause. Saying you will hold is not enough: without the call, the month keeps being made.

- \`pause\` stops the run making pieces now and starts no new one. Pictures and videos being made are asked to stop; one the provider already finished is kept, and a stopped one costs nothing. Follow-ups the run left waiting (wait_for) are dropped.
- Posts already scheduled still go out. Ask whether the owner wants those held too; if yes, cancel or change them with the social post tools.
- \`resume\` when the owner says to go on. \`status\` when you are unsure whether the month is paused.
- Tell the owner what the result says, in one or two sentences: what stopped and what still happens. Never promise a hold the result does not confirm.
- The owner paused for a reason, such as the voice or the wording. End with the next step toward fixing it: ask one concrete question about what to change, or offer a fix. A change they already described is its own request: do it too, then ask whether to go on.
`,
};

/** Whether a Cuso on this version pauses and resumes his month from chat. */
export function cmoPausesProduction(
  version: Pick<SokoBotVersion, "profile" | "skills">,
): boolean {
  return (
    version.profile === "cmo" &&
    version.skills.includes(CMO_PRODUCTION_PAUSE_SKILL)
  );
}
