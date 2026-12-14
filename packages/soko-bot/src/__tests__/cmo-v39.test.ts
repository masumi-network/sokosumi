import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { cmoRevisedWritingSkills } from "../versions/cmo-v20-skills.js";
import {
  CMO_DAILY_WATCH_V32_SKILL,
  cmoUsesEditorialCraft,
} from "../versions/cmo-v32-skills.js";
import {
  CMO_COMMENT_REPLIES_V39,
  CMO_COMMENT_REPLIES_V39_SKILL,
  CMO_DAILY_WATCH_V39,
  CMO_DAILY_WATCH_V39_SKILL,
  cmoUsesDailySignals,
} from "../versions/cmo-v39-skills.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  composeSystemPrompt,
  composeTurnPreamble,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
} from "../versions/index.js";
import { WRITING_SKILLS } from "../writing-skills/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

const shared = { name: "Cuso", ownerName: null, shared: true };
const CUSO_FORBIDDEN_WORDS =
  /Sokosumi|Soko Bot|Project Social|Newsletter UI|Ads page|Content Studio|\bDrive\b|preview_result/;

describe("cmo-v39", () => {
  const cmoV38 = getSokoBotVersion("cmo-v38");
  const cmoV39 = getSokoBotVersion("cmo-v39");

  it("registers cmo-v39 as opt-in candidate with dailySignals enabled while keeping cmo-v38 as default and frozen", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v38");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v39");
    expect(cmoV39.id).toBe("cmo-v39");
    expect(cmoV39.profile).toBe("cmo");
    expect(cmoV39.texts).toBe("cmo");
    expect(cmoV39.dailySignals).toBe(true);
    expect(cmoV38.dailySignals).toBeUndefined();
    expect(cmoUsesDailySignals(cmoV39)).toBe(true);
    expect(cmoUsesDailySignals(cmoV39.skills)).toBe(true);
    expect(cmoUsesDailySignals(cmoV38)).toBe(false);
    expect(cmoUsesDailySignals(cmoV38.skills)).toBe(false);

    expect(cmoV39.editorialCraft).toBe(true);
    expect(cmoV39.editorialSocialV38).toBe(true);
    expect(cmoUsesEditorialCraft(cmoV39)).toBe(true);
    expect(cmoV39.skills).toContain(CMO_DAILY_WATCH_V39_SKILL);
    expect(cmoV39.skills).toContain(CMO_COMMENT_REPLIES_V39_SKILL);
    expect(cmoV39.skills).not.toContain(CMO_DAILY_WATCH_V32_SKILL);
    expect(cmoV38.skills).toContain(CMO_DAILY_WATCH_V32_SKILL);
    expect(cmoV38.skills).not.toContain(CMO_DAILY_WATCH_V39_SKILL);
    expect(cmoV38.skills).not.toContain(CMO_COMMENT_REPLIES_V39_SKILL);

    // Retains cmo-v32+ revised writing skills even when queried by skills array.
    const v39Writing = cmoRevisedWritingSkills(cmoV39.skills, WRITING_SKILLS);
    expect(v39Writing.find((s) => s.id === "x")?.content).toContain(
      "No forced reply-link tax",
    );

    for (const line of [
      cmoV39.name,
      cmoV39.summary,
      cmoV39.releaseNote,
      ...(cmoV39.whatsNew ?? []),
    ]) {
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
      expect(line, line).not.toMatch(CUSO_FORBIDDEN_WORDS);
    }
    for (const line of cmoV39.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
    }
  });

  it("passes version integrity checks and enforces CMO + daily-watch-v39 skill for dailySignals", () => {
    const v39Tools = applyVersionCapabilities(cmoV39, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(cmoV39, v39Tools)).toEqual([]);

    const personal = getSokoBotVersion("v36");
    expect(
      versionIntegrityProblems(
        { ...personal, dailySignals: true },
        applyVersionCapabilities(personal, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain("dailySignals is only supported on CMO versions");

    expect(
      versionIntegrityProblems(
        { ...cmoV38, dailySignals: true },
        applyVersionCapabilities(cmoV38, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain(`dailySignals requires "${CMO_DAILY_WATCH_V39_SKILL}" skill`);
  });

  it("stays cache-invariant, preloads daily-watch-v39 on daily turns, and states breakout + ad alert rules cleanly", () => {
    const promptChat = composeSystemPrompt(cmoV39, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const promptDaily = composeSystemPrompt(cmoV39, shared, {
      clientTurnId: "cmo:daily:1",
      occasions: ["daily"],
    });
    expect(promptChat).toBe(promptDaily);
    expect(promptChat).toContain(CMO_DAILY_WATCH_V39_SKILL);
    expect(promptChat).toContain(CMO_COMMENT_REPLIES_V39_SKILL);

    const chatPreamble = composeTurnPreamble(cmoV39, shared, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    const dailyPreamble = composeTurnPreamble(cmoV39, shared, {
      clientTurnId: "cmo:daily:1",
      occasions: ["daily"],
    });
    expect(chatPreamble).not.toContain(CMO_DAILY_WATCH_V39.content.trim());
    expect(dailyPreamble).toContain(CMO_DAILY_WATCH_V39.content.trim());
    expect(chatPreamble).not.toContain(CMO_COMMENT_REPLIES_V39.content.trim());
    expect(dailyPreamble).toContain(CMO_COMMENT_REPLIES_V39.content.trim());

    const dailySkill = getSokoBotSkillForVersion(
      CMO_DAILY_WATCH_V39_SKILL,
      cmoV39,
    );
    expect(dailySkill.content).toContain("## 24h-72h Breakout Winners");
    expect(dailySkill.content).toContain("## Ad-Spend & CPC Alerts");
    expect(dailySkill.content).toContain('override "Nothing to add"');
    expect(dailySkill.content).toContain("Results -> Ads");
    expect(dailySkill.content).toContain("1/day reactive cap");
    expect(dailySkill.content).toContain("Never** mutate, pause");
    expect(dailySkill.content).toContain(CMO_COMMENT_REPLIES_V39_SKILL);
    expect(dailySkill.content).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(dailySkill.content).not.toMatch(CUSO_FORBIDDEN_WORDS);

    const commentsSkill = getSokoBotSkillForVersion(
      CMO_COMMENT_REPLIES_V39_SKILL,
      cmoV39,
    );
    expect(commentsSkill.content).toContain('action: "skip"');
    expect(commentsSkill.content).toContain("follow-me");
    expect(commentsSkill.content).toContain("Zero em dashes or en dashes");
    expect(commentsSkill.content).toContain("Zero sycophantic filler openers");
    expect(commentsSkill.content).toContain("Never parrot or summarize");
    expect(commentsSkill.content).toContain("under 140 characters");
    expect(commentsSkill.content).not.toMatch(
      /[\u2014\u2013\u2728\u2726\u2727]/,
    );
    expect(commentsSkill.content).not.toMatch(CUSO_FORBIDDEN_WORDS);
  });
});
