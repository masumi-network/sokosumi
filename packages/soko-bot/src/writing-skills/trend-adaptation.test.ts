import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  availableWritingSkills,
  cmoWritingSkills,
  composeSystemPrompt,
  getSokoBotVersion,
  isWritingSkillEnabled,
  renderWritingSkill,
  SOKO_BOT_TOOL_DESCRIPTIONS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  sokoBotToolInputSchema,
  WRITING_SKILLS,
} from "../index.js";
import {
  availableWritingSkillIds,
  TREND_ADAPTATION_SKILL_ID,
  TREND_ADAPTATION_WRITING_SKILL,
} from "./index.js";

describe("trend-adaptation writing skill playbook", () => {
  it("stays plain-English, jargon-free, and free of em-dashes, en-dashes, and sparkles", () => {
    const rendered = renderWritingSkill(TREND_ADAPTATION_WRITING_SKILL);

    expect(TREND_ADAPTATION_WRITING_SKILL.id).toBe("trend-adaptation");
    expect(TREND_ADAPTATION_WRITING_SKILL.group).toBe("playbooks");
    expect(TREND_ADAPTATION_WRITING_SKILL.channels).toEqual([]);
    expect(TREND_ADAPTATION_WRITING_SKILL.optInFlag).toBe("trendRadar");
    expect(TREND_ADAPTATION_WRITING_SKILL.description).toMatch(/^Use when /);
    expect(
      TREND_ADAPTATION_WRITING_SKILL.description.length,
    ).toBeLessThanOrEqual(150);
    expect(
      TREND_ADAPTATION_WRITING_SKILL.checklist.length,
    ).toBeGreaterThanOrEqual(3);
    expect(TREND_ADAPTATION_WRITING_SKILL.checklist.length).toBeLessThanOrEqual(
      8,
    );

    expect(cmoJargonIn(rendered)).toEqual([]);
    expect(rendered).not.toContain("\u2014");
    expect(rendered).not.toContain("\u2013");
    expect(rendered).not.toContain(String.fromCodePoint(0x2728));

    expect(rendered).toContain("Brand Brain");
    expect(rendered).toContain("primary channels");
    expect(rendered).toContain("rising format");
    expect(rendered).toContain("high_reach_low_er");
    expect(rendered).toContain("low_reach_high_er");
    expect(rendered).toContain("read_trend_breakouts");
    expect(rendered).toContain("read_trend_post");
    expect(rendered).toContain("taints the turn");
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.read_trend_breakouts).toContain(
      "default tool for adapting breakout formats and hooks",
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.read_trend_post).toContain(
      "Do not call read_trend_post when read_trend_breakouts already returned the structured pattern you need",
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.read_trend_post).not.toContain("\u2014");
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.read_trend_post).not.toContain("\u2013");
  });

  it("registers on the WritingSkill.optInFlag seam and stays hidden on default and frozen versions", () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const optedIn = { ...cmoV29, trendRadar: true as const };

    expect(
      WRITING_SKILLS.some((skill) => skill.id === TREND_ADAPTATION_SKILL_ID),
    ).toBe(true);
    expect(isWritingSkillEnabled(TREND_ADAPTATION_WRITING_SKILL)).toBe(false);
    expect(
      isWritingSkillEnabled(TREND_ADAPTATION_WRITING_SKILL, {
        trendRadar: true,
      }),
    ).toBe(true);

    expect(
      availableWritingSkills().some(
        (skill) => skill.id === TREND_ADAPTATION_SKILL_ID,
      ),
    ).toBe(false);
    expect(availableWritingSkillIds()).not.toContain(TREND_ADAPTATION_SKILL_ID);
    expect(availableWritingSkillIds({ trendRadar: true })).toContain(
      TREND_ADAPTATION_SKILL_ID,
    );

    expect(
      cmoWritingSkills(cmoV29.skills).some(
        (skill) => skill.id === TREND_ADAPTATION_SKILL_ID,
      ),
    ).toBe(false);
    expect(
      cmoWritingSkills(optedIn.skills, { trendRadar: true }).some(
        (skill) => skill.id === TREND_ADAPTATION_SKILL_ID,
      ),
    ).toBe(true);

    // System prompt stays cache-invariant and byte-identical.
    expect(composeSystemPrompt(optedIn)).toBe(composeSystemPrompt(cmoV29));

    // Base read_writing_skill schema excludes trend-adaptation; opt-in enables it cleanly alongside other flags.
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.read_writing_skill.safeParse({
        skill: TREND_ADAPTATION_SKILL_ID,
      }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {}).safeParse({
        skill: TREND_ADAPTATION_SKILL_ID,
      }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        trendRadar: true,
      }).safeParse({ skill: TREND_ADAPTATION_SKILL_ID }).success,
    ).toBe(true);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        trendRadar: true,
      }).safeParse({ skill: "weekly-adaptation" }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        gtmChannelWeighting: true,
        weeklyMetricsAdaptation: true,
        trendRadar: true,
      }).safeParse({ skill: TREND_ADAPTATION_SKILL_ID }).success,
    ).toBe(true);
  });
});
