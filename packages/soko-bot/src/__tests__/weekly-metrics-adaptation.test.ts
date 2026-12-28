import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { CMO_EXPERIMENT_OUTCOMES } from "../cmo.js";
import {
  applyVersionCapabilities,
  availableWritingSkills,
  cmoReportUpdateInputSchema,
  cmoUsesWeeklyMetricsAdaptation,
  cmoWritingSkills,
  composeSystemPrompt,
  composeTurnPreamble,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  isWritingSkillEnabled,
  renderWritingSkill,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  SOKO_BOT_VERSIONS,
  sokoBotToolInputSchema,
  WRITING_SKILLS,
} from "../index.js";
import {
  availableWritingSkillIds,
  WEEKLY_ADAPTATION_SKILL_ID,
  WEEKLY_ADAPTATION_WRITING_SKILL,
} from "../writing-skills/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

const ALL_VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];

describe("weeklyMetricsAdaptation opt-in flag and playbook", () => {
  it("stays omitted on every shipped and frozen version (v1..v40 and cmo-v1..cmo-v29)", () => {
    for (const version of ALL_VERSIONS) {
      expect(version.weeklyMetricsAdaptation, version.id).toBe(
        version.id === "cmo-v30" ||
          version.id === "cmo-v31" ||
          version.id === "cmo-v32" ||
          version.id === "cmo-v33" ||
          version.id === "cmo-v34" ||
          version.id === "cmo-v35" ||
          version.id === "cmo-v36" ||
          version.id === "cmo-v37" ||
          version.id === "cmo-v38" ||
          version.id === "cmo-v39" ||
          version.id === "cmo-v40" ||
          version.id === "cmo-v41" ||
          version.id === "cmo-v42" ||
          version.id === "cmo-v43" ||
          version.id === "cmo-v44" ||
          version.id === "cmo-v45" ||
          version.id === "cmo-v46"
          ? true
          : undefined,
      );
    }
  });

  it("enforces profile cmo in version integrity and passes on opted-in CMO versions", () => {
    const v40 = getSokoBotVersion("v40");
    expect(
      versionIntegrityProblems(
        { ...v40, weeklyMetricsAdaptation: true },
        applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('weeklyMetricsAdaptation requires profile: "cmo"');

    const cmoOptIn = {
      ...getSokoBotVersion("cmo-v29"),
      weeklyMetricsAdaptation: true as const,
    };
    expect(
      versionIntegrityProblems(
        cmoOptIn,
        applyVersionCapabilities(cmoOptIn, SOKO_BOT_CAPABILITIES),
      ),
    ).toEqual([]);
  });

  it("registers weekly-adaptation on the optInFlag seam and hides it from default/frozen versions", () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const optedIn = { ...cmoV29, weeklyMetricsAdaptation: true as const };

    expect(WEEKLY_ADAPTATION_WRITING_SKILL.optInFlag).toBe(
      "weeklyMetricsAdaptation",
    );
    expect(
      WRITING_SKILLS.some((skill) => skill.id === WEEKLY_ADAPTATION_SKILL_ID),
    ).toBe(true);
    expect(isWritingSkillEnabled(WEEKLY_ADAPTATION_WRITING_SKILL)).toBe(false);
    expect(
      isWritingSkillEnabled(WEEKLY_ADAPTATION_WRITING_SKILL, {
        weeklyMetricsAdaptation: true,
      }),
    ).toBe(true);
    expect(
      availableWritingSkills().some(
        (skill) => skill.id === WEEKLY_ADAPTATION_SKILL_ID,
      ),
    ).toBe(false);
    expect(availableWritingSkillIds()).not.toContain(
      WEEKLY_ADAPTATION_SKILL_ID,
    );
    expect(
      availableWritingSkillIds({ weeklyMetricsAdaptation: true }),
    ).toContain(WEEKLY_ADAPTATION_SKILL_ID);
    expect(
      cmoWritingSkills(cmoV29.skills).some(
        (skill) => skill.id === WEEKLY_ADAPTATION_SKILL_ID,
      ),
    ).toBe(false);
    expect(
      cmoWritingSkills(optedIn.skills, {
        weeklyMetricsAdaptation: true,
      }).some((skill) => skill.id === WEEKLY_ADAPTATION_SKILL_ID),
    ).toBe(true);

    // Static system prompt stays cache-invariant and byte-identical.
    expect(composeSystemPrompt(optedIn)).toBe(composeSystemPrompt(cmoV29));

    // Turn preamble preloads weekly-adaptation only on weekly turns when opted in.
    expect(
      composeTurnPreamble(cmoV29, undefined, {
        clientTurnId: "cmo-weekly-review:1",
        occasions: ["weekly"],
      }),
    ).not.toContain("# Weekly adaptation");
    expect(
      composeTurnPreamble(optedIn, undefined, {
        clientTurnId: "cmo-weekly-review:1",
        occasions: ["weekly"],
      }),
    ).toContain("# Weekly adaptation");
    expect(
      composeTurnPreamble(optedIn, undefined, {
        clientTurnId: "cmo-daily-run:1",
        occasions: ["daily"],
      }),
    ).not.toContain("# Weekly adaptation");
  });

  it("holds the weekly-adaptation playbook to plain words, checklist rules, and zero em-dashes or sparkles", () => {
    const rendered = renderWritingSkill(WEEKLY_ADAPTATION_WRITING_SKILL);

    expect(WEEKLY_ADAPTATION_WRITING_SKILL.id).toBe("weekly-adaptation");
    expect(WEEKLY_ADAPTATION_WRITING_SKILL.group).toBe("playbooks");
    expect(WEEKLY_ADAPTATION_WRITING_SKILL.channels).toEqual([]);
    expect(WEEKLY_ADAPTATION_WRITING_SKILL.description).toMatch(/^Use when /);
    expect(
      WEEKLY_ADAPTATION_WRITING_SKILL.description.length,
    ).toBeLessThanOrEqual(150);
    expect(
      WEEKLY_ADAPTATION_WRITING_SKILL.checklist.length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      WEEKLY_ADAPTATION_WRITING_SKILL.checklist.length,
    ).toBeLessThanOrEqual(8);
    expect(cmoJargonIn(rendered)).toEqual([]);
    expect(rendered).not.toContain("\u2014");
    expect(rendered).not.toContain("\u2013");
    expect(rendered).not.toContain(String.fromCodePoint(0x2728));

    for (const signal of [
      "high_reach_low_er",
      "low_reach_high_er",
      "winning_segment",
      "underperforming_segment",
      "high_er_zero_clicks",
      "publishing_failures",
      "insufficient_sample",
    ]) {
      expect(rendered).toContain(signal);
    }
    expect(rendered).toContain("at most 2 variables");
    expect(rendered).toContain("priorOutcome");
  });

  it("gates cmoUsesWeeklyMetricsAdaptation and read_writing_skill input schema strictly on opt-in", () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const v40 = getSokoBotVersion("v40");

    expect(cmoUsesWeeklyMetricsAdaptation(cmoV29)).toBe(false);
    expect(cmoUsesWeeklyMetricsAdaptation(v40)).toBe(false);
    expect(
      cmoUsesWeeklyMetricsAdaptation({ ...v40, weeklyMetricsAdaptation: true }),
    ).toBe(false);
    expect(
      cmoUsesWeeklyMetricsAdaptation({
        ...cmoV29,
        weeklyMetricsAdaptation: true,
      }),
    ).toBe(true);

    // Base schema and flag-off sokoBotToolInputSchema never advertise weekly-adaptation.
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.read_writing_skill.safeParse({
        skill: WEEKLY_ADAPTATION_SKILL_ID,
      }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {}).safeParse({
        skill: WEEKLY_ADAPTATION_SKILL_ID,
      }).success,
    ).toBe(false);

    // Flag-on schema accepts both weekly-adaptation and existing writing skills,
    // and coexists cleanly when both opt-in flags are enabled together.
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        weeklyMetricsAdaptation: true,
      }).safeParse({ skill: WEEKLY_ADAPTATION_SKILL_ID }).success,
    ).toBe(true);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        weeklyMetricsAdaptation: true,
      }).safeParse({ skill: "linkedin" }).success,
    ).toBe(true);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        weeklyMetricsAdaptation: true,
      }).safeParse({ skill: "gtm-channel-fit" }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        gtmChannelWeighting: true,
        weeklyMetricsAdaptation: true,
      }).safeParse({ skill: WEEKLY_ADAPTATION_SKILL_ID }).success,
    ).toBe(true);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        gtmChannelWeighting: true,
        weeklyMetricsAdaptation: true,
      }).safeParse({ skill: "gtm-channel-fit" }).success,
    ).toBe(true);
  });

  it("keeps report_update experiment optional and validates all four prior outcomes", () => {
    const legacy = cmoReportUpdateInputSchema.parse({
      kind: "weekly",
      headline: "Held steady while collecting data",
      verdict: "hold",
      learnings: ["Need at least 10 posts before shifting formats."],
    });
    expect(legacy.experiment).toBeUndefined();

    for (const priorOutcome of CMO_EXPERIMENT_OUTCOMES) {
      const parsed = cmoReportUpdateInputSchema.parse({
        kind: "weekly",
        headline: "Scaled customer stories on LinkedIn",
        verdict: "test",
        experiment: {
          priorOutcome,
          hypothesis:
            "Customer stories drove 2.1x median reaction rate across 4 posts.",
          change:
            "Shift 15% of next week's LinkedIn slots to customer stories.",
          successMetric:
            "LinkedIn median reaction rate stays above 4.0% over 5+ posts.",
        },
      });
      expect(parsed.experiment?.priorOutcome).toBe(priorOutcome);
    }

    expect(
      cmoReportUpdateInputSchema.safeParse({
        kind: "weekly",
        headline: "Invalid outcome",
        experiment: {
          priorOutcome: "maybe",
          hypothesis: "Test",
          change: "Test",
          successMetric: "Test",
        },
      }).success,
    ).toBe(false);
  });
});

it("joins exact placement tags in v36 without changing v35", () => {
  const skill = (id: string) =>
    getSokoBotSkillForVersion("cmo-measurement", getSokoBotVersion(id)).content;
  expect(skill("cmo-v36")).toContain("sessionManualAdContent");
  expect(skill("cmo-v37")).toContain("sessionManualAdContent");
  expect(skill("cmo-v36")).toContain("positive measured clicks");
  expect(skill("cmo-v37")).toContain("positive measured clicks");
  expect(skill("cmo-v35")).not.toContain("sessionManualAdContent");
});
