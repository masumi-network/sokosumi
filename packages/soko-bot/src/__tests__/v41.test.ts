import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { splitDeferredCapabilities } from "../versions/deferred-tools.js";
import {
  applyVersionCapabilities,
  BUILD_ON_RESULT_RULE,
  composeSystemPrompt,
  DECLINE_OPTIONS_RULE,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  OWNER_CLOSEOUT_HYGIENE_RULE,
  SOKO_BOT_VERSIONS,
} from "../versions/index.js";
import { versionIntegrityProblems } from "../versions/integrity.js";

describe("v41", () => {
  const v40 = getSokoBotVersion("v40");
  const v41 = getSokoBotVersion("v41");

  it("extends v40 cleanly as an opt-in candidate without claiming the v42 default", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(SOKO_BOT_VERSIONS.some((version) => version.id === "v41")).toBe(
      true,
    );
    expect(v41.id).toBe("v41");
    expect(v41.createdAt).toBe("2026-12-01");
    expect(v41.model).toBe(v40.model);
    expect(v41.strongModel).toBe("openai/gpt-6.2-sol");
    expect(v41.strongOwnerChat).toBe(true);
    expect(v41.deferredTools).toBe(true);
    expect(v41.parallelReads).toBe(true);
    expect(v41.autoResultCards).toBe(true);
    expect(v41.completionDecider).toBe(true);
    expect(v41.strongOwnerFollowUps).toBe(true);
    expect(v41.selectiveOwnerWakes).toBe(true);
    expect(v41.wakeModel).toBe("openai/gpt-6.1-terra");
    expect(v41.ownerCloseoutHygiene).toBe(true);
    expect(v41.declineOptions).toBe(true);
    expect(v41.buildOnResult).toBe(true);
    expect(v41.typedToolErrors).toBe(true);
    expect(v41.stallDetector).toBe(true);
    expect(v41.planLoop).toBeUndefined();
    expect(v41.skills).toEqual(v40.skills);
    expect(v41.systemPrompt).toBe(v40.systemPrompt);
    expect(v41.name).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(v41.summary).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(v41.releaseNote).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
  });

  it("passes version integrity and composes a cache-invariant prompt with handoff rules", () => {
    const tools = applyVersionCapabilities(v41, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(v41, tools)).toEqual([]);
    const { core, deferred } = splitDeferredCapabilities(v41, tools);
    expect(core.length).toBeGreaterThan(0);
    expect(deferred.length).toBeGreaterThan(100);

    const promptA = composeSystemPrompt(
      v41,
      { name: "Nova", ownerName: "Alex" },
      { clientTurnId: null, occasions: ["MANAGE_WORK"] },
    );
    const promptB = composeSystemPrompt(
      v41,
      { name: "Ada", ownerName: null, shared: true },
      { clientTurnId: "event:1", occasions: ["DELEGATE_TASK"] },
    );
    expect(promptA).toBe(promptB);
    expect(promptA).toContain(DECLINE_OPTIONS_RULE);
    expect(promptA).toContain(BUILD_ON_RESULT_RULE);
    expect(promptA).toContain(OWNER_CLOSEOUT_HYGIENE_RULE);
  });
});
