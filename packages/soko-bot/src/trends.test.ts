import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  applyVersionCapabilities,
  CMO_PLAYBOOKS_SKILL,
  cmoUsesTrendRadar,
  getSokoBotVersion,
  isSokoBotCmoTrendCapability,
  listTrendWhatsNewInputSchema,
  MAX_PROJECT_TREND_SOURCES,
  readTrendAccountInputSchema,
  readTrendBreakoutsInputSchema,
  readTrendPostInputSchema,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_CMO_TREND_CAPABILITIES,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_TOOL_DESCRIPTIONS,
  SOKO_BOT_VERSIONS,
  searchTrendPatternsInputSchema,
  sokoBotToolDescription,
  sokoBotToolInputSchema,
  TREND_FORMAT_ARCHETYPES,
  TREND_HOOK_TYPES,
  TREND_PLATFORMS,
  TREND_STATUSES,
  trendFormatArchetypeSchema,
  trendHookTypeSchema,
  trendPatternExtractionSchema,
  trendPlatformSchema,
  trendStatusSchema,
  trendWatchlistInputSchema,
  versionIntegrityProblems,
} from "./index.js";
import {
  allContractSources,
  checkCardAndFieldReferences,
  checkUniversalRuleContracts,
  checkUnknownToolNames,
  checkVersionToolReferences,
  evaluateContractFindings,
} from "./versions/skill-contracts.js";

const ALL_VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];

