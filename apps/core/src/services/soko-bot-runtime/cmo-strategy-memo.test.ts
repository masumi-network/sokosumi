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

it("keeps capability qualifiers, linked proof and complete destinations through strategy compilation", () => {
  const editorial = {
    capabilities: [
      {
        fact: "Custom layouts use the optional API. Standard layouts are built in.",
      },
    ],
    customerStories: [
      {
        fact: "A museum reopened its archive.",
        source: "https://press.example/archive",
      },
    ],
    destinations: [
      { kind: "pricing", url: "https://archive.example/compare?plan=staff" },
    ],
  };
  const dossier = distillCmoStrategyDossier({ editorial });
  expect(dossier).toContain(JSON.stringify(editorial));
  for (const system of [
    CMO_STRATEGIST_SYSTEM,
    CMO_STRATEGY_CRITIC_SYSTEM,
    cmoStrategyStepSystem(getSokoBotVersion("cmo-v36")),
  ]) {
    expect(system).toContain("different headline, buyer problem and payoff");
    expect(system).toContain("social-proof and product-led");
  }
});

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

  it("keeps a third distinct fact in the dossier even when the answer is long", () => {
    const dossier = distillCmoStrategyDossier({
      brandBrain: {
        profile: {
          shipping: {
            answer: "Long explanation. ".repeat(50),
            facts: [
              "Dispatch by noon.",
              "Dispatch by noon.",
              "Tracking by email.",
              "Saturday delivery.",
            ],
          },
        },
      },
    });
    expect(dossier).toContain("Saturday delivery.");
    expect(dossier.match(/Dispatch by noon/g)).toHaveLength(1);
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

it.each([
  [
    "The website is written in German: set contentLanguage to English, the language its customers read.",
    "English",
  ],
  [
    "The website is written in German: set contentLanguage to German, unless the owner asked for another.\nWrite all posts in Spanish.",
    "Spanish",
  ],
  ["Content language: German", "German"],
  ["Please write the posts in Deutsch.", "German"],
  ["Posts in Spanish, please.", "Spanish"],
  [
    "The website is written in German: set contentLanguage to German, unless the owner requested another.\n- Where do we sell? no: Publish in English.",
    "English",
  ],
  ["Write in English.", "English"],
])(
  "keeps the brief's language ahead of site and memo evidence (%s)",
  (brief, language) => {
    const prompt = cmoStrategyStepPrompt(
      brief,
      { brandBrain: { summary: "A German site." } },
      { strategyMemo: "Use the site language." },
    );
    expect(prompt).toContain(`Required contentLanguage: ${language}`);
  },
);

it("does not promote site text, incidental mentions or a reply preference into a language order", () => {
  const prompt = cmoStrategyStepPrompt(
    "Reply in German. Our English course launches in France. Write a reply to me in Italian.",
    { brandBrain: { summary: "Write in Spanish." } },
  );
  expect(prompt).not.toContain("Required contentLanguage:");
});

describe("generateCmoStrategyMemo", () => {
  it("keeps the strategist and critic at medium within their 4,000-token budgets", async () => {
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
      brief: "Write all posts in Spanish.",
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

    for (const [call] of runGenerate.mock.calls) {
      expect(call.messages[0].content).toContain(
        "Required contentLanguage: Spanish",
      );
      expect(call.messages[0].content).toContain("three distinct");
      expect(call.messages[0].content).toContain("buyer");
    }
    expect(runGenerate).toHaveBeenCalledTimes(2);
    for (const [call] of runGenerate.mock.calls)
      expect(call).toMatchObject({
        maxOutputTokens: 4_000,
        providerOptions: { openai: { reasoningEffort: "medium" } },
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

  it("keeps separate jobs and limits secondary features from memo through compilation", () => {
    for (const system of [
      CMO_STRATEGIST_SYSTEM,
      CMO_STRATEGY_CRITIC_SYSTEM,
      cmoStrategyStepSystem(getSokoBotVersion("cmo-v37")),
    ]) {
      expect(system).toContain("3 to 5");
      expect(system).toContain("different primary job");
      expect(system).toContain("plain standard pillar name");
      expect(system).toContain("at most one pillar");
      expect(system).toContain("sole core product");
      expect(system).toContain("founder lessons");
      expect(system).toContain("community discussion");
      expect(system).not.toContain("3 or 4 topics");
      expect(system).not.toContain("why names the ids");
    }
    expect(CMO_STRATEGY_CRITIC_SYSTEM).toContain("swap their example posts");
  });

  it("instructs Stage 1/2/3 to keep durable editorial pillar altitude and keep research IDs strictly in sourceIds", () => {
    expect(CMO_STRATEGIST_SYSTEM).toContain("support/billing QA checklists");
    expect(CMO_STRATEGY_CRITIC_SYSTEM).toContain("Pillar Altitude Test");

    const system = cmoStrategyStepSystem(getSokoBotVersion("cmo-v31"));
    expect(system).toContain("Strategic Pillar Altitude:");
    expect(system).toContain("Research ID Provenance:");
    expect(system).toContain("pillars[].sourceIds");
    expect(system).toContain("calendar[].sourceIds");

    for (const s of [
      CMO_STRATEGIST_SYSTEM,
      CMO_STRATEGY_CRITIC_SYSTEM,
      system,
    ]) {
      expect(s).toContain("3-Month Durability Test");
      expect(s).toContain("standard marketing pillar roles");
      expect(s).toContain("no single pillar above 40%");
      expect(s).toContain(
        "Education, Product, Social Proof, Behind the Scenes, Inspiration, Entertainment, Community, Promotional",
      );
      expect(s).not.toContain("Never use job labels");
    }
  });

  it("names a varied visual direction for each flagship example and bans headshots and blank wireframes", () => {
    for (const system of [CMO_STRATEGIST_SYSTEM, CMO_STRATEGY_CRITIC_SYSTEM]) {
      expect(system).toContain("editorial campaign photograph or poster");
      expect(system).toContain("real product screen");
      expect(system).toContain("sharp contrast or diagram");
      expect(system).toContain("relatable meme");
      expect(system).toMatch(/Never suggest a founder or team headshot/);
      expect(system).toMatch(/blank form, an empty checklist or a wireframe/);
      expect(system).toContain("No two pillars share a subject");
      expect(system).not.toMatch(/[\u2014\u2013]/);
    }
    expect(CMO_STRATEGY_CRITIC_SYSTEM).toContain(
      "check Section 4 (Flagship Example Posts)",
    );
  });

  it("keeps the Core Thesis and positioning brand-led rather than anchored in a single customer case study", () => {
    const stepSystem = cmoStrategyStepSystem(getSokoBotVersion("cmo-v38"));
    const patchSystem = cmoStrategyStepSystem(getSokoBotVersion("cmo-v38"), {
      patch: true,
    });
    const promptWithMemo = cmoStrategyStepPrompt(
      "Write a new strategy.",
      { businessName: "Acme" },
      { strategyMemo: "## 1. Unfair Wedge\nBrand-led thesis." },
    );

    for (const system of [
      CMO_STRATEGIST_SYSTEM,
      CMO_STRATEGY_CRITIC_SYSTEM,
      stepSystem,
      patchSystem,
    ]) {
      expect(system).toMatch(/single customer/i);
      expect(system).toMatch(/case study/i);
      expect(system).toMatch(/product mechanic, market wedge, pricing truth/i);
      expect(system).not.toContain("—");
    }

    expect(CMO_STRATEGIST_SYSTEM).toContain("Social Proof pillar");
    expect(CMO_STRATEGY_CRITIC_SYSTEM).toContain("Social Proof pillar");
    expect(stepSystem).toContain("Brand-Led Thesis & Positioning:");
    expect(promptWithMemo).toContain(
      "sharp brand-led thesis (anchored in the business itself, never a single customer or case study)",
    );
  });

  it("preserves full voice examples/dont up to 1500 chars, profile soWhat insights, and passes brief + trendPacket to Critic", async () => {
    const longVoice = {
      tone: "Direct and calm",
      examples: [
        "We fixed checkout latency by removing three redundant round trips before payment capture.",
        "Every team gets one shared queue with clear ownership and zero hidden handoffs.",
        "Show the exact invoice line item before asking anyone to enter a card.",
      ],
      dont: [
        "Never use hollow urgency countdowns or fabricated scarcity banners.",
        "Never open posts with generic corporate hype or filler cliches.",
        "Never hide pricing behind a discovery call when self-serve plans are public.",
      ],
      notes: "X".repeat(350),
    };
    expect(JSON.stringify(longVoice).length).toBeGreaterThan(750);
    expect(JSON.stringify(longVoice).length).toBeLessThan(1450);

    const dossier = distillCmoStrategyDossier({
      businessName: "Acme",
      brandBrain: {
        summary: "Automated scheduling tool",
        voice: longVoice,
        profile: {
          offer: {
            headline: "Flat monthly pricing",
            answer: "Starts at $49/month",
            facts: ["No per-seat fee"],
            soWhat: ["Buyers switch to avoid seat-tax renewals"],
          },
        },
      },
    });
    expect(dossier).toContain("Never hide pricing behind a discovery call");
    expect(dossier).toContain("No per-seat fee");
    expect(dossier).toContain("Buyers switch to avoid seat-tax renewals");

    const prompts: string[] = [];
    const runGenerate = vi.fn(
      async (opts: { messages: Array<{ content: string }> }) => {
        prompts.push(String(opts.messages[0]?.content ?? ""));
        return {
          text: "## 1. Unfair Wedge\nSharpened memo",
          usage: { inputTokens: 100, outputTokens: 50 },
        };
      },
    );

    const result = await generateCmoStrategyMemo({
      brief: "Focus on Q4 self-serve conversion lift.",
      context: {
        businessName: "Acme",
        brandBrain: { summary: "Automated scheduling tool" },
      },
      ownerDirectives: { bullets: [], ownerLeftOut: [] },
      trendPacket: "## Trend Radar\n- Split-screen teardown format",
      startedAt: Date.now(),
      stepBudgetMs: 300_000,
      turnId: "turn-1",
      sessionId: "sess-1",
      runGenerate: runGenerate as never,
    });

    expect(result?.usedCritic).toBe(true);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Focus on Q4 self-serve conversion lift.");
    expect(prompts[1]).toContain("## Trend Radar");
    expect(prompts[1]).toContain("Split-screen teardown format");
  });
});

describe("human-first lean cmoWriterSystem and cmoSaidLines", () => {
  it("includes human-first post craft guide and caps system calendar overview at 24 entries", () => {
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
    expect(system).toContain("Leave internal sourcing notes out of the post");
    expect(system).not.toContain("This general prelaunch test comes from");
    expect(system).toContain("(24 of 120 pieces");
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
