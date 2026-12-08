import { cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import { cmoUsesTrendWatchlistChat } from "../trends.js";
import { splitDeferredCapabilities } from "../versions/deferred-tools.js";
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

describe("cmo-v31", () => {
  const cmoV30 = getSokoBotVersion("cmo-v30");
  const cmoV31 = getSokoBotVersion("cmo-v31");

  it("keeps cmo-v31 intact and frozen after cmo-v32 and cmo-v33 follow it as the CMO hire default", () => {
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
    expect(CMO_SOKO_BOT_VERSION_ID).toBe("cmo-v33");
    expect(CMO_SOKO_BOT_VERSION_IDS).toContain("cmo-v31");
    expect(cmoV31.id).toBe("cmo-v31");
    expect(cmoV31.profile).toBe("cmo");
    expect(cmoV31.texts).toBe("cmo");
    expect(cmoV31.trendWatchlistChat).toBe(true);
    expect(cmoUsesTrendWatchlistChat(cmoV31)).toBe(true);
    expect(cmoUsesTrendWatchlistChat(cmoV30)).toBe(false);
    expect(cmoV31.skills).toEqual([
      ...cmoV30.skills,
      "cmo-trend-watchlist",
      "cmo-meta-ads",
    ]);
    expect(cmoV31.name).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV31.summary).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV31.releaseNote).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    expect(cmoV31.whatsNew).toHaveLength(3);
    for (const line of cmoV31.whatsNew ?? []) {
      expect(cmoJargonIn(line), line).toEqual([]);
      expect(line.length, line).toBeLessThanOrEqual(100);
      expect(line, line).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    }
  });

  it("exposes manage_trend_watchlist and new skills only on cmo-v31, passes integrity, and stays cache-invariant", () => {
    const v30Tools = applyVersionCapabilities(cmoV30, SOKO_BOT_CAPABILITIES);
    const v31Tools = applyVersionCapabilities(cmoV31, SOKO_BOT_CAPABILITIES);
    expect(v30Tools).not.toContain("manage_trend_watchlist");
    expect(v31Tools).toContain("manage_trend_watchlist");
    expect(versionIntegrityProblems(cmoV31, v31Tools)).toEqual([]);

    const { core, deferred } = splitDeferredCapabilities(cmoV31, v31Tools);
    expect(core.length).toBeGreaterThan(0);
    expect(core.length).toBeLessThanOrEqual(30);
    expect(deferred.length).toBeGreaterThan(0);

    const promptA = composeSystemPrompt(
      cmoV31,
      { name: "Cuso", ownerName: "Sam" },
      { clientTurnId: null, occasions: ["chat"] },
    );
    const promptB = composeSystemPrompt(
      cmoV31,
      { name: "Cuso", ownerName: null, shared: true },
      { clientTurnId: "cmo:production:1", occasions: ["production"] },
    );
    expect(promptA).toBe(promptB);
    expect(promptA).toContain("cmo-trend-watchlist");
    expect(promptA).toContain("cmo-meta-ads");

    expect(getSokoBotSkillForVersion("cmo-meta-ads", cmoV31).content).toContain(
      "paused campaign shell in Meta",
    );
    expect(
      getSokoBotSkillForVersion("cmo-trend-watchlist", cmoV31).content,
    ).toContain("manage_trend_watchlist");
  });
});
