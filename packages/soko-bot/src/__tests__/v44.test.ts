import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { splitDeferredCapabilities } from "../versions/deferred-tools.js";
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
    expect(SOKO_BOT_VERSIONS.indexOf(v44)).toBe(
      SOKO_BOT_VERSIONS.indexOf(v43) + 1,
    );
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
      if (version.id !== "v44" && version.id !== "v45")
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

  it("tells the bot how to load the deferred x402 tools and look for better ones", () => {
    // The x402 tools are deferred on v44: named directly, the bot cannot call
    // them without find_tool first.
    const { deferred } = splitDeferredCapabilities(
      v44,
      applyVersionCapabilities(v44, SOKO_BOT_CAPABILITIES),
    );
    expect(deferred).toEqual(
      expect.arrayContaining(["find_agents", "call_x402_resource"]),
    );
    const skill = getSokoBotSkillForVersion(WEB_RESEARCH_SKILL_ID, v44).content;
    expect(skill).toContain("load them first with find_tool");
    expect(skill).toContain("**Before you answer, look for a better tool.**");
  });
});
