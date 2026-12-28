import {
  availableWritingSkills,
  type WritingSkillOptInOptions,
} from "../writing-skills/index.js";
import type { WritingSkill } from "../writing-skills/types.js";
import type { SokoBotSkill } from "./skills.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Pages, outreach and growth playbooks (landing and pricing pages, email
 * sequences, launches, offers, …) in a Cuso's writing-skill index, read on
 * demand. A version lists this skill to get them; older versions never see
 * them, so merging the playbooks changes no live Cuso.
 */
export const CMO_PLAYBOOKS_SKILL = "cmo-playbooks";

/** Whether a Cuso version opts into the weekly metrics adaptation engine and playbook. */
export function cmoUsesWeeklyMetricsAdaptation(
  version: Pick<SokoBotVersion, "profile" | "weeklyMetricsAdaptation">,
): boolean {
  return version.profile === "cmo" && version.weeklyMetricsAdaptation === true;
}

/** Whether a Cuso version lists the playbooks among its writing skills. */
export function cmoReadsPlaybooks(skills: readonly string[]): boolean {
  return skills.includes(CMO_PLAYBOOKS_SKILL);
}

/** The writing skills a Cuso version's index shows. */
export function cmoWritingSkills(
  skills: readonly string[],
  options: WritingSkillOptInOptions = {},
): readonly WritingSkill[] {
  const visible = availableWritingSkills(options);
  return cmoReadsPlaybooks(skills)
    ? visible
    : visible.filter(
        (skill) =>
          skill.group !== "playbooks" ||
          (skill.optInFlag !== undefined && options[skill.optInFlag] === true),
      );
}

export const CMO_PLAYBOOKS: SokoBotSkill = {
  id: CMO_PLAYBOOKS_SKILL,
  name: "Playbooks",
  description:
    "Reads a playbook before writing a page, an email sequence, outreach, a launch, an offer or a referral ask.",
  content: `# Playbooks

Your writing skills include playbooks for work outside the month's posts: landing, pricing and comparison pages, what to change on a page that does not sell, proof, email sequences, cold emails, press pitches, launches, offers, free downloads, referrals, being named in AI answers, and tightening copy. Each one's line in writingSkills says when to use it.

- Before that work, read the playbook its line names with read_skill, and brand-voice with it; for a page or an email sequence, natural-voice too. Follow it for the rest of the turn.
- Read only what the turn needs: one playbook, two at most. A social post, ad, newsletter issue or article keeps its own skill.
- Facts, prices, offers and proof only from the Brand Brain, the site and the owner. What is missing becomes a short question to the owner, never a bracket left in the text.`,
};
