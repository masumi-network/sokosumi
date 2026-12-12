import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { cmoRevisedWritingSkills } from "../versions/cmo-v20-skills.js";
import {
  CMO_DAILY_WATCH_V32_SKILL,
  CMO_EDITORIAL_PIECE_WRITING_GUIDE,
  cmoUsesEditorialCraft,
} from "../versions/cmo-v32-skills.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  composeSystemPrompt,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
} from "../versions/index.js";
import { versionIntegrityProblems } from "../versions/integrity.js";
import { WRITING_SKILLS } from "../writing-skills/index.js";

describe("cmo-v32", () => {
  const cmoV31 = getSokoBotVersion("cmo-v31");
  const cmoV32 = getSokoBotVersion("cmo-v32");

  it("keeps cmo-v32 intact and frozen with editorial craft and daily news watch after cmo-v35 becomes default", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v35");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v32");
    expect(cmoV32.id).toBe("cmo-v32");
    expect(cmoV32.profile).toBe("cmo");
    expect(cmoV32.texts).toBe("cmo");
    expect(cmoV32.editorialCraft).toBe(true);
    expect(cmoUsesEditorialCraft(cmoV32)).toBe(true);
    expect(cmoUsesEditorialCraft(cmoV31)).toBe(false);
    expect(cmoV32.skills).toContain(CMO_DAILY_WATCH_V32_SKILL);
    expect(cmoV32.skills).not.toContain("cmo-daily-watch");
    expect(cmoV31.skills).toContain("cmo-daily-watch");
    expect(cmoV31.skills).not.toContain(CMO_DAILY_WATCH_V32_SKILL);
    expect(cmoV32.name).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV32.summary).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV32.releaseNote).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV32.whatsNew).toHaveLength(3);
    for (const line of cmoV32.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    }
  });

  it("revises X, LinkedIn, and Brand Voice skills on cmo-v32 without mutating frozen cmo-v31", () => {
    const v31Skills = cmoRevisedWritingSkills(cmoV31.skills, WRITING_SKILLS);
    const v32Skills = cmoRevisedWritingSkills(cmoV32.skills, WRITING_SKILLS);

    expect(v31Skills.find((s) => s.id === "x")).toBeUndefined();
    const xV32 = v32Skills.find((s) => s.id === "x");
    expect(xV32?.content).toContain("No forced reply-link tax");
    expect(xV32?.content).not.toContain(
      "The guide we use with every client is in the reply.",
    );

    const liV32 = v32Skills.find((s) => s.id === "linkedin");
    expect(liV32?.content).toContain("300 to 1,300 characters");

    const bvV32 = v32Skills.find((s) => s.id === "brand-voice");
    expect(bvV32?.checklist.some((c) => c.rule.includes("news-reaction"))).toBe(
      true,
    );

    expect(CMO_EDITORIAL_PIECE_WRITING_GUIDE).not.toContain(
      "You are not the business",
    );
    expect(CMO_EDITORIAL_PIECE_WRITING_GUIDE).toContain(
      "NEVER assume the reader already saw the headline",
    );
    expect(CMO_EDITORIAL_PIECE_WRITING_GUIDE).toContain("NEWS:");
    expect(CMO_EDITORIAL_PIECE_WRITING_GUIDE).toContain("BREAKING:");
    expect(CMO_EDITORIAL_PIECE_WRITING_GUIDE).not.toMatch(
      /[\u2014\u2013\u2728\u2726\u2727]/,
    );
  });

  it("passes version integrity, stays cache-invariant, and preloads daily watch v32", () => {
    const v32Tools = applyVersionCapabilities(cmoV32, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(cmoV32, v32Tools)).toEqual([]);

    const promptA = composeSystemPrompt(
      cmoV32,
      { name: "Cuso", ownerName: "Sam" },
      { clientTurnId: null, occasions: ["chat"] },
    );
    const promptB = composeSystemPrompt(
      cmoV32,
      { name: "Cuso", ownerName: null, shared: true },
      { clientTurnId: "cmo:daily:1", occasions: ["daily"] },
    );
    expect(promptA).toBe(promptB);
    expect(promptA).toContain(CMO_DAILY_WATCH_V32_SKILL);

    const dailySkill = getSokoBotSkillForVersion(
      CMO_DAILY_WATCH_V32_SKILL,
      cmoV32,
    );
    expect(dailySkill.content).toContain("Today's Industry News & Shifts");
    expect(dailySkill.content).toContain(
      "Never assume readers already saw the news",
    );
    expect(dailySkill.content).toContain("news_share");
    expect(dailySkill.content).toContain("breaking_news");
    expect(dailySkill.content).toContain("NEWS:");
    expect(dailySkill.content).toContain("BREAKING:");
    expect(dailySkill.content).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
  });
});
