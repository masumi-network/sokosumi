import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { versionIntegrityProblems } from "../__tests__/support/integrity.js";
import {
  allContractSources,
  checkCardAndFieldReferences,
  checkUniversalRuleContracts,
  checkUnknownToolNames,
  checkVersionToolReferences,
  evaluateContractFindings,
} from "../__tests__/support/skill-contracts.js";
import {
  applyVersionCapabilities,
  availableWritingSkills,
  CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
  CMO_PLAYBOOKS_SKILL,
  cmoUsesMarketingCouncil,
  cmoWritingSkills,
  composeSystemPrompt,
  getSokoBotVersion,
  isWritingSkillEnabled,
  MARKETING_COUNCIL_ADVISOR_IDS,
  MARKETING_COUNCIL_ADVISORS,
  MARKETING_COUNCIL_SKILL_ID,
  MARKETING_COUNCIL_WRITING_SKILL,
  renderMarketingCouncilSkill,
  renderWritingSkill,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  SOKO_BOT_VERSIONS,
  sokoBotToolDescription,
  sokoBotToolInputSchema,
  WRITING_SKILLS,
} from "../index.js";
import {
  availableWritingSkillIds,
  formatMarketingCouncilAdvisors,
  getMarketingCouncilAdvisor,
} from "./index.js";

const ALL_VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];

