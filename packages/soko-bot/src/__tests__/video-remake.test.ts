import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
} from "../versions/index.js";

describe("Cuso's opt-in video editor", () => {
  it("keeps the production pause available without changing the default version", () => {
    const candidate = getSokoBotVersion("cmo-v46");
    const base = getSokoBotVersion("cmo-v44");
    expect(candidate.skills).toEqual(base.skills);
    expect(
      applyVersionCapabilities(candidate, SOKO_BOT_CAPABILITIES),
    ).toContain("pause_production");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v42");
  });

  it("routes remakes through the launch skill while preserving older versions", () => {
    const candidate = getSokoBotVersion("cmo-v46");
    const previous = getSokoBotVersion("cmo-v44");
    expect(candidate.systemPrompt).toContain("cmo-launch-video");
    expect(candidate.systemPrompt).toContain("Post to TikTok");
    expect(candidate.systemPrompt).toContain("consent for every video");
    expect(candidate.systemPrompt).toContain("Calendar changes are planning");
    expect(candidate.systemPrompt).toContain("150 to 400 characters");
    const skill = getSokoBotSkillForVersion("cmo-launch-video", candidate);
    for (const step of [
      "remake find launch",
      "remake find hype",
      "remake plan",
      "remake check",
      "remake render",
      "reference.json",
      "edit.json",
      "workspace_import_file",
      "upload_file",
    ])
      expect(skill.content).toContain(step);
    expect(getSokoBotSkillForVersion(skill.id, previous).content).not.toContain(
      "remake plan",
    );
  });
});
