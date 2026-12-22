import { describe, expect, it } from "vitest";
import {
  getSokoBotSkillForVersion,
  getSokoBotVersion,
} from "../versions/index.js";

describe("Cuso's opt-in video editor", () => {
  it("routes remakes through the launch skill while preserving older versions", () => {
    const candidate = getSokoBotVersion("cmo-v46");
    const previous = getSokoBotVersion("cmo-v43");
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
