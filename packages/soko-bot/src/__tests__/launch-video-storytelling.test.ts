import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  applyLaunchVideoStorytellingSkill,
  applyVersionCapabilities,
  availableWritingSkills,
  CMO_LAUNCH_VIDEO_SKILL,
  CMO_PLAYBOOKS_SKILL,
  cmoUsesLaunchVideoStorytelling,
  cmoWritingSkills,
  composeSystemPrompt,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  isWritingSkillEnabled,
  renderWritingSkill,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_SKILLS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  SOKO_BOT_VERSIONS,
  sokoBotToolInputSchema,
  WRITING_SKILLS,
} from "../index.js";
import { CMO_UPGRADED_LAUNCH_VIDEO_CONTENT } from "../versions/cmo-launch-video-skill.js";
import {
  availableWritingSkillIds,
  VIRAL_STORYTELLING_SKILL_ID,
  VIRAL_STORYTELLING_WRITING_SKILL,
} from "../writing-skills/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";
import {
  allContractSources,
  checkCardAndFieldReferences,
  checkUniversalRuleContracts,
  checkUnknownToolNames,
  checkVersionToolReferences,
  evaluateContractFindings,
} from "./support/skill-contracts.js";

const ALL_VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];

describe("launchVideoStorytelling opt-in flag, upgraded launch video skill, and viral-storytelling playbook", () => {
  it("stays omitted on every frozen version (enabled only on cmo-v30) and keeps cmo-v29 and v40 unchanged", () => {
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
      expect(version.launchVideoStorytelling, version.id).toBe(
        enabled ? true : undefined,
      );
      expect(cmoUsesLaunchVideoStorytelling(version), version.id).toBe(enabled);
    }

    const v40 = getSokoBotVersion("v40");
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const baseLaunchVideo = SOKO_BOT_SKILLS.find(
      (skill) => skill.id === CMO_LAUNCH_VIDEO_SKILL,
    );
    expect(baseLaunchVideo).toBeDefined();

    // Base frozen cmo-launch-video stays untouched for cmo-v29.
    expect(getSokoBotSkillForVersion(CMO_LAUNCH_VIDEO_SKILL, cmoV29)).toBe(
      baseLaunchVideo,
    );
    expect(applyLaunchVideoStorytellingSkill(baseLaunchVideo!, cmoV29)).toBe(
      baseLaunchVideo,
    );
    expect(
      applyLaunchVideoStorytellingSkill(baseLaunchVideo!, {
        ...v40,
        launchVideoStorytelling: true,
      }),
    ).toBe(baseLaunchVideo);

    // Default listings and base schema exclude viral-storytelling.
    expect(
      availableWritingSkills().some(
        (skill) => skill.id === VIRAL_STORYTELLING_SKILL_ID,
      ),
    ).toBe(false);
    expect(availableWritingSkillIds()).not.toContain(
      VIRAL_STORYTELLING_SKILL_ID,
    );
    expect(
      cmoWritingSkills(cmoV29.skills).some(
        (skill) => skill.id === VIRAL_STORYTELLING_SKILL_ID,
      ),
    ).toBe(false);
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.read_writing_skill.safeParse({
        skill: VIRAL_STORYTELLING_SKILL_ID,
      }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {}).safeParse({
        skill: VIRAL_STORYTELLING_SKILL_ID,
      }).success,
    ).toBe(false);
  });

  it("enforces integrity requirements and passes cleanly on opted-in CMO versions", () => {
    const v40 = getSokoBotVersion("v40");
    const cmoV29 = getSokoBotVersion("cmo-v29");

    expect(
      cmoUsesLaunchVideoStorytelling({
        ...v40,
        launchVideoStorytelling: true,
      }),
    ).toBe(false);
    expect(
      cmoUsesLaunchVideoStorytelling({
        ...cmoV29,
        launchVideoStorytelling: true,
      }),
    ).toBe(true);

    expect(
      versionIntegrityProblems(
        { ...v40, launchVideoStorytelling: true },
        applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('launchVideoStorytelling requires profile: "cmo"');

    const cmoNoPlaybooks = {
      ...cmoV29,
      skills: cmoV29.skills.filter((skill) => skill !== CMO_PLAYBOOKS_SKILL),
      launchVideoStorytelling: true as const,
    };
    expect(
      versionIntegrityProblems(
        cmoNoPlaybooks,
        applyVersionCapabilities(cmoNoPlaybooks, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('launchVideoStorytelling requires "cmo-playbooks" skill');

    const cmoNoLaunchVideo = {
      ...cmoV29,
      skills: cmoV29.skills.filter((skill) => skill !== CMO_LAUNCH_VIDEO_SKILL),
      launchVideoStorytelling: true as const,
    };
    expect(
      versionIntegrityProblems(
        cmoNoLaunchVideo,
        applyVersionCapabilities(cmoNoLaunchVideo, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('launchVideoStorytelling requires "cmo-launch-video" skill');

    const optedIn = { ...cmoV29, launchVideoStorytelling: true as const };
    expect(
      versionIntegrityProblems(
        optedIn,
        applyVersionCapabilities(optedIn, SOKO_BOT_CAPABILITIES),
      ),
    ).toEqual([]);

    // Contract checks on upgraded launch video skill + viral-storytelling playbook produce zero unexpected findings,
    // and allContractSources / checkUniversalRuleContracts audit the version-upgraded skill content automatically.
    const optedInCandidate = {
      ...cmoV29,
      id: "cmo-v30-candidate",
      launchVideoStorytelling: true as const,
    };
    const optedInSources = allContractSources([optedInCandidate]);
    expect(
      optedInSources.some(
        (source) =>
          source.label === "skill:cmo-v30-candidate:cmo-launch-video" &&
          source.content === CMO_UPGRADED_LAUNCH_VIDEO_CONTENT,
      ),
    ).toBe(true);
    expect(
      allContractSources([cmoV29]).some(
        (source) => source.label === `skill:${cmoV29.id}:cmo-launch-video`,
      ),
    ).toBe(false);

    const sources = [
      ...optedInSources.filter(
        (source) =>
          source.label === "skill:cmo-v30-candidate:cmo-launch-video" ||
          source.label === "writing:viral-storytelling",
      ),
    ];
    expect(sources).toHaveLength(2);
    expect(checkUnknownToolNames(sources)).toEqual([]);
    expect(checkCardAndFieldReferences(sources)).toEqual([]);
    const toolRefFindings = checkVersionToolReferences([optedIn]);
    expect(evaluateContractFindings(toolRefFindings).unexpected).toEqual([]);
    expect(checkUniversalRuleContracts([optedInCandidate])).toEqual([]);
  });

  it("exposes viral-storytelling and serves upgraded cmo-launch-video only when launchVideoStorytelling is enabled", () => {
    const cmoV29 = getSokoBotVersion("cmo-v29");
    const optedIn = { ...cmoV29, launchVideoStorytelling: true as const };

    expect(
      WRITING_SKILLS.some((skill) => skill.id === VIRAL_STORYTELLING_SKILL_ID),
    ).toBe(true);
    expect(VIRAL_STORYTELLING_WRITING_SKILL.optInFlag).toBe(
      "launchVideoStorytelling",
    );
    expect(isWritingSkillEnabled(VIRAL_STORYTELLING_WRITING_SKILL)).toBe(false);
    expect(
      isWritingSkillEnabled(VIRAL_STORYTELLING_WRITING_SKILL, {
        launchVideoStorytelling: true,
      }),
    ).toBe(true);
    expect(
      availableWritingSkillIds({ launchVideoStorytelling: true }),
    ).toContain(VIRAL_STORYTELLING_SKILL_ID);
    expect(
      cmoWritingSkills(optedIn.skills, { launchVideoStorytelling: true }).some(
        (skill) => skill.id === VIRAL_STORYTELLING_SKILL_ID,
      ),
    ).toBe(true);

    // Schema gates cleanly and coexists with other opt-in flags.
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        launchVideoStorytelling: true,
      }).safeParse({ skill: VIRAL_STORYTELLING_SKILL_ID }).success,
    ).toBe(true);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        launchVideoStorytelling: true,
      }).safeParse({ skill: "trend-adaptation" }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        gtmChannelWeighting: true,
        weeklyMetricsAdaptation: true,
        trendRadar: true,
        launchVideoStorytelling: true,
      }).safeParse({ skill: VIRAL_STORYTELLING_SKILL_ID }).success,
    ).toBe(true);

    // Upgraded cmo-launch-video content is served when opted in without mutating frozen base skill.
    const upgraded = getSokoBotSkillForVersion(CMO_LAUNCH_VIDEO_SKILL, optedIn);
    expect(upgraded.content).toBe(CMO_UPGRADED_LAUNCH_VIDEO_CONTENT);
    expect(
      SOKO_BOT_SKILLS.find((skill) => skill.id === CMO_LAUNCH_VIDEO_SKILL)
        ?.content,
    ).not.toBe(CMO_UPGRADED_LAUNCH_VIDEO_CONTENT);

    // System prompt stays byte-identical on skillsOnDemand versions (skill is loaded on demand).
    expect(composeSystemPrompt(optedIn)).toBe(composeSystemPrompt(cmoV29));
  });

  it("holds both viral-storytelling and upgraded cmo-launch-video to plain English with zero jargon, em-dashes, or sparkles", () => {
    const renderedPlaybook = renderWritingSkill(
      VIRAL_STORYTELLING_WRITING_SKILL,
    );

    expect(VIRAL_STORYTELLING_WRITING_SKILL.id).toBe("viral-storytelling");
    expect(VIRAL_STORYTELLING_WRITING_SKILL.group).toBe("playbooks");
    expect(VIRAL_STORYTELLING_WRITING_SKILL.channels).toEqual([]);
    expect(VIRAL_STORYTELLING_WRITING_SKILL.description).toMatch(/^Use when /);
    expect(
      VIRAL_STORYTELLING_WRITING_SKILL.description.length,
    ).toBeLessThanOrEqual(150);
    expect(VIRAL_STORYTELLING_WRITING_SKILL.checklist).toHaveLength(6);

    for (const text of [renderedPlaybook, CMO_UPGRADED_LAUNCH_VIDEO_CONTENT]) {
      expect(cmoJargonIn(text)).toEqual([]);
      expect(text).not.toContain("\u2014");
      expect(text).not.toContain("\u2013");
      expect(text).not.toContain(String.fromCodePoint(0x2728));
    }

    // Playbook covers all 5 beats + 6-point checklist.
    for (const phrase of [
      "Stop (0 to 1 second)",
      "Stay (0 to 2 seconds)",
      "Feel (the middle)",
      "Finish (editing and story shape)",
      "Send (why someone shares it)",
      "but",
      "therefore",
      "and then",
      "The point:",
    ]) {
      expect(renderedPlaybook).toContain(phrase);
    }

    // Upgraded launch video covers brand:look/brandLook accuracy, sitePages reuse, Playwright flows,
    // voiceover timestamps, Remotion motion, safe zones, LUFS, programmatic frame checks, and upload_file -> media.
    for (const phrase of [
      "viral-storytelling",
      "sitePages",
      "brand:look",
      "brandLook",
      "designMd",
      "logoUrl",
      "list_files",
      "read_file",
      "workspace_import_file",
      "Playwright",
      "generate_voiceover",
      "sentences",
      "spring()",
      "interpolate()",
      "safe zone",
      "loudnorm=I=-14",
      "ffprobe",
      "workspace_read",
      "media: [{ fileId }]",
    ]) {
      expect(CMO_UPGRADED_LAUNCH_VIDEO_CONTENT).toContain(phrase);
    }
  });
});
