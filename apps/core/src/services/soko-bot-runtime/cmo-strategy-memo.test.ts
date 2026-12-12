import {
  getSokoBotVersion,
  type MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import { describe, expect, it, vi } from "vitest";
import {
  CMO_HUMAN_POST_CRAFT_GUIDE,
  cmoSaidLines,
  cmoWriterSystem,
} from "./cmo-month-writer";
import {
  CMO_STRATEGIST_SYSTEM,
  CMO_STRATEGY_CRITIC_SYSTEM,
  CMO_STRATEGY_MEMO_MIN_BUDGET_MS,
  distillCmoStrategyDossier,
  extractCmoOwnerDirectives,
  generateCmoStrategyMemo,
} from "./cmo-strategy-memo";
import {
  cmoStrategyStepPrompt,
  cmoStrategyStepSystem,
} from "./cmo-strategy-step";

vi.mock("@/lib/evlog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/evlog")>();
  return {
    ...actual,
    emitCoreWarning: vi.fn(),
  };
});

vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: vi.fn(() => ({
    model: "mock-model",
    providerOptions: {},
  })),
}));

vi.mock("@/lib/soko-bot/turn-loop", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/soko-bot/turn-loop")>();
  return {
    ...actual,
    RuntimeEventLog: class {
      async append() {
        return undefined;
      }
    },
  };
});

describe("extractCmoOwnerDirectives", () => {
  it("extracts Owner-prefixed leftOut exclusions, ads, pace, and owner-set cadences", () => {
    const prior = {
      leftOut: [
        {
          channel: "facebook",
          why: "Owner: Prioritize LinkedIn and X for launch.",
        },
        {
          channel: "tiktok",
          why: "Owner: Prioritize LinkedIn and X for launch.",
        },
        {
          channel: "instagram",
          why: "Not where buyers look.",
        },
      ],
      ads: {
        monthly: 0,
        currency: "USD",
        expect: "Organic only.",
        without: "Founder posts.",
        setByOwner: true,
      },
      pace: {
        level: "steady",
        why: "Owner chose steady pace.",
        perWeek: 6,
        setByOwner: true,
      },
      channels: [
        {
          channel: "linkedin",
          cadence: "2 a week",
          why: "Owner asked for twice weekly.",
          setByOwner: true,
        },
        {
          channel: "x",
          cadence: "6 a day",
          why: "Primary channel.",
        },
      ],
    } as unknown as MarketingStrategyPlan;

    const directives = extractCmoOwnerDirectives(prior);

    expect(directives.ownerLeftOut).toEqual([
      {
        channel: "facebook",
        why: "Owner: Prioritize LinkedIn and X for launch.",
      },
      {
        channel: "tiktok",
        why: "Owner: Prioritize LinkedIn and X for launch.",
      },
    ]);
    expect(directives.bullets.join("\n")).toContain("facebook, tiktok");
    expect(directives.bullets.join("\n")).toContain("USD 0");
    expect(directives.bullets.join("\n")).toContain("steady (6/week)");
    expect(directives.bullets.join("\n")).toContain('linkedin = "2 a week"');
  });

  it("ignores stale Owner leftOut entries when the channel is active in prior.channels", () => {
    const prior = {
      leftOut: [
        {
          channel: "youtube",
          why: "Owner: Prioritize LinkedIn and X for launch.",
        },
        {
          channel: "facebook",
          why: "Owner: Prioritize LinkedIn and X for launch.",
        },
      ],
      channels: [
        { channel: "linkedin", cadence: "2 a day", why: "Primary." },
        { channel: "youtube", cadence: "3 a week", why: "Restored." },
      ],
    } as unknown as MarketingStrategyPlan;

    const directives = extractCmoOwnerDirectives(prior);

    expect(directives.ownerLeftOut).toEqual([
      {
        channel: "facebook",
        why: "Owner: Prioritize LinkedIn and X for launch.",
      },
    ]);
    expect(directives.bullets.join("\n")).not.toContain("youtube");
    expect(directives.bullets.join("\n")).toContain("facebook");
  });

  it("returns empty directives when prior plan is null", () => {
    expect(extractCmoOwnerDirectives(null)).toEqual({
      bullets: [],
      ownerLeftOut: [],
    });
  });
});

