import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { SOKO_BOT_TOOL_INPUT_SCHEMAS } from "../tool-contracts.js";
import {
  CMO_PRODUCTION_PAUSE_SKILL,
  cmoPausesProduction,
} from "../versions/cmo-production-pause-skill.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  SOKO_BOT_VERSIONS,
} from "../versions/index.js";

describe("cmo-v44", () => {
  const cmoV43 = getSokoBotVersion("cmo-v43");
  const cmoV44 = getSokoBotVersion("cmo-v44");

  it("is cmo-v43 plus the pause skill, and no new hire starts on it yet", () => {
    expect(cmoV44.skills).toEqual([
      ...cmoV43.skills,
      CMO_PRODUCTION_PAUSE_SKILL,
    ]);
    expect(cmoV44.systemPrompt).toBe(cmoV43.systemPrompt);
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v42");
  });

  it("offers pause_production to cmo-v44 only", () => {
    expect(applyVersionCapabilities(cmoV44, SOKO_BOT_CAPABILITIES)).toContain(
      "pause_production",
    );
    expect(cmoPausesProduction(cmoV44)).toBe(true);
    for (const version of [cmoV43, ...SOKO_BOT_VERSIONS])
      expect(
        applyVersionCapabilities(version, SOKO_BOT_CAPABILITIES),
        version.id,
      ).not.toContain("pause_production");
  });

  it("tells Cuso to call the tool instead of promising a hold", () => {
    const { content } = getSokoBotSkillForVersion(
      CMO_PRODUCTION_PAUSE_SKILL,
      cmoV44,
    );
    expect(content).toContain("Saying you will hold is not enough");
    expect(content).toContain("Posts already scheduled still go out");
    expect(content).not.toMatch(/sokosumi/i);
    expect(content).not.toContain("—");
  });
});

describe("pause_production input", () => {
  it("takes pause, resume or status and nothing else", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.pause_production;
    for (const action of ["pause", "resume", "status"])
      expect(schema.safeParse({ action }).success, action).toBe(true);
    expect(schema.safeParse({ action: "cancel_posts" }).success).toBe(false);
    expect(schema.safeParse({ action: "pause", until: "x" }).success).toBe(
      false,
    );
  });
});
