import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE } from "../cmo-gtm.js";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { cmoWritingSkills } from "../versions/cmo-playbooks-skill.js";
import { splitDeferredCapabilities } from "../versions/deferred-tools.js";
import {
  BUILD_ON_RESULT_RULE,
  CMO_SOKO_BOT_VERSION_ID,
  CMO_SOKO_BOT_VERSION_IDS,
  composeSystemPrompt,
  composeTurnPreamble,
  DECLINE_OPTIONS_RULE,
  getSokoBotSkillForVersion,
  getSokoBotVersion,
  OWNER_CLOSEOUT_HYGIENE_RULE,
  sokoBotToolDescription,
} from "../versions/index.js";
import { versionIntegrityProblems } from "../versions/integrity.js";

describe("cmo-v30", () => {
  const cmoV29 = getSokoBotVersion("cmo-v29");
  const cmoV30 = getSokoBotVersion("cmo-v30");

  it("extends cmo-v29 cleanly as an opt-in candidate without changing the cmo-v29 hire default", () => {
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v29");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v30");
    expect(cmoV30.id).toBe("cmo-v30");
    expect(cmoV30.profile).toBe("cmo");
    expect(cmoV30.texts).toBe("cmo");
    expect(cmoV30.createdAt).toBe("2026-12-01");
    expect(cmoV30.model).toBe(cmoV29.model);
    expect(cmoV30.strongModel).toBe("openai/gpt-6.2-sol");
    expect(cmoV30.strongOwnerChat).toBe(true);
    expect(cmoV30.strongPostWriter).toBe(true);
    expect(cmoV30.strongOwnerFollowUps).toBe(true);
    expect(cmoV30.selectiveOwnerWakes).toBe(true);
    expect(cmoV30.wakeModel).toBe("openai/gpt-6.1-terra");
    expect(cmoV30.typedToolErrors).toBe(true);
    expect(cmoV30.stallDetector).toBe(true);
    expect(cmoV30.gtmChannelWeighting).toBe(true);
    expect(cmoV30.weeklyMetricsAdaptation).toBe(true);
    expect(cmoV30.trendRadar).toBe(true);
    expect(cmoV30.launchVideoStorytelling).toBe(true);
    expect(cmoV30.marketingCouncil).toBe(true);
    expect(cmoV30.planLoop).toBeUndefined();
    expect(cmoV30.declineOptions).toBeUndefined();
    expect(cmoV30.buildOnResult).toBeUndefined();
    expect(cmoV30.ownerCloseoutHygiene).toBeUndefined();
    expect(cmoV30.skills).toEqual(cmoV29.skills);
    expect(cmoV30.systemPrompt).toBe(cmoV29.systemPrompt);
    expect(cmoV30.name).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV30.summary).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV30.releaseNote).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV30.whatsNew).toHaveLength(3);
    for (const line of cmoV30.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    }
  });

  it("passes version integrity, enables all five CMO playbooks/capabilities, and stays prompt cache-invariant", () => {
    const tools = applyVersionCapabilitiesShim();
    expect(versionIntegrityProblems(cmoV30, tools)).toEqual([]);
    const { core, deferred } = splitDeferredCapabilities(cmoV30, tools);
    expect(core.length).toBeGreaterThan(0);
    expect(core.length).toBeLessThanOrEqual(30);
    expect(deferred.length).toBeGreaterThan(0);
    expect(tools).toContain("read_trend_breakouts");

    const promptA = composeSystemPrompt(
      cmoV30,
      { name: "Cuso", ownerName: "Sam" },
      { clientTurnId: null, occasions: ["chat"] },
    );
    const promptB = composeSystemPrompt(
      cmoV30,
      { name: "Cuso", shared: true } as never,
      { clientTurnId: "cmo:production:1", occasions: ["production"] },
    );
    expect(promptA).toBe(promptB);
    expect(promptA).toContain(CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE);
    expect(promptA).toContain("do NOT load when write_strategy");
    expect(promptA).not.toContain(DECLINE_OPTIONS_RULE);
    expect(promptA).not.toContain(BUILD_ON_RESULT_RULE);
    expect(promptA).not.toContain(OWNER_CLOSEOUT_HYGIENE_RULE);

    const writingIds = cmoWritingSkills(cmoV30.skills, {
      gtmChannelWeighting: true,
      weeklyMetricsAdaptation: true,
      trendRadar: true,
      launchVideoStorytelling: true,
      marketingCouncil: true,
    }).map((skill) => skill.id);
    expect(writingIds).toEqual(
      expect.arrayContaining([
        "gtm-channel-fit",
        "weekly-adaptation",
        "trend-adaptation",
        "viral-storytelling",
        "marketing-council",
      ]),
    );
    expect(
      getSokoBotSkillForVersion("cmo-launch-video", cmoV30).content,
    ).toContain("STOP -> STAY -> FEEL -> FINISH -> SEND");
    expect(sokoBotToolDescription("read_skill", cmoV30)).toContain(
      "pass advisors",
    );
    expect(
      composeTurnPreamble(cmoV30, undefined, {
        clientTurnId: "cmo-weekly:1",
        occasions: ["weekly"],
      }),
    ).toContain("# Weekly adaptation");
  });
});

import { applyVersionCapabilities } from "../versions/index.js";

function applyVersionCapabilitiesShim() {
  return applyVersionCapabilities(
    getSokoBotVersion("cmo-v30"),
    SOKO_BOT_CAPABILITIES,
  );
}