describe("marketingCouncil opt-in flag, progressive-disclosure playbook, and 12 advisor dossiers", () => {
  it("stays omitted on every frozen version (enabled only on cmo-v30) and keeps cmo-v29 and v40 byte-identical", () => {
    for (const version of ALL_VERSIONS) {
      const enabled =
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
        version.id === "cmo-v46";
      expect(version.marketingCouncil, version.id).toBe(
        enabled ? true : undefined,
      );
      expect(cmoUsesMarketingCouncil(version), version.id).toBe(enabled);
    }

    const cmoV29 = getSokoBotVersion("cmo-v29");
    expect(
      availableWritingSkills().some(
        (skill) => skill.id === MARKETING_COUNCIL_SKILL_ID,
      ),
    ).toBe(false);
    expect(availableWritingSkillIds()).not.toContain(
      MARKETING_COUNCIL_SKILL_ID,
    );
    expect(
      cmoWritingSkills(cmoV29.skills).some(
        (skill) => skill.id === MARKETING_COUNCIL_SKILL_ID,
      ),
    ).toBe(false);

    // Base schemas reject marketing-council and do not expose advisors.
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.read_writing_skill.safeParse({
        skill: MARKETING_COUNCIL_SKILL_ID,
      }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {}).safeParse({
        skill: MARKETING_COUNCIL_SKILL_ID,
      }).success,
    ).toBe(false);
    expect(sokoBotToolInputSchema("read_skill", {})).toBe(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.read_skill,
    );
    expect(sokoBotToolDescription("read_skill", cmoV29)).not.toContain(
      "marketing-council",
    );
    expect(sokoBotToolDescription("read_writing_skill", cmoV29)).not.toContain(
      "marketing-council",
    );
  });

  it("enforces integrity requirements and passes contract checks cleanly on opted-in CMO versions", () => {
    const v40 = getSokoBotVersion("v40");
    const cmoV29 = getSokoBotVersion("cmo-v29");

    expect(cmoUsesMarketingCouncil({ ...v40, marketingCouncil: true })).toBe(
      false,
    );
    expect(cmoUsesMarketingCouncil({ ...cmoV29, marketingCouncil: true })).toBe(
      true,
    );

    expect(
      versionIntegrityProblems(
        { ...v40, marketingCouncil: true },
        applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('marketingCouncil requires profile: "cmo"');

    const cmoNoPlaybooks = {
      ...cmoV29,
      skills: cmoV29.skills.filter((skill) => skill !== CMO_PLAYBOOKS_SKILL),
      marketingCouncil: true as const,
    };
    expect(
      versionIntegrityProblems(
        cmoNoPlaybooks,
        applyVersionCapabilities(cmoNoPlaybooks, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('marketingCouncil requires "cmo-playbooks" skill');

    const optedIn = {
      ...cmoV29,
      marketingCouncil: true as const,
    };
    expect(
      versionIntegrityProblems(
        optedIn,
        applyVersionCapabilities(optedIn, SOKO_BOT_CAPABILITIES),
      ),
    ).toEqual([]);

    const optedInWithTrends = {
      ...optedIn,
      trendRadar: true as const,
    };
    expect(
      versionIntegrityProblems(
        optedInWithTrends,
        applyVersionCapabilities(optedInWithTrends, SOKO_BOT_CAPABILITIES),
      ),
    ).toEqual([]);

    const sources = allContractSources([optedIn]).filter(
      (source) => source.label === "writing:marketing-council",
    );
    expect(sources).toHaveLength(1);
    expect(checkUnknownToolNames(sources)).toEqual([]);
    expect(checkCardAndFieldReferences(sources)).toEqual([]);
    expect(
      evaluateContractFindings(checkVersionToolReferences([optedIn]))
        .unexpected,
    ).toEqual([]);
    expect(checkUniversalRuleContracts([optedIn])).toEqual([]);
  });

  it("exposes marketing-council and progressive-disclosure advisors schema only when marketingCouncil is enabled", () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const optedIn = { ...cmoV29, marketingCouncil: true as const };

    expect(
      WRITING_SKILLS.some((skill) => skill.id === MARKETING_COUNCIL_SKILL_ID),
    ).toBe(true);
    expect(MARKETING_COUNCIL_WRITING_SKILL.optInFlag).toBe("marketingCouncil");
    expect(isWritingSkillEnabled(MARKETING_COUNCIL_WRITING_SKILL)).toBe(false);
    expect(
      isWritingSkillEnabled(MARKETING_COUNCIL_WRITING_SKILL, {
        marketingCouncil: true,
      }),
    ).toBe(true);
    expect(availableWritingSkillIds({ marketingCouncil: true })).toContain(
      MARKETING_COUNCIL_SKILL_ID,
    );
    expect(
      cmoWritingSkills(optedIn.skills, { marketingCouncil: true }).some(
        (skill) => skill.id === MARKETING_COUNCIL_SKILL_ID,
      ),
    ).toBe(true);

    // Both read_writing_skill and read_skill schemas accept advisors when opted in.
    const writeSkillSchema = sokoBotToolInputSchema("read_writing_skill", {
      marketingCouncil: true,
    });
    const readSkillSchema = sokoBotToolInputSchema("read_skill", {
      marketingCouncil: true,
    });

    for (const schema of [writeSkillSchema, readSkillSchema]) {
      expect(
        schema.safeParse({ skill: MARKETING_COUNCIL_SKILL_ID }).success,
      ).toBe(true);
      expect(
        schema.safeParse({
          skill: MARKETING_COUNCIL_SKILL_ID,
          advisors: ["april-dunford", "alex-hormozi", "byron-sharp"],
        }).success,
      ).toBe(true);
      expect(
        schema.safeParse({
          skill: MARKETING_COUNCIL_SKILL_ID,
          advisors: [],
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          skill: MARKETING_COUNCIL_SKILL_ID,
          advisors: ["unknown-marketer"],
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          skill: MARKETING_COUNCIL_SKILL_ID,
          advisors: [...MARKETING_COUNCIL_ADVISOR_IDS, "seth-godin"],
        }).success,
      ).toBe(false);
    }

    // Coexists cleanly with all other opt-in writing skill flags.
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        gtmChannelWeighting: true,
        weeklyMetricsAdaptation: true,
        trendRadar: true,
        launchVideoStorytelling: true,
        marketingCouncil: true,
      }).safeParse({
        skill: MARKETING_COUNCIL_SKILL_ID,
        advisors: ["seth-godin", "byron-sharp"],
      }).success,
    ).toBe(true);

    // Tool descriptions mention advisors only on opted-in CMO versions.
    expect(sokoBotToolDescription("read_skill", cmoV29)).not.toContain(
      "pass advisors",
    );
    expect(sokoBotToolDescription("read_writing_skill", cmoV29)).not.toContain(
      "pass advisors",
    );
    expect(
      sokoBotToolDescription("read_skill", {
        ...cmoV29,
        profile: undefined,
        marketingCouncil: true,
      }),
    ).not.toContain("pass advisors");
    expect(
      sokoBotToolDescription("read_writing_skill", {
        ...cmoV29,
        profile: undefined,
        marketingCouncil: true,
      }),
    ).not.toContain("pass advisors");
    expect(sokoBotToolDescription("read_skill", optedIn)).toContain(
      "pass advisors",
    );
    expect(sokoBotToolDescription("read_writing_skill", optedIn)).toContain(
      "pass advisors",
    );
    expect(composeSystemPrompt(optedIn)).toBe(composeSystemPrompt(cmoV29));
  });

  it("loads only seated dossiers in seating order with deduplication across all 12 built-in advisors", () => {
    expect(MARKETING_COUNCIL_ADVISOR_IDS).toHaveLength(12);
    expect(MARKETING_COUNCIL_ADVISORS).toHaveLength(12);
    expect(new Set(MARKETING_COUNCIL_ADVISORS.map((a) => a.id)).size).toBe(12);

    for (const id of MARKETING_COUNCIL_ADVISOR_IDS) {
      const advisor = getMarketingCouncilAdvisor(id);
      expect(advisor.id).toBe(id);
      expect(advisor.content).toContain("## Core frameworks");
      expect(advisor.content).toContain("## Signature questions");
      expect(advisor.content).toContain("## Best for / blind spots");
      expect(advisor.content).not.toContain("\u2014");
      expect(advisor.content).not.toContain("\u2013");
      expect(advisor.content).not.toContain(".agents/");
      expect(advisor.content).not.toContain(String.fromCodePoint(0x2728));
    }

    const baseOnly = renderMarketingCouncilSkill();
    expect(baseOnly).toContain("# Marketing Council");
    expect(baseOnly).not.toContain("## Seated advisor dossiers");
    expect(baseOnly).not.toContain("## Core frameworks");

    const seated = formatMarketingCouncilAdvisors([
      "april-dunford",
      "alex-hormozi",
      "byron-sharp",
      "april-dunford",
    ]);
    expect(seated.indexOf("# April Dunford")).toBeGreaterThanOrEqual(0);
    expect(seated.indexOf("# Alex Hormozi")).toBeGreaterThan(
      seated.indexOf("# April Dunford"),
    );
    expect(seated.indexOf("# Byron Sharp")).toBeGreaterThan(
      seated.indexOf("# Alex Hormozi"),
    );
    expect(seated.match(/# April Dunford/g)).toHaveLength(1);
    expect(seated).not.toContain("# Seth Godin");
    expect(seated).not.toContain("# David Ogilvy");

    const withAdvisors = renderMarketingCouncilSkill([
      "april-dunford",
      "byron-sharp",
    ]);
    expect(withAdvisors).toContain("## Seated advisor dossiers");
    expect(withAdvisors).toContain("# April Dunford");
    expect(withAdvisors).toContain("# Byron Sharp");
    expect(withAdvisors).not.toContain("# Claude Hopkins");

    const revisedWithAdvisors = renderMarketingCouncilSkill(["april-dunford"], {
      ...MARKETING_COUNCIL_WRITING_SKILL,
      content: "# Revised Marketing Council\n\nCustom revision content.",
      checklist: [{ rule: "Follow the revised checklist rule." }],
    });
    expect(revisedWithAdvisors).toContain("# Revised Marketing Council");
    expect(revisedWithAdvisors).toContain("Follow the revised checklist rule.");
    expect(revisedWithAdvisors).toContain("# April Dunford");
    expect(revisedWithAdvisors).not.toContain("# Byron Sharp");
  });

  it("holds playbook copy and monthly stress-test to plain English with zero jargon, em-dashes, or sparkles", () => {
    const rendered = renderWritingSkill(MARKETING_COUNCIL_WRITING_SKILL);

    expect(MARKETING_COUNCIL_WRITING_SKILL.id).toBe("marketing-council");
    expect(MARKETING_COUNCIL_WRITING_SKILL.group).toBe("playbooks");
    expect(MARKETING_COUNCIL_WRITING_SKILL.channels).toEqual([]);
    expect(MARKETING_COUNCIL_WRITING_SKILL.description).toMatch(/^Use when /);
    expect(MARKETING_COUNCIL_WRITING_SKILL.description).toContain(
      "Do NOT load for routine calendar edits, post rewrites, or channel swaps.",
    );
    expect(
      MARKETING_COUNCIL_WRITING_SKILL.description.length,
    ).toBeLessThanOrEqual(150);
    expect(MARKETING_COUNCIL_WRITING_SKILL.checklist).toHaveLength(6);

    for (const text of [
      MARKETING_COUNCIL_WRITING_SKILL.description,
      rendered,
      CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST,
    ]) {
      expect(cmoJargonIn(text)).toEqual([]);
      expect(text).not.toContain("\u2014");
      expect(text).not.toContain("\u2013");
      expect(text).not.toContain(".agents/");
      expect(text).not.toContain(String.fromCodePoint(0x2728));
    }
  });
});
