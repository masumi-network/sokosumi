import type { CmoChannelKey } from "@sokosumi/utils";

export type WritingSkillGroup =
  | "foundations"
  | "social"
  | "ads"
  | "long_form"
  /** Pages, outreach and growth work: no channel, read only when the work comes up. */
  | "playbooks";

/** One rule a finished piece is checked against. */
export interface WritingRule {
  rule: string;
  /** The formats it applies to; every format of the skill's channels when unset. */
  formats?: readonly string[];
  /** It counts characters or items: Core checks it in code, never the evaluator, which cannot count. */
  counted?: boolean;
  /** The evaluator's brand-voice question already covers it. */
  voice?: boolean;
}

export type WritingSkillOptInFlag =
  | "gtmChannelWeighting"
  | "weeklyMetricsAdaptation"
  | "trendRadar"
  | "launchVideoStorytelling"
  | "marketingCouncil";

export type WritingSkillOptInOptions = Partial<
  Record<WritingSkillOptInFlag, boolean>
>;

/**
 * How to write for one network or kind of piece. Cuso reads a skill before he
 * writes that kind of piece; each made piece is checked against its
 * checklist, so the rules live in one place.
 */
export interface WritingSkill {
  id: string;
  group: WritingSkillGroup;
  name: string;
  /** When to use it, in one line. */
  description: string;
  /**
   * A network's skill: who is there and what it is worth for which business,
   * main channel or side. cmo-v3 reads it when it plans the channels, so a
   * restaurant's LinkedIn serves its catering buyers, not its diners.
   */
  audience?: string;
  /** The channels it covers; a foundation covers every piece, a playbook none. */
  channels: readonly CmoChannelKey[];
  /**
   * Optional version flag required before this writing skill appears in
   * default playbook listings (`cmoWritingSkills`, `SOKO_BOT_PLAYBOOKS`) and
   * `read_writing_skill` tool schemas. Omitted: shown on every version that
   * carries playbooks.
   */
  optInFlag?: WritingSkillOptInFlag;
  /** The skill in Markdown: what works, the shape of each format, examples. */
  content: string;
  /** Rules a reader can check on the finished text alone. */
  checklist: readonly WritingRule[];
}
