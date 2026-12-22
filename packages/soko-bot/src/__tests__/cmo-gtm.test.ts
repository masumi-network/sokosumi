import { CMO_CHANNELS, cmoJargonIn } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import {
  CMO_CHANNEL_TIERS,
  CMO_GTM_BRAND_BRAIN_GUIDANCE,
  CMO_GTM_CHANNEL_TIERS,
  CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE,
  CMO_GTM_MODELS,
  cmoGtmChannelTierFor,
  cmoGtmChannelTierGuidance,
  cmoGtmChannelTiers,
  cmoGtmStrategyGuidance,
  cmoUsesGtmChannelWeighting,
  normalizeCmoChannelKey,
  resolveCmoChannelTier,
} from "../cmo-gtm.js";
import {
  applyVersionCapabilities,
  availableWritingSkills,
  brandBrainSchema,
  CMO_PLAYBOOKS_SKILL,
  cmoWritingSkills,
  composeSystemPrompt,
  GTM_CHANNEL_FIT_WRITING_SKILL,
  getSokoBotVersion,
  marketingStrategyPlanSchema,
  renderWritingSkill,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  SOKO_BOT_VERSIONS,
  type SokoBotVersion,
  sokoBotToolInputSchema,
  WRITING_SKILLS,
} from "../index.js";
import { SKILL_INDEX } from "../versions/skill-index.js";
import { availableWritingSkillIds } from "../writing-skills/index.js";
import { versionIntegrityProblems } from "./support/integrity.js";

const ALL_VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];
const LIVE_SOCIAL_NETWORKS = Object.entries(CMO_CHANNELS)
  .filter(([, ch]) => ch.group === "social" && ch.status === "live")
  .map(([key]) => key);