describe("CMO Trend Radar contracts and opt-in flag", () => {
  it("defines all seven platforms, hook types, format archetypes, and statuses", () => {
    expect(TREND_PLATFORMS).toEqual([
      "tiktok",
      "instagram",
      "x",
      "linkedin",
      "youtube",
      "facebook",
      "meta_ads",
    ]);
    expect(MAX_PROJECT_TREND_SOURCES).toBe(15);
    for (const platform of TREND_PLATFORMS) {
      expect(trendPlatformSchema.parse(platform)).toBe(platform);
    }
    expect(trendPlatformSchema.safeParse("snapchat").success).toBe(false);

    expect(TREND_HOOK_TYPES.length).toBeGreaterThanOrEqual(10);
    for (const hookType of TREND_HOOK_TYPES) {
      expect(trendHookTypeSchema.parse(hookType)).toBe(hookType);
    }

    expect(TREND_FORMAT_ARCHETYPES.length).toBeGreaterThanOrEqual(10);
    for (const format of TREND_FORMAT_ARCHETYPES) {
      expect(trendFormatArchetypeSchema.parse(format)).toBe(format);
    }

    expect(TREND_STATUSES).toEqual(["rising", "steady", "emerging"]);
    for (const status of TREND_STATUSES) {
      expect(trendStatusSchema.parse(status)).toBe(status);
    }
  });

  it("validates trendPatternExtractionSchema strictly and rejects unknown keys", () => {
    const valid = trendPatternExtractionSchema.parse({
      patternTitle: "Contrarian workflow myth correction carousel",
      hookType: "contrarian_claim",
      formatArchetype: "carousel_breakdown",
      hookTemplate: "Stop doing [common workflow] until you fix [bottleneck].",
      structureSteps: [
        "Open with a bold claim challenging standard industry advice",
        "Show a concrete 3-step alternative workflow",
        "Close with a practical takeaway readers can save",
      ],
      visualMechanics:
        "High-contrast title slide followed by 5 numbered single-point cards",
      ctaMechanism:
        "Prompt readers to save the checklist for their next review",
      whyItWorked:
        "Clear contrarian framing paired with scannable steps encouraged saves and shares.",
      nicheTags: ["carousel", "contrarian", "how-to"],
      isNonRepeatableNoise: false,
    });
    expect(valid.patternTitle).toBe(
      "Contrarian workflow myth correction carousel",
    );
    expect(valid.hookType).toBe("contrarian_claim");
    expect(valid.isNonRepeatableNoise).toBe(false);

    expect(
      trendPatternExtractionSchema.safeParse({
        ...valid,
        extraField: "disallowed",
      }).success,
    ).toBe(false);

    expect(
      trendPatternExtractionSchema.safeParse({
        ...valid,
        structureSteps: [],
      }).success,
    ).toBe(false);
  });

  it("validates trend tool input schemas and enforces the 15-source watchlist cap", () => {
    expect(trendWatchlistInputSchema.parse({ action: "list" })).toEqual({
      action: "list",
    });

    const maxSources = Array.from(
      { length: MAX_PROJECT_TREND_SOURCES },
      (_, idx) => ({
        platform: "linkedin" as const,
        handle: `creator-${idx + 1}`,
        profileUrl: `https://example.com/creator-${idx + 1}`,
      }),
    );
    expect(
      trendWatchlistInputSchema.parse({ action: "add", sources: maxSources }),
    ).toHaveProperty("action", "add");

    expect(
      trendWatchlistInputSchema.safeParse({
        action: "add",
        sources: [
          ...maxSources,
          { platform: "linkedin", handle: "creator-16" },
        ],
      }).success,
    ).toBe(false);

    expect(
      trendWatchlistInputSchema.safeParse({
        action: "add",
        sources: [
          {
            platform: "tiktok",
            handle: "example",
            profileUrl: "javascript:alert(1)",
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      trendWatchlistInputSchema.safeParse({ action: "remove" }).success,
    ).toBe(false);
    expect(
      trendWatchlistInputSchema.parse({
        action: "remove",
        sourceId: "src-1",
      }),
    ).toEqual({ action: "remove", sourceId: "src-1" });
    expect(
      trendWatchlistInputSchema.parse({
        action: "remove",
        platform: "x",
        handle: "example_handle",
      }),
    ).toEqual({ action: "remove", platform: "x", handle: "example_handle" });

    expect(searchTrendPatternsInputSchema.parse({})).toEqual({
      days: 30,
      includeNoise: false,
      limit: 10,
    });
    expect(listTrendWhatsNewInputSchema.parse({})).toEqual({
      days: 14,
      includeWatchlist: true,
      includeNiche: true,
      limit: 10,
    });
    expect(readTrendAccountInputSchema.safeParse({}).success).toBe(false);
    expect(
      readTrendAccountInputSchema.parse({
        platform: "youtube",
        handle: "channel-one",
      }),
    ).toEqual({
      platform: "youtube",
      handle: "channel-one",
      recentLimit: 10,
    });
    expect(readTrendBreakoutsInputSchema.parse({})).toEqual({
      windowDays: 14,
      includeNichePeers: true,
      limit: 10,
    });
    const samplePostId = "01960000-0000-7000-8000-000000000001";
    expect(readTrendPostInputSchema.parse({ postId: samplePostId })).toEqual({
      postId: samplePostId,
      includeTranscript: true,
    });
    expect(
      readTrendPostInputSchema.safeParse({ postId: "not-a-uuid" }).success,
    ).toBe(false);

    // Every contract schema must serialize cleanly to JSON Schema for tool registration.
    for (const schema of [
      trendPatternExtractionSchema,
      trendWatchlistInputSchema,
      searchTrendPatternsInputSchema,
      listTrendWhatsNewInputSchema,
      readTrendAccountInputSchema,
      readTrendBreakoutsInputSchema,
      readTrendPostInputSchema,
    ]) {
      expect(z.toJSONSchema(schema, { unrepresentable: "any" })).toBeTypeOf(
        "object",
      );
    }
  });

  it("keeps trendRadar omitted on every frozen version (enabled only on cmo-v30) and enforces integrity rules", () => {
    for (const version of ALL_VERSIONS) {
      const enabled = version.id === "cmo-v30" || version.id === "cmo-v31";
      expect(version.trendRadar, version.id).toBe(enabled ? true : undefined);
      expect(cmoUsesTrendRadar(version), version.id).toBe(enabled);
    }

    const v40 = getSokoBotVersion("v40");
    const cmoV29 = getSokoBotVersion("cmo-v29");

    expect(cmoUsesTrendRadar({ ...v40, trendRadar: true })).toBe(false);
    expect(cmoUsesTrendRadar({ ...cmoV29, trendRadar: true })).toBe(true);

    // Non-CMO version cannot enable trendRadar.
    expect(
      versionIntegrityProblems(
        { ...v40, trendRadar: true },
        applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('trendRadar requires profile: "cmo"');

    // CMO version without cmo-playbooks cannot enable trendRadar.
    const cmoNoPlaybooks = {
      ...cmoV29,
      skills: cmoV29.skills.filter((skill) => skill !== CMO_PLAYBOOKS_SKILL),
      trendRadar: true as const,
    };
    expect(
      versionIntegrityProblems(
        cmoNoPlaybooks,
        applyVersionCapabilities(cmoNoPlaybooks, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('trendRadar requires "cmo-playbooks" skill');

    // Opted-in CMO version with cmo-playbooks passes all integrity checks.
    const optedIn = {
      ...cmoV29,
      trendRadar: true as const,
    };
    const optedInTools = applyVersionCapabilities(
      optedIn,
      SOKO_BOT_CAPABILITIES,
    );
    expect(versionIntegrityProblems(optedIn, optedInTools)).toEqual([]);

    // Trend capabilities are strictly opt-in: absent on v40 and cmo-v29, present only when trendRadar: true.
    expect(SOKO_BOT_CMO_TREND_CAPABILITIES).toEqual([
      "read_trend_breakouts",
      "read_trend_post",
    ]);
    for (const capability of SOKO_BOT_CMO_TREND_CAPABILITIES) {
      expect(isSokoBotCmoTrendCapability(capability)).toBe(true);
      expect(SOKO_BOT_TOOL_DESCRIPTIONS[capability]).toBeTruthy();
      expect(
        z.toJSONSchema(sokoBotToolInputSchema(capability), {
          unrepresentable: "any",
        }),
      ).toBeTypeOf("object");
      expect(
        applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES),
      ).not.toContain(capability);
      expect(
        applyVersionCapabilities(cmoV29, SOKO_BOT_CAPABILITIES),
      ).not.toContain(capability);
      expect(optedInTools).toContain(capability);
      expect(sokoBotToolDescription(capability, optedIn)).not.toMatch(
        /Sokosumi|Project Social/i,
      );
    }

    // Skill contracts stay clean when trendRadar is opted in.
    const sources = allContractSources([optedIn]);
    expect(checkUnknownToolNames(sources)).toEqual([]);
    expect(checkCardAndFieldReferences(sources)).toEqual([]);
    expect(
      evaluateContractFindings(checkVersionToolReferences([optedIn]))
        .unexpected,
    ).toEqual([]);
    expect(checkUniversalRuleContracts([optedIn])).toEqual([]);
  });
});
