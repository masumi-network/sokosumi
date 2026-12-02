import { AD_WRITING_SKILLS } from "./ads.js";
import { FOUNDATION_WRITING_SKILLS } from "./foundations.js";
import { GROWTH_WRITING_SKILLS } from "./growth.js";
import { GTM_CHANNEL_FIT_WRITING_SKILL } from "./gtm-channel-fit.js";
import { LONG_FORM_WRITING_SKILLS } from "./long-form.js";
import {
  CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
  cmoUsesMarketingCouncil,
  MARKETING_COUNCIL_SKILL_ID,
  MARKETING_COUNCIL_WRITING_SKILL,
  renderMarketingCouncilSkill,
} from "./marketing-council.js";
import {
  formatMarketingCouncilAdvisors,
  getMarketingCouncilAdvisor,
  MARKETING_COUNCIL_ADVISOR_IDS,
  MARKETING_COUNCIL_ADVISORS,
  type MarketingCouncilAdvisor,
  type MarketingCouncilAdvisorId,
} from "./marketing-council-advisors.js";
import { OUTREACH_WRITING_SKILLS } from "./outreach.js";
import { PAGE_WRITING_SKILLS } from "./pages.js";
import { SOCIAL_WRITING_SKILLS } from "./social.js";
import {
  TREND_ADAPTATION_SKILL_ID,
  TREND_ADAPTATION_WRITING_SKILL,
} from "./trend-adaptation.js";
import type {
  WritingSkill,
  WritingSkillGroup,
  WritingSkillOptInFlag,
  WritingSkillOptInOptions,
} from "./types.js";
import {
  VIRAL_STORYTELLING_SKILL_ID,
  VIRAL_STORYTELLING_WRITING_SKILL,
} from "./viral-storytelling.js";
import {
  WEEKLY_ADAPTATION_SKILL_ID,
  WEEKLY_ADAPTATION_WRITING_SKILL,
} from "./weekly-adaptation.js";

export {
  CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
  cmoUsesMarketingCouncil,
  formatMarketingCouncilAdvisors,
  GTM_CHANNEL_FIT_WRITING_SKILL,
  getMarketingCouncilAdvisor,
  MARKETING_COUNCIL_ADVISOR_IDS,
  MARKETING_COUNCIL_ADVISORS,
  MARKETING_COUNCIL_SKILL_ID,
  MARKETING_COUNCIL_WRITING_SKILL,
  type MarketingCouncilAdvisor,
  type MarketingCouncilAdvisorId,
  renderMarketingCouncilSkill,
  TREND_ADAPTATION_SKILL_ID,
  TREND_ADAPTATION_WRITING_SKILL,
  VIRAL_STORYTELLING_SKILL_ID,
  VIRAL_STORYTELLING_WRITING_SKILL,
  WEEKLY_ADAPTATION_SKILL_ID,
  WEEKLY_ADAPTATION_WRITING_SKILL,
  type WritingSkillOptInFlag,
  type WritingSkillOptInOptions,
};

export const WRITING_SKILL_GROUPS: readonly {
  key: WritingSkillGroup;
  name: string;
}[] = [
  { key: "foundations", name: "Foundations" },
  { key: "social", name: "Social networks" },
  { key: "ads", name: "Ads" },
  { key: "long_form", name: "Email and search" },
  { key: "playbooks", name: "Pages, outreach and growth" },
];

/** Every writing skill, grouped in display order. */
export const WRITING_SKILLS: readonly WritingSkill[] = [
  ...FOUNDATION_WRITING_SKILLS,
  ...SOCIAL_WRITING_SKILLS,
  ...AD_WRITING_SKILLS,
  ...LONG_FORM_WRITING_SKILLS,
  ...PAGE_WRITING_SKILLS,
  ...OUTREACH_WRITING_SKILLS,
  ...GROWTH_WRITING_SKILLS,
  GTM_CHANNEL_FIT_WRITING_SKILL,
  WEEKLY_ADAPTATION_WRITING_SKILL,
  TREND_ADAPTATION_WRITING_SKILL,
  VIRAL_STORYTELLING_WRITING_SKILL,
  MARKETING_COUNCIL_WRITING_SKILL,
];

/** Whether a writing skill is available under the given version opt-in flags. */
export function isWritingSkillEnabled(
  skill: Pick<WritingSkill, "optInFlag">,
  options: WritingSkillOptInOptions = {},
): boolean {
  return !skill.optInFlag || options[skill.optInFlag] === true;
}

/** Writing skills available to a version with the given opt-in flags. */
export function availableWritingSkills(
  options: WritingSkillOptInOptions = {},
): WritingSkill[] {
  return WRITING_SKILLS.filter((skill) =>
    isWritingSkillEnabled(skill, options),
  );
}

/** Non-empty tuple of writing skill IDs available under the given opt-in flags. */
export function availableWritingSkillIds(
  options: WritingSkillOptInOptions = {},
): [string, ...string[]] {
  const [first, ...rest] = availableWritingSkills(options).map(
    (skill) => skill.id,
  );
  if (!first) {
    throw new Error("WRITING_SKILLS must contain at least one default skill");
  }
  return [first, ...rest];
}

/** Every skill a set of channels needs: the foundations they use, then each channel's own. */
export function writingSkillsForChannels(
  channels: Iterable<string>,
): WritingSkill[] {
  const wanted = new Set(channels);
  return WRITING_SKILLS.filter((skill) =>
    skill.channels.some((channel) => wanted.has(channel)),
  );
}

/**
 * Who is on each network and what it is worth for which business, one line
 * a network, for planning the channels: main channel or side, and which
 * buyer a side channel serves.
 */
export function networkAudiences(): string {
  return WRITING_SKILLS.filter((skill) => skill.audience)
    .map((skill) => `- ${skill.name}: ${skill.audience}`)
    .join("\n");
}

/** A skill as Cuso reads it: its content, then the checklist each piece is held to. */
export function renderWritingSkill(skill: WritingSkill): string {
  return [
    skill.content,
    "",
    "## Before you save",
    "",
    ...skill.checklist.map((rule) => `- ${rule.rule}`),
  ].join("\n");
}

/**
 * The rules the evaluator judges one piece by: its channel's skill and the
 * foundations, for its format. Counted rules are left to Core's code, and the
 * brand voice's tone is a question of its own; its facts and its "only this
 * business could say it" are judged here.
 */
export function judgedWritingRules(
  channel: string,
  format: string,
  revised: readonly WritingSkill[] = [],
): string[] {
  return writingSkillsForChannels([channel])
    .map((skill) => revised.find((other) => other.id === skill.id) ?? skill)
    .flatMap((skill) => skill.checklist)
    .filter(
      (rule) =>
        !rule.counted &&
        !rule.voice &&
        (!rule.formats || rule.formats.includes(format)),
    )
    .map((rule) => rule.rule);
}

/**
 * The skills a set of channels needs, in full, for a run's brief: the
 * foundations, then one per channel. An evaluator holds each made piece to
 * their checklists.
 */
export function writingSkillsBrief(
  channels: Iterable<string>,
  revised: readonly WritingSkill[] = [],
): string {
  const skills = writingSkillsForChannels(channels).map(
    (skill) => revised.find((other) => other.id === skill.id) ?? skill,
  );
  if (skills.length === 0) return "";
  return [
    "Writing skills: read each one before you write that kind of piece, and check every piece against its 'Before you save' list. The network's skill sets the shape; the brand's voice sets the words.",
    ...skills.map(
      (skill) =>
        `\n<skill id="${skill.id}">\n${renderWritingSkill(skill)}\n</skill>`,
    ),
  ].join("\n");
}
