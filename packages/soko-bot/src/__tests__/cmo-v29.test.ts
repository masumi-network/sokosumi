import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { CMO_CHAT_GUIDANCE } from "../cmo-texts.js";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  CMO_APPLY_CHANGES_SKILL,
  cmoAppliesChanges,
} from "../versions/cmo-apply-changes-skill.js";
import { CMO_READ_LINKS_SKILL } from "../versions/cmo-read-links-skill.js";
import { splitDeferredCapabilities } from "../versions/deferred-tools.js";
import {
  applyVersionCapabilities,
  CMO_SOKO_BOT_VERSION_IDS,
  cmoSelfContainedChatReply,
  composeSystemPrompt,
  composeTurnPreamble,
  getSokoBotSkill,
  getSokoBotVersion,
  PARALLEL_READS_GUIDANCE,
  SOKO_BOT_PRODUCT_VERSIONS,
  sokoBotAllowsTaintedOwnerPostOps,
  versionShowsResultCards,
} from "../versions/index.js";
import { SKILL_INDEX } from "../versions/skill-index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

describe("cmo-v29", () => {
  const cmoV23 = getSokoBotVersion("cmo-v23");
  const cmoV26 = getSokoBotVersion("cmo-v26");
  const cmoV29 = getSokoBotVersion("cmo-v29");

  it("extends cmo-v26 with mid-month changes, link reading, GPT-6.2 Sol chat and writing, and lean execution flags", () => {
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v29");
    expect(cmoV29.id).toBe("cmo-v29");
    expect(cmoV29.profile).toBe("cmo");
    expect(cmoV29.texts).toBe("cmo");
    expect(cmoV29.createdAt).toBe("2026-11-30");
    expect(cmoV29.model).toBe(cmoV26.model);
    expect(cmoV29.strongModel).toBe("openai/gpt-6.2-sol");
    expect(cmoV29.strongOwnerChat).toBe(true);
    expect(cmoV29.strongPostWriter).toBe(true);
    expect(cmoV29.cmoRouting).toBe(true);
    expect(cmoV29.taintedOwnerPostOps).toBe(true);
    expect(cmoV29.cmoChatGuidance).toBe(true);
    expect(cmoV29.skillsOnDemand).toBe(true);
    expect(cmoV29.deferredTools).toBe(true);
    expect(cmoV29.parallelReads).toBe(true);
    expect(cmoV29.autoResultCards).toBeUndefined();
    expect(cmoV29.completionDecider).toBe(true);
    expect(cmoV29.skills).toEqual([
      ...cmoV26.skills,
      CMO_APPLY_CHANGES_SKILL,
      CMO_READ_LINKS_SKILL,
    ]);
    expect(cmoAppliesChanges(cmoV29.skills)).toBe(true);
    expect(cmoSelfContainedChatReply(cmoV29)).toBe(true);
    expect(sokoBotAllowsTaintedOwnerPostOps(cmoV29)).toBe(true);
    expect(versionShowsResultCards(cmoV29)).toBe(false);

    expect(cmoV29.name).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV29.summary).not.toMatch(/[\u2728\u2726\u2727]/);
    expect(cmoV29.releaseNote).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV29.whatsNew).toHaveLength(3);
    for (const line of cmoV29.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    }
  });

  it("indexes and preloads mid-month change and link-reading skills on chat turns only", () => {
    expect(SKILL_INDEX[CMO_APPLY_CHANGES_SKILL]?.useWhen).toBeTruthy();
    expect(SKILL_INDEX[CMO_READ_LINKS_SKILL]?.useWhen).toBeTruthy();

    const applySkill = getSokoBotSkill(CMO_APPLY_CHANGES_SKILL).content.trim();
    const readLinksSkill = getSokoBotSkill(CMO_READ_LINKS_SKILL).content.trim();
    const prompt = composeSystemPrompt(cmoV29);
    expect(prompt).toContain(PARALLEL_READS_GUIDANCE);
    expect(prompt).toContain(CMO_CHAT_GUIDANCE);
    expect(prompt).not.toContain(applySkill);
    expect(prompt).not.toContain(readLinksSkill);

    const chatPreamble = composeTurnPreamble(cmoV29, undefined, {
      clientTurnId: null,
      occasions: ["chat"],
    });
    expect(chatPreamble).toContain(applySkill);
    expect(chatPreamble).toContain(readLinksSkill);

    for (const automated of ["production", "strategy", "daily", "event"]) {
      const preamble = composeTurnPreamble(cmoV29, undefined, {
        clientTurnId: null,
        occasions: [automated],
      });
      expect(preamble, automated).not.toContain(applySkill);
      expect(preamble, automated).not.toContain(readLinksSkill);
    }
  });

  it("passes version integrity, splits deferred tools cleanly, and keeps a byte-stable system prompt", () => {
    const tools = applyVersionCapabilities(cmoV29, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(cmoV29, tools)).toEqual([]);

    const { core, deferred } = splitDeferredCapabilities(cmoV29, tools);
    expect(core.length).toBeGreaterThan(0);
    expect(core.length).toBeLessThanOrEqual(30);
    expect(deferred.length).toBeGreaterThan(0);
    expect(core).toEqual(
      expect.arrayContaining([
        "read_skill",
        "write_strategy",
        "write_month_pieces",
        "web_fetch",
      ]),
    );
    expect(deferred).toEqual(
      expect.arrayContaining(["save_strategy", "save_brand_brain"]),
    );

    const promptA = composeSystemPrompt(
      cmoV29,
      { name: "Cuso", ownerName: "Sam" },
      { clientTurnId: null, occasions: ["chat"] },
    );
    const promptB = composeSystemPrompt(
      cmoV29,
      { name: "Cuso", ownerName: null, shared: true },
      { clientTurnId: "cmo:production:1", occasions: ["production"] },
    );
    expect(promptA).toBe(promptB);
  });

  it("keeps cmo-v29 and all older frozen Cuso versions untouched after cmo-v30 becomes the live hire default", () => {
    expect(cmoV29.id).toBe("cmo-v29");
    expect(cmoV23.id).toBe("cmo-v23");
    for (const version of SOKO_BOT_PRODUCT_VERSIONS) {
      if (
        version.id === "cmo-v29" ||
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
        version.id === "cmo-v46"
      )
        continue;
      expect(version.strongOwnerChat, version.id).toBeUndefined();
      expect(version.strongPostWriter, version.id).toBeUndefined();
      expect(version.cmoRouting, version.id).toBeUndefined();
      expect(version.taintedOwnerPostOps, version.id).toBeUndefined();
      expect(version.cmoChatGuidance, version.id).toBeUndefined();
      expect(version.deferredTools, version.id).toBeUndefined();
      expect(version.parallelReads, version.id).toBeUndefined();
      expect(version.autoResultCards, version.id).toBeUndefined();
      expect(version.completionDecider, version.id).toBeUndefined();
    }
  });
});
