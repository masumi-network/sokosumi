import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  applyVersionCapabilities,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  SOKO_BOT_VERSIONS,
} from "../versions/index.js";
import { versionIntegrityProblems } from "../versions/integrity.js";
import { WEB_RESEARCH_SKILL_ID } from "../versions/web-research-skills.js";

describe("v44", () => {
  const v43 = getSokoBotVersion("v43");
  const v44 = getSokoBotVersion("v44");

  it("is v43 plus the web research skill, opt-in beside the v42 default", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(SOKO_BOT_VERSIONS.at(-1)?.id).toBe("v44");
    expect(v44.skills).toEqual([...v43.skills, WEB_RESEARCH_SKILL_ID]);
    const behaviour = (version: typeof v43) => ({
      ...version,
      id: "",
      name: "",
      createdAt: "",
      summary: "",
      releaseNote: "",
      skills: [],
    });
    expect(behaviour(v44)).toEqual(behaviour(v43));
    expect(`${v44.name} ${v44.summary} ${v44.releaseNote}`).not.toMatch(/—|–/);
    for (const version of SOKO_BOT_VERSIONS)
      if (version.id !== "v44")
        expect(version.skills, version.id).not.toContain(WEB_RESEARCH_SKILL_ID);
  });

  it("passes version integrity and tells the bot to pay when the web fails", () => {
    const tools = applyVersionCapabilities(v44, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(v44, tools)).toEqual([]);
    const skill = getSokoBotSkillForVersion(WEB_RESEARCH_SKILL_ID, v44).content;
    expect(skill).toContain("**When the web fails, use x402.**");
    expect(skill).toContain("`call_x402_resource`");
    expect(skill).toContain("ask the owner before buying them");
    expect(skill).not.toMatch(/—|–/);
  });
});
