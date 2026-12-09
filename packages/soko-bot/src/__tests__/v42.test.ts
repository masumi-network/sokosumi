import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { splitDeferredCapabilities } from "../versions/deferred-tools.js";
import {
  applyVersionCapabilities,
  BUILD_ON_RESULT_RULE,
  CMO_SOKO_BOT_VERSION_ID,
  composeSystemPrompt,
  DECLINE_OPTIONS_RULE,
  DECLINE_OPTIONS_V2_RULE,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  LEAN_CLOSEOUT_AND_GROUNDING_RULE,
  OWNER_CLOSEOUT_HYGIENE_RULE,
  SOKO_BOT_VERSIONS,
  sokoBotToolDescription,
} from "../versions/index.js";
import { versionIntegrityProblems } from "../versions/integrity.js";
import { SOCIAL_POSTING_ACCOUNT_SKILL } from "../versions/v39-skills.js";

describe("v42", () => {
  const v40 = getSokoBotVersion("v40");
  const v41 = getSokoBotVersion("v41");
  const v42 = getSokoBotVersion("v42");

  it("promotes v42 cleanly as DEFAULT_SOKO_BOT_VERSION_ID without mutating frozen versions", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v32");
    expect(SOKO_BOT_VERSIONS.at(-1)?.id).toBe("v42");
    expect(v42.id).toBe("v42");
    expect(v42.createdAt).toBe("2026-12-01");
    expect(v42.model).toBe(v40.model);
    expect(v42.strongModel).toBe("openai/gpt-6.2-sol");
    expect(v42.strongOwnerChat).toBe(true);
    expect(v42.deferredTools).toBe(true);
    expect(v42.parallelReads).toBe(true);
    expect(v42.autoResultCards).toBe(true);
    expect(v42.completionDecider).toBe(true);
    expect(v42.declineOptionsV2).toBe(true);
    expect(v42.buildOnResult).toBe(true);
    expect(v42.leanCloseoutAndGrounding).toBe(true);
    expect(v42.typedToolErrors).toBe(true);
    expect(v42.stallDetector).toBe(true);

    expect(v42.wakeModel).toBeUndefined();
    expect(v42.selectiveOwnerWakes).toBeUndefined();
    expect(v42.strongOwnerFollowUps).toBeUndefined();
    expect(v42.ownerCloseoutHygiene).toBeUndefined();
    expect(v42.declineOptions).toBeUndefined();
    expect(v42.planLoop).toBeUndefined();

    expect(v42.skills).toEqual(v40.skills);
    // v42 starts from a subject the owner names; v40 still asks which one.
    expect(v42.systemPrompt).not.toBe(v40.systemPrompt);
    expect(v42.systemPrompt).toContain("never which one they mean");
    expect(v40.systemPrompt).not.toContain("never which one they mean");
    expect(v42.name).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(v42.summary).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(v42.releaseNote).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(DECLINE_OPTIONS_V2_RULE).not.toMatch(
      /[\u2014\u2013\u2728\u2726\u2727]/,
    );
    expect(LEAN_CLOSEOUT_AND_GROUNDING_RULE).not.toMatch(
      /[\u2014\u2013\u2728\u2726\u2727]/,
    );
  });

  it("passes version integrity, composes a cache-invariant prompt, and isolates skill/tool upgrades to v42", () => {
    const tools = applyVersionCapabilities(v42, SOKO_BOT_CAPABILITIES);
    expect(versionIntegrityProblems(v42, tools)).toEqual([]);
    const { core, deferred } = splitDeferredCapabilities(v42, tools);
    expect(core.length).toBeGreaterThan(0);
    expect(deferred.length).toBeGreaterThan(100);

    const promptA = composeSystemPrompt(
      v42,
      { name: "Nova", ownerName: "Alex" },
      { clientTurnId: null, occasions: ["MANAGE_WORK"] },
    );
    const promptB = composeSystemPrompt(
      v42,
      { name: "Ada", ownerName: null, shared: true },
      { clientTurnId: "event:1", occasions: ["DELEGATE_TASK"] },
    );
    expect(promptA).toBe(promptB);
    expect(promptA).toContain(DECLINE_OPTIONS_V2_RULE);
    expect(promptA).toContain(BUILD_ON_RESULT_RULE);
    expect(promptA).toContain(LEAN_CLOSEOUT_AND_GROUNDING_RULE);
    expect(promptA).not.toContain(DECLINE_OPTIONS_RULE);
    expect(promptA).not.toContain(OWNER_CLOSEOUT_HYGIENE_RULE);

    const v40SocialSkill = getSokoBotSkillForVersion(
      SOCIAL_POSTING_ACCOUNT_SKILL,
      v40,
    ).content;
    const v41SocialSkill = getSokoBotSkillForVersion(
      SOCIAL_POSTING_ACCOUNT_SKILL,
      v41,
    ).content;
    const v42SocialSkill = getSokoBotSkillForVersion(
      SOCIAL_POSTING_ACCOUNT_SKILL,
      v42,
    ).content;
    expect(v40SocialSkill).toBe(v41SocialSkill);
    expect(v40SocialSkill).not.toContain(
      "never fire multiple create_social_post calls in parallel",
    );
    expect(v42SocialSkill).toContain(
      "more than one connected account fits the network",
    );
    expect(v42SocialSkill).toContain(
      "never fire multiple create_social_post calls in parallel",
    );
    expect(v42SocialSkill).toContain("offer to publish or schedule it");
    expect(LEAN_CLOSEOUT_AND_GROUNDING_RULE).toContain(
      "For an unpublished social post, also offer to publish or schedule it once they approve; for a newsletter draft, note that a person approves and sends it in the Newsletter UI.",
    );

    expect(sokoBotToolDescription("create_social_post", v42)).toContain(
      "offer to publish or schedule it once approved",
    );
    expect(sokoBotToolDescription("create_social_post", v40)).not.toContain(
      "offer to publish or schedule it once approved",
    );
    expect(sokoBotToolDescription("create_newsletter_issue", v42)).toContain(
      "where to review and approve the draft",
    );
    expect(
      sokoBotToolDescription("create_newsletter_issue", v40),
    ).not.toContain("where to review and approve the draft");
  });

  it("rejects conflicting declineOptions or closeout flags in versionIntegrityProblems", () => {
    const tools = applyVersionCapabilities(v42, SOKO_BOT_CAPABILITIES);
    expect(
      versionIntegrityProblems({ ...v42, declineOptions: true }, tools),
    ).toContain("declineOptions and declineOptionsV2 cannot both be set");
    expect(
      versionIntegrityProblems({ ...v42, ownerCloseoutHygiene: true }, tools),
    ).toContain(
      "ownerCloseoutHygiene and leanCloseoutAndGrounding cannot both be set",
    );

    const narrowTools = tools.filter(
      (tool) => tool !== "find_coworkers" && tool !== "create_schedule",
    );
    expect(versionIntegrityProblems(v42, narrowTools)).toEqual(
      expect.arrayContaining([
        "every turn: declineOptionsV2 names find_coworkers, not offered",
        "every turn: declineOptionsV2 names create_schedule, not offered",
      ]),
    );
  });
});