describe("distillCmoStrategyDossier", () => {
  it("passes owner facts from the compact profile to the strategist without repeating answers", () => {
    const dossier = distillCmoStrategyDossier({
      brandBrain: {
        profile: {
          pricing: {
            answer: "Paid annually.",
            facts: [
              "Paid annually.",
              "The owner confirmed the minimum is ten seats.",
            ],
            openQuestions: ["Maybe the fee changes soon?"],
          },
        },
      },
    });
    expect(dossier).toContain("The owner confirmed the minimum is ten seats.");
    expect(dossier.split("Paid annually.")).toHaveLength(2);
    expect(dossier).not.toContain("Maybe");
  });

  it("keeps core facts and strips verbose reveal cards", () => {
    const dossier = distillCmoStrategyDossier({
      businessName: "CMO.XYZ",
      websiteUrl: "https://cmo.xyz/",
      existingAccounts: ["x", "linkedin"],
      brandBrain: {
        summary: "AI marketing service with human approval.",
        gtmModel: "b2b_saas",
        offers: [{ name: "Starter", price: "$0 first month, then $200/month" }],
        reveal: { giantCardDump: "X".repeat(20_000) },
        profile: {
          pricing: {
            headline: "Waitlist first",
            answer: "Starter opens after waitlist admission.",
            findings: [{ point: "P1", url: "https://cmo.xyz/pricing" }],
          },
        },
      },
    });

    expect(dossier).toContain("CMO.XYZ");
    expect(dossier).toContain("$0 first month, then $200/month");
    expect(dossier).toContain("https://cmo.xyz/pricing");
    expect(dossier).toContain(
      "Waitlist first: Starter opens after waitlist admission.",
    );
    expect(dossier).not.toContain("giantCardDump");
    expect(dossier.length).toBeLessThan(3_000);
  });

  it("reads context.business fallback and context.industryResearch with a ~3.5 KB budget", () => {
    const dossier = distillCmoStrategyDossier({
      business: {
        name: "NMKR",
        websiteUrl: "https://www.nmkr.io",
      },
      industryResearch: {
        industry: "Token launches and digital collectibles",
        buyer: "Web3 founders and brand teams",
        topics: [
          {
            name: "Creator Launch Playbooks",
            why: "How top launches build demand before mint day",
            itemIds: ["i1", "i2"],
          },
          {
            name: "Enterprise Tokenization",
            why: "Real-world brand and RWA adoption models",
            itemIds: ["i3"],
          },
        ],
        items: Array.from({ length: 24 }, (_, i) => ({
          id: `i${i + 1}`,
          text: `i${i + 1} · trend · 2026-12-01 · Industry signal ${i + 1} with concrete buyer lessons and verified market data.`,
        })).map((entry) => entry.text),
      },
    });

    expect(dossier).toContain("Name: NMKR | Website: https://www.nmkr.io");
    expect(dossier).toContain("### Industry Research");
    expect(dossier).toContain("Creator Launch Playbooks");
    expect(dossier).toContain("Enterprise Tokenization");
    expect(dossier).toContain("i1 · trend");
    // Stays bounded near the ~3.5 KB industry budget rather than dumping everything unbounded.
    expect(dossier.length).toBeLessThan(4_200);
  });
});

describe("generateCmoStrategyMemo", () => {
  it("runs Stage 1 Strategist and Stage 2 Critic at medium reasoning and returns sharpened memo", async () => {
    const runGenerate = vi
      .fn()
      .mockResolvedValueOnce({
        text: "## 1. Unfair Wedge\nDraft memo v1",
        usage: {},
      })
      .mockResolvedValueOnce({
        text: "## 1. Unfair Wedge\nSharpened memo v2",
        usage: {},
      });

    const result = await generateCmoStrategyMemo({
      brief: "Write a 30-day strategy for CMO.XYZ.",
      context: {
        businessName: "CMO.XYZ",
        brandBrain: { summary: "AI marketing service for busy founders." },
      },
      ownerDirectives: {
        bullets: ["Excluded networks: facebook, instagram."],
        ownerLeftOut: [{ channel: "facebook", why: "Owner: LinkedIn and X." }],
      },
      trendPacket: "## What's Working Right Now\n- X side-by-side receipts",
      startedAt: Date.now(),
      stepBudgetMs: 250_000,
      turnId: "turn-1",
      sessionId: "sess-1",
      projectId: "proj-1",
      runGenerate: runGenerate as never,
    });

    expect(runGenerate).toHaveBeenCalledTimes(2);
    expect(runGenerate.mock.calls[0]?.[0]?.providerOptions?.openai).toEqual({
      reasoningEffort: "medium",
    });
    expect(runGenerate.mock.calls[1]?.[0]?.providerOptions?.openai).toEqual({
      reasoningEffort: "medium",
    });
    expect(result).toEqual({
      memo: "## 1. Unfair Wedge\nSharpened memo v2",
      stage1Chars: "## 1. Unfair Wedge\nDraft memo v1".length,
      stage2Chars: "## 1. Unfair Wedge\nSharpened memo v2".length,
      usedCritic: true,
    });
  });

  it("skips cleanly when remaining step budget is below threshold", async () => {
    const runGenerate = vi.fn();
    const result = await generateCmoStrategyMemo({
      brief: "Write a strategy.",
      context: { businessName: "NMKR", brandBrain: { summary: "Minting." } },
      ownerDirectives: { bullets: [], ownerLeftOut: [] },
      startedAt:
        Date.now() - (250_000 - CMO_STRATEGY_MEMO_MIN_BUDGET_MS + 1_000),
      stepBudgetMs: 250_000,
      turnId: "turn-1",
      sessionId: "sess-1",
      runGenerate: runGenerate as never,
    });

    expect(result).toBeNull();
    expect(runGenerate).not.toHaveBeenCalled();
  });

  it("retains the strategist's work if only the critic times out", async () => {
    const runGenerate = vi
      .fn()
      .mockResolvedValueOnce({ text: "First draft", usage: {} })
      .mockRejectedValueOnce(new Error("timeout"));
    const result = await generateCmoStrategyMemo({
      brief: "Write a strategy.",
      context: { businessName: "Acme" },
      ownerDirectives: { bullets: [], ownerLeftOut: [] },
      startedAt: Date.now(),
      stepBudgetMs: 250_000,
      turnId: "turn-1",
      sessionId: "sess-1",
      runGenerate: runGenerate as never,
    });
    expect(result).toEqual({
      memo: "First draft",
      stage1Chars: 11,
      stage2Chars: 0,
      usedCritic: false,
    });
  });

  it("fails open to null when strategist throws", async () => {
    const runGenerate = vi.fn().mockRejectedValueOnce(new Error("timeout"));
    const result = await generateCmoStrategyMemo({
      brief: "Write a strategy.",
      context: { businessName: "NMKR", brandBrain: { summary: "Minting." } },
      ownerDirectives: { bullets: [], ownerLeftOut: [] },
      startedAt: Date.now(),
      stepBudgetMs: 250_000,
      turnId: "turn-1",
      sessionId: "sess-1",
      runGenerate: runGenerate as never,
    });

    expect(result).toBeNull();
  });
});

