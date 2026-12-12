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
import {
  SLACK_INBOX_SKILL_ID,
  sokoBotReadsSlack,
} from "../versions/slack-skills.js";
import { sokoBotReadsXDms } from "../versions/x-dms-skills.js";

describe("v43", () => {
  const v42 = getSokoBotVersion("v42");
  const v43 = getSokoBotVersion("v43");

  it("is v42 plus the Slack skill, opt-in beside the v42 default", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(SOKO_BOT_VERSIONS.map((v) => v.id)).toContain("v43");
    expect(v43.skills).toEqual([...v42.skills, SLACK_INBOX_SKILL_ID]);
    const behaviour = (version: typeof v42) => ({
      ...version,
      id: "",
      name: "",
      createdAt: "",
      summary: "",
      releaseNote: "",
      skills: [],
    });
    expect(behaviour(v43)).toEqual(behaviour(v42));
    expect(`${v43.name} ${v43.summary} ${v43.releaseNote}`).not.toMatch(/—|–/);
  });

  it("reads Slack and keeps reading X direct messages; no earlier version reads Slack", () => {
    expect(sokoBotReadsSlack(v43.skills)).toBe(true);
    expect(sokoBotReadsXDms(v43.skills)).toBe(true);
    for (const version of SOKO_BOT_VERSIONS)
      if (version.id !== "v43" && version.id !== "v44" && version.id !== "v45")
        expect(sokoBotReadsSlack(version.skills), version.id).toBe(false);
  });

  it("passes version integrity and tells the bot how to mark Slack read", () => {
    const tools = applyVersionCapabilities(v43, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(v43, tools)).toEqual([]);
    const skill = getSokoBotSkillForVersion(SLACK_INBOX_SKILL_ID, v43).content;
    expect(skill).toContain("`update_emails` with provider `slack`");
    expect(skill).toContain("Never use `run_integration_tool`");
  });
});
