import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import {
  SOKO_BOT_CORE_CAPABILITIES,
  splitDeferredCapabilities,
} from "../versions/deferred-tools.js";
import {
  applyVersionCapabilities,
  composeSystemPrompt,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  PARALLEL_READS_GUIDANCE,
  SOKO_BOT_VERSIONS,
  sokoBotToolDescription,
  versionShowsResultCards,
} from "../versions/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

describe("v40", () => {
  const v34 = getSokoBotVersion("v34");
  const v39 = getSokoBotVersion("v39");
  const v40 = getSokoBotVersion("v40");

  it("extends v39 with GPT-6.2 Sol owner chat and lean execution flags", () => {
    expect(SOKO_BOT_VERSIONS.some((version) => version.id === "v40")).toBe(
      true,
    );
    expect(v40.id).toBe("v40");
    expect(v40.createdAt).toBe("2026-11-30");
    expect(v40.model).toBe(v39.model);
    expect(v40.strongModel).toBe("openai/gpt-6.2-sol");
    expect(v40.strongOwnerChat).toBe(true);
    expect(v40.skillsOnDemand).toBe(true);
    expect(v40.deferredTools).toBe(true);
    expect(v40.parallelReads).toBe(true);
    expect(v40.autoResultCards).toBe(true);
    expect(v40.completionDecider).toBe(true);
    expect(v40.messaging).toBe("send_message");
    expect(v40.skills).toEqual(v39.skills);
    expect(v40.systemPrompt).toBe(v39.systemPrompt);
    expect(v40.name).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(v40.summary).not.toMatch(/[\u2728\u2726\u2727]/);
    expect(v40.releaseNote).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
  });

  it("passes version integrity, composes deferred tools and auto result cards, and keeps a byte-stable prompt", () => {
    const tools = applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(v40, tools)).toEqual([]);
    expect(versionShowsResultCards(v40)).toBe(true);

    const { core, deferred } = splitDeferredCapabilities(v40, tools);
    expect(core.length).toBeGreaterThan(0);
    expect(core.length).toBeLessThanOrEqual(SOKO_BOT_CORE_CAPABILITIES.length);
    expect(deferred.length).toBeGreaterThan(100);
    expect(core).toEqual(
      expect.arrayContaining([
        "read_skill",
        "read_context",
        "send_message",
        "preview_result",
      ]),
    );

    expect(
      getSokoBotSkillForVersion("result-cards-send-message", v40).content,
    ).toContain("Core attaches result cards automatically");
    expect(sokoBotToolDescription("preview_result", v40)).toContain(
      "Use send_message resultReferences",
    );

    const promptA = composeSystemPrompt(
      v40,
      { name: "Nova", ownerName: "Alex" },
      { clientTurnId: null, occasions: ["MANAGE_WORK"] },
    );
    const promptB = composeSystemPrompt(
      v40,
      { name: "Ada", ownerName: null, shared: true },
      { clientTurnId: "chat:2", occasions: ["DELEGATE_TASK"] },
    );
    expect(promptA).toBe(promptB);
    expect(promptA).toContain(PARALLEL_READS_GUIDANCE);
  });

  it("keeps v40 historical while advancing default to v42 and keeping all frozen Soko Bot versions untouched", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(v34.strongModel).toBe("openai/gpt-6.1-terra");
    for (const version of SOKO_BOT_VERSIONS) {
      if (
        ["v40", "v41", "v42", "v43", "v44", "v45", "v46"].includes(version.id)
      )
        continue;
      expect(version.strongOwnerChat, version.id).toBeUndefined();
      expect(version.deferredTools, version.id).toBeUndefined();
      expect(version.parallelReads, version.id).toBeUndefined();
      expect(version.autoResultCards, version.id).toBeUndefined();
      expect(version.completionDecider, version.id).toBeUndefined();
    }
  });
});