describe("cmoStrategyStepPrompt with memo and owner directives", () => {
  it("injects finalized strategic memo and required owner leftOut JSON ahead of raw context", () => {
    const prompt = cmoStrategyStepPrompt(
      "Write a new strategy.",
      { businessName: "CMO.XYZ" },
      {
        strategyMemo: "## 1. Unfair Wedge\nCuso launches itself in public.",
        ownerDirectives: {
          bullets: ["Excluded networks: facebook."],
          ownerLeftOut: [
            { channel: "facebook", why: "Owner: LinkedIn and X only." },
          ],
        },
      },
    );

    expect(prompt).toContain("## Hard Owner Directives");
    expect(prompt).toContain('"channel":"facebook"');
    expect(prompt).toContain(
      "## Finalized Strategic Memo (COMPILE FAITHFULLY)",
    );
    expect(prompt).toContain("Cuso launches itself in public.");
  });

  it("instructs Stage 1/2/3 to keep durable editorial pillar altitude and keep research IDs strictly in sourceIds", () => {
    expect(CMO_STRATEGIST_SYSTEM).toContain("support/billing QA checklists");
    expect(CMO_STRATEGY_CRITIC_SYSTEM).toContain("Pillar Altitude Test");

    const system = cmoStrategyStepSystem(getSokoBotVersion("cmo-v31"));
    expect(system).toContain("Strategic Pillar Altitude:");
    expect(system).toContain("Research ID Provenance:");
    expect(system).toContain("pillars[].sourceIds");
    expect(system).toContain("calendar[].sourceIds");
  });
});

describe("human-first lean cmoWriterSystem and cmoSaidLines", () => {
  it("includes human-first post craft guide and caps system calendar overview at 40 entries", () => {
    const manyEntries = Array.from({ length: 120 }, (_, i) => ({
      id: `entry-${i}`,
      date: "2026-12-10",
      time: "10:00",
      channel: "x",
      format: "post",
      title: `Post number ${i}`,
      status: "idea" as const,
    }));
    const system = cmoWriterSystem({
      businessName: "NMKR",
      strategy: {
        summary: "Test",
        pillars: [],
        campaigns: [],
        calendar: manyEntries,
        mix: [],
      } as unknown as MarketingStrategyPlan,
      brain: null,
      proof: [],
      brandPictures: [],
      styles: false,
      industry: ["i1 · docs · 2026-12-01 · MintAPI retry reference"],
      batchIds: new Set(["entry-0", "entry-1"]),
    });

    expect(system).toContain(CMO_HUMAN_POST_CRAFT_GUIDE);
    expect(system).toContain("Hook Tournament");
    expect(system).toContain("angle: news_share");
    expect(system).toContain(
      "NEVER assume the reader already saw the headline",
    );
    expect(system).toContain("NEVER awkwardly cite generic reference docs");
    expect(system).toContain("(40 of 120 pieces");
    expect(system).toContain("Post number 0");
    expect(system).toContain("Post number 1");
    expect(system).not.toContain("Post number 20\n");
  });

  it("scopes cmoSaidLines by channel and caps at 30 while preserving untagged Phase 1 openings", () => {
    const entries = [
      ...Array.from({ length: 40 }, (_, i) => ({
        channel: "x",
        draft: `X opening ${i}\nBody`,
      })),
      { channel: "linkedin", draft: "LinkedIn opening 1\nBody" },
      { channel: "", draft: "Phase 1 newly saved parent opening\nBody" },
    ];

    const xLines = cmoSaidLines(entries, "x");
    expect(xLines).toHaveLength(30);
    expect(xLines).toContain("X opening 39");
    expect(xLines).toContain("Phase 1 newly saved parent opening");
    expect(xLines).not.toContain("LinkedIn opening 1");

    const liLines = cmoSaidLines(entries, "linkedin");
    expect(liLines).toEqual([
      "LinkedIn opening 1",
      "Phase 1 newly saved parent opening",
    ]);
  });
});