describe("GTM-model channel weighting (opt-in)", () => {
  it("covers all 6 GTM archetypes and maps every live social network without drops or duplicates", () => {
    expect(LIVE_SOCIAL_NETWORKS).toEqual([
      "linkedin",
      "x",
      "facebook",
      "instagram",
      "youtube",
      "tiktok",
    ]);
    expect(CMO_GTM_MODELS).toEqual([
      "b2b_sales",
      "plg_saas",
      "devtool",
      "d2c_ecom",
      "local_service",
      "creator_media",
    ]);

    for (const model of CMO_GTM_MODELS) {
      const tiers = cmoGtmChannelTiers(model);
      expect(tiers.primary.length).toBeGreaterThan(0);
      expect(tiers.supporting.length).toBeGreaterThan(0);
      expect(tiers.syndicated.length).toBeGreaterThan(0);

      const all = [...tiers.primary, ...tiers.supporting, ...tiers.syndicated];
      expect(new Set(all).size, model).toBe(all.length);
      for (const network of LIVE_SOCIAL_NETWORKS) {
        expect(all, `${model} must include ${network}`).toContain(network);
      }
      expect(cmoJargonIn(tiers.writerGuidance), model).toEqual([]);
      expect(tiers.writerGuidance).not.toMatch(/[\u2014\u2013\u2728]/);
    }

    expect(cmoGtmChannelTierFor("devtool", "x")).toBe("primary");
    expect(cmoGtmChannelTierFor("devtool", "twitter")).toBe("primary");
    expect(cmoGtmChannelTierFor("devtool", "linkedin")).toBe("supporting");
    expect(cmoGtmChannelTierFor("devtool", "tiktok")).toBe("syndicated");
    expect(cmoGtmChannelTierFor("d2c_ecom", "instagram")).toBe("primary");
    expect(cmoGtmChannelTierFor("b2b_sales", "linkedin")).toBe("primary");
    expect(cmoGtmChannelTierFor("local_service", "facebook")).toBe("primary");
    expect(cmoGtmChannelTierFor("creator_media", "newsletter")).toBe("primary");
    expect(cmoGtmChannelTierFor("plg_saas", "unknown_network")).toBeNull();
  });

  it("resolves explicit primary/supporting/syndicated roles first and falls back to gtmModel defaults", () => {
    expect(
      resolveCmoChannelTier({
        role: "primary",
        channel: "tiktok",
        gtmModel: "devtool",
      }),
    ).toBe("primary");
    expect(
      resolveCmoChannelTier({
        role: "main",
        channel: "tiktok",
        gtmModel: "devtool",
      }),
    ).toBe("syndicated");
    expect(
      resolveCmoChannelTier({
        role: undefined,
        channel: "linkedin",
        gtmModel: "b2b_sales",
      }),
    ).toBe("primary");
    expect(
      resolveCmoChannelTier({
        role: "main",
        channel: "linkedin",
        gtmModel: null,
      }),
    ).toBeNull();
  });

  it("keeps brandBrainSchema and marketingStrategyPlanSchema 100% backward compatible", () => {
    const legacyBrain = brandBrainSchema.parse({
      summary: "Helps teams automate invoice reconciliation.",
      voice: { tone: "Direct", do: [], dont: [], examples: [] },
      audience: ["Finance managers"],
      products: ["InvoiceFlow"],
      competitors: [],
      channels: [],
    });
    expect(legacyBrain.gtmModel).toBeUndefined();
    expect(legacyBrain.salesMotion).toBeUndefined();
    expect(legacyBrain.priceTier).toBeUndefined();
    expect(legacyBrain.voice.neverSay).toBeUndefined();

    const classifiedBrain = brandBrainSchema.parse({
      summary: "Developer API for real-time webhook delivery.",
      voice: {
        tone: "Technical and concise",
        do: [],
        dont: [],
        examples: [],
        neverSay: ["Guaranteed uptime"],
      },
      audience: ["Backend engineers"],
      products: ["HookStream API"],
      competitors: [],
      channels: [],
      gtmModel: "devtool",
      salesMotion: "self_serve",
      priceTier: "mid",
    });
    expect(classifiedBrain.gtmModel).toBe("devtool");
    expect(classifiedBrain.salesMotion).toBe("self_serve");
    expect(classifiedBrain.priceTier).toBe("mid");
    expect(classifiedBrain.voice.neverSay).toEqual(["Guaranteed uptime"]);

    for (const role of [
      "main",
      "side",
      ...CMO_CHANNEL_TIERS,
      undefined,
    ] as const) {
      const parsed = marketingStrategyPlanSchema.parse({
        month: "2026-12",
        summary: "Full-coverage plan",
        goals: ["More sign-ups"],
        pillars: [{ name: "Product proof", share: 100 }],
        channels: [
          {
            channel: "linkedin",
            cadence: "1 a day",
            ...(role ? { role } : {}),
          },
        ],
        calendar: [],
      });
      expect(parsed.channels[0]?.role).toBe(role);
    }
  });

  it("registers gtm-channel-fit cleanly as an opt-in playbook with zero jargon, em-dashes, or sparkles", () => {
    const skill = WRITING_SKILLS.find((item) => item.id === "gtm-channel-fit");
    expect(skill).toBe(GTM_CHANNEL_FIT_WRITING_SKILL);
    expect(skill?.group).toBe("playbooks");
    expect(skill?.channels).toEqual([]);
    expect(skill?.optInFlag).toBe("gtmChannelWeighting");
    expect(SKILL_INDEX["gtm-channel-fit"]?.useWhen).toBeTruthy();

    const rendered = renderWritingSkill(GTM_CHANNEL_FIT_WRITING_SKILL);
    expect(cmoJargonIn(rendered)).toEqual([]);
    expect(rendered).not.toMatch(/[\u2014\u2013\u2728\u2726\u2727]/);
    for (const model of CMO_GTM_MODELS) {
      expect(rendered).toContain(model);
    }
    expect(rendered).toContain("full monthly volume");
    expect(rendered).toContain("alsoOn");
    expect(rendered).toContain("Never nag");

    expect(cmoJargonIn(CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE)).toEqual([]);
    expect(CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE).not.toMatch(
      /[\u2014\u2013\u2728\u2726\u2727]/,
    );
    expect(cmoJargonIn(CMO_GTM_BRAND_BRAIN_GUIDANCE)).toEqual([]);
    expect(CMO_GTM_BRAND_BRAIN_GUIDANCE).not.toMatch(
      /[\u2014\u2013\u2728\u2726\u2727]/,
    );
  });

  it("keeps gtmChannelWeighting off on every frozen version (enabled only on cmo-v30) and leaves cmo-v29 and v40 byte-identical", () => {
    for (const version of ALL_VERSIONS) {
      expect(version.gtmChannelWeighting, version.id).toBe(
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
          ? true
          : undefined,
      );
    }

    const cmoV29 = getSokoBotVersion("cmo-v29");
    expect(
      cmoWritingSkills(cmoV29.skills).map((skill) => skill.id),
    ).not.toContain("gtm-channel-fit");
    expect(
      cmoWritingSkills(cmoV29.skills, { gtmChannelWeighting: true }).map(
        (skill) => skill.id,
      ),
    ).toContain("gtm-channel-fit");

    const v29Prompt = composeSystemPrompt(cmoV29);
    expect(v29Prompt).not.toContain(CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE);
    expect(v29Prompt).not.toContain("gtm-channel-fit");

    const optedInCmo: SokoBotVersion = { ...cmoV29, gtmChannelWeighting: true };
    const optedInPrompt = composeSystemPrompt(optedInCmo);
    expect(optedInPrompt).toContain(CMO_GTM_CHANNEL_WEIGHTING_GUIDANCE);
    expect(
      versionIntegrityProblems(
        optedInCmo,
        applyVersionCapabilities(optedInCmo, SOKO_BOT_CAPABILITIES),
      ),
    ).toEqual([]);

    // Cache invariance across personas and turns when opted in.
    expect(
      composeSystemPrompt(
        optedInCmo,
        { name: "Cuso", ownerName: "Sam" },
        {
          clientTurnId: null,
          occasions: ["chat"],
        },
      ),
    ).toBe(
      composeSystemPrompt(
        optedInCmo,
        { name: "Ada", ownerName: null, shared: true },
        {
          clientTurnId: "cmo:strategy:1",
          occasions: ["strategy"],
        },
      ),
    );

    // Non-CMO version cannot opt into gtmChannelWeighting.
    const v40 = getSokoBotVersion("v40");
    expect(composeSystemPrompt(v40)).not.toContain("gtm-channel-fit");
    expect(
      versionIntegrityProblems(
        { ...v40, gtmChannelWeighting: true },
        applyVersionCapabilities(v40, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('gtmChannelWeighting requires profile: "cmo"');
  });

  it("builds deterministic strategy and writer guidance for each archetype", () => {
    const strategyGuidance = cmoGtmStrategyGuidance({
      gtmModel: "devtool",
      salesMotion: "self_serve",
      priceTier: "mid",
      connectedChannels: ["x", "youtube"],
    });
    expect(strategyGuidance).toContain("model=devtool");
    expect(strategyGuidance).toContain("Primary channels");
    expect(strategyGuidance).toContain("x, youtube, seo");
    expect(strategyGuidance).toContain(
      "Unconnected syndicated channels (instagram, facebook, tiktok)",
    );
    expect(strategyGuidance).not.toContain("meta_ads): keep planned");
    expect(strategyGuidance).toContain("never nag");
    expect(strategyGuidance).not.toMatch(/[\u2014\u2013\u2728]/);

    const noConnectionsGuidance = cmoGtmStrategyGuidance({
      gtmModel: "b2b_sales",
      connectedChannels: [],
    });
    expect(noConnectionsGuidance).toContain(
      "Unconnected syndicated channels (instagram, facebook, tiktok)",
    );

    expect(CMO_GTM_CHANNEL_TIERS.local_service.writerGuidance).toContain(
      "booking",
    );

    const chunkLine = cmoGtmChannelTierGuidance({
      gtmModel: "devtool",
      channel: "twitter",
      role: "primary",
    });
    expect(chunkLine).toContain("Channel x (primary): Primary channel:");
    expect(chunkLine).not.toContain("Business model");
    expect(normalizeCmoChannelKey(" Twitter ")).toBe("x");
  });

  it("excludes opt-in gtm-channel-fit from default read_writing_skill schema and frozen versions, and enforces cmo-playbooks", () => {
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.read_writing_skill.safeParse({
        skill: "gtm-channel-fit",
      }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill").safeParse({
        skill: "gtm-channel-fit",
      }).success,
    ).toBe(false);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        gtmChannelWeighting: true,
      }).safeParse({ skill: "gtm-channel-fit" }).success,
    ).toBe(true);
    expect(
      sokoBotToolInputSchema("read_writing_skill", {
        gtmChannelWeighting: true,
      }).safeParse({ skill: "linkedin" }).success,
    ).toBe(true);

    for (const id of ["cmo-v26", "cmo-v29"] as const) {
      const version = getSokoBotVersion(id);
      expect(cmoUsesGtmChannelWeighting(version)).toBe(false);
      expect(
        availableWritingSkills({
          gtmChannelWeighting: cmoUsesGtmChannelWeighting(version),
        }).map((skill) => skill.id),
      ).not.toContain("gtm-channel-fit");
      expect(
        availableWritingSkillIds({
          gtmChannelWeighting: cmoUsesGtmChannelWeighting(version),
        }),
      ).not.toContain("gtm-channel-fit");
      expect(
        sokoBotToolInputSchema("read_writing_skill", {
          gtmChannelWeighting: cmoUsesGtmChannelWeighting(version),
        }).safeParse({ skill: "gtm-channel-fit" }).success,
      ).toBe(false);
    }

    const v40 = getSokoBotVersion("v40");
    expect(cmoUsesGtmChannelWeighting(v40)).toBe(false);
    expect(
      cmoUsesGtmChannelWeighting({ ...v40, gtmChannelWeighting: true }),
    ).toBe(false);

    const cmoV29 = getSokoBotVersion("cmo-v29");
    expect(
      cmoUsesGtmChannelWeighting({ ...cmoV29, gtmChannelWeighting: true }),
    ).toBe(true);

    // CMO version without cmo-playbooks cannot enable gtmChannelWeighting.
    const withoutPlaybooks: SokoBotVersion = {
      ...cmoV29,
      skills: cmoV29.skills.filter((id) => id !== CMO_PLAYBOOKS_SKILL),
      gtmChannelWeighting: true,
    };
    expect(
      versionIntegrityProblems(
        withoutPlaybooks,
        applyVersionCapabilities(withoutPlaybooks, SOKO_BOT_CAPABILITIES),
      ),
    ).toContain('gtmChannelWeighting requires "cmo-playbooks" skill');
  });
});
