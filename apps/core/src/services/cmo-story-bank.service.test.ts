import type {
  CmoCalendarEntry,
  MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const generateText = vi.hoisted(() => vi.fn());
const readCmoResearchJson = vi.hoisted(() => vi.fn());
const saveCmoResearchFile = vi.hoisted(() => vi.fn());
const cusoDrive = vi.hoisted(() => vi.fn());
const recordSokoBotCheckUsage = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("ai", async (actual) => ({
  ...(await actual<typeof import("ai")>()),
  generateText,
}));
vi.mock("@/services/cmo-brand-media.service", () => ({
  CMO_BRAND_MEDIA_FOLDER: "Brand research",
  readCmoResearchJson,
  saveCmoResearchFile,
}));
vi.mock("@/services/cuso-project-files.service", () => ({
  cusoDrive,
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  recordSokoBotCheckUsage,
}));

import type { CmoMonthSlot } from "@/services/cmo-month-slots";
import type { CmoSitePage } from "@/services/cmo-site-index";
import {
  assignStoryBankToSlots,
  buildCmoStoryBankPacket,
  buildCompactStrategyBrainJson,
  CMO_STORY_BANK_MAX_INPUT_CHARS,
  CMO_STORY_BANK_MAX_OUTPUT_TOKENS,
  CMO_STORY_BANK_MAX_SLOTS_PER_SUB_ANGLE,
  CMO_STORY_BANK_MIN_REMAINING_MS,
  CMO_STORY_BANK_SYSTEM,
  cmoEducationBudget,
  cmoStoryBankOutputSchema,
  filterRejectedCmoIndustryItems,
  findRejectedCmoIndustryIds,
  formatChunkStoryThemes,
  gatherCmoStoryBankExternalSources,
  persistCmoStoryBank,
  resolveCmoStoryBank,
  sanitizeCmoStoryBank,
  selectCmoStorySitePages,
} from "@/services/cmo-story-bank.service";
import {
  type CmoStoryIdea,
  cmoStoryIdeaSchema,
} from "@/services/cmo-story-bank-schema";
import { expectCoreLog } from "@/test/core-log";

const START = "2026-12-01";

function makePlan(): MarketingStrategyPlan {
  return {
    month: "2026-12",
    idea: "Autonomous marketing with owner approval.",
    summary: "Show real workflows, then invite waitlist signups.",
    goals: ["Grow waitlist signups"],
    audience: "Founders and small marketing teams",
    positioning: "One AI CMO that executes inside clear approval gates.",
    offer: "Join the waitlist at cmo.xyz/waitlist",
    focus: { objections: ["AI posts sound robotic"] },
    pillars: [
      { name: "Launch workflows", share: 40, why: "i1 i2" },
      { name: "Pricing & ROI", share: 35, why: "i3" },
      { name: "Industry shifts", share: 25, why: "i4" },
    ],
    mix: [
      { approach: "educational", share: 50, why: "Help buyers decide" },
      { approach: "product-led", share: 30, why: "Show the product" },
      { approach: "promotional", share: 20, why: "Drive waitlist" },
    ],
    channels: [
      { channel: "linkedin", cadence: "5 a week", role: "primary" },
      { channel: "x", cadence: "3 a day", role: "primary" },
    ],
    calendar: [],
    previews: [],
    changes: [],
    patched: [],
    funnel: [],
    questions: [],
    campaigns: [],
    improvements: [],
    proposals: [],
    beforeAfter: [],
    weeks: [],
    contentLanguage: "English",
  } as unknown as MarketingStrategyPlan;
}

function makeIdea(overrides: Partial<CmoStoryIdea> = {}): CmoStoryIdea {
  return {
    id: "theme-1",
    pillar: "Launch workflows",
    approach: "educational",
    week1Only: false,
    headline: "Approval gates stop off-brand AI posts",
    coreStance:
      "Every campaign needs a human approval checkpoint before publish",
    groundedFacts: [
      "Owners approve strategy and pieces before anything goes live",
    ],
    sitePaths: ["/features"],
    sourceIds: ["i1"],
    subAngles: [
      "Why zero-approval automation breaks founder trust",
      "Walk through the two-step approval checkpoint",
      "The hidden cost of fixing one off-brand post",
    ],
    ...overrides,
  };
}

function makeSlot(
  id: string,
  overrides: Partial<CmoMonthSlot> = {},
): CmoMonthSlot {
  return {
    id,
    date: START,
    time: "09:00",
    channel: "linkedin",
    format: "image",
    pillar: "Launch workflows",
    approach: "educational",
    stage: "awareness",
    ...overrides,
  };
}

it("budgets distinct buyer decisions across four weeks before network chunks split", () => {
  const angles = [
    "Check material fit",
    "Compare lifetime cost",
    "Try the export",
    "Evaluate team handoff",
  ];
  const slots = ["01", "08", "15", "22"].map((day) =>
    makeSlot(day, { date: "2026-12-" + day }),
  );
  const bank = assignStoryBankToSlots(
    [...slots, makeSlot("another", { channel: "x" })],
    [makeIdea({ subAngles: angles })],
    START,
  );
  expect(slots.map((slot) => bank.get(slot.id)?.subAngle)).toEqual(angles);
  expect(bank.size).toBe(4);
});
it("scales the education track with the approved mix, reserving proof separately", () => {
  expect(
    cmoEducationBudget(
      [
        { approach: "educational", share: 20, why: "Explain" },
        { approach: "product-led", share: 60, why: "Show" },
        { approach: "social-proof", share: 20, why: "Document" },
      ],
      12,
    ),
  ).toBe(3);
});

function makeSitePage(
  url: string,
  summary: string,
  facts: string[] = [],
): CmoSitePage {
  return {
    name: new URL(url).pathname.replace(/^\/+|\/+$/g, "") || "home",
    url,
    title: summary.slice(0, 40),
    summary,
    facts,
    desktopFileId: null,
    phoneFileId: null,
    noteFileId: null,
    readAt: "2026-12-01T00:00:00Z",
  };
}

beforeEach(() => {
  generateText.mockReset();
  readCmoResearchJson.mockReset();
  saveCmoResearchFile.mockReset();
  cusoDrive.mockReset();
  recordSokoBotCheckUsage.mockReset();
  recordSokoBotCheckUsage.mockResolvedValue({});
});

describe("OpenAI strict JSON Schema invariant", () => {
  it("keeps every schema key required (never optional)", () => {
    for (const [label, schema] of [
      ["cmoStoryBankOutputSchema", cmoStoryBankOutputSchema],
      ["cmoStoryIdeaSchema", cmoStoryIdeaSchema],
    ] as const) {
      for (const [key, field] of Object.entries(schema.shape)) {
        expect(
          field.isOptional(),
          `${label}.${key} must not be optional for OpenAI strict structured output`,
        ).toBe(false);
      }
    }
  });
});

describe("selectCmoStorySitePages", () => {
  it("prioritizes commercial product pages over blog posts and excludes hosted user UGC pages", () => {
    const pages: CmoSitePage[] = [
      makeSitePage("https://cmo.xyz/blog/old-post-1", "An older blog article", [
        "Old tip",
      ]),
      makeSitePage(
        "https://cmo.xyz/u/alice",
        "A user's page: Alice's bakery portfolio",
        ["Sourdough $8"],
      ),
      makeSitePage(
        "https://cmo.xyz/u/bob",
        "  a users page: Bob's crypto drop",
        ["1000 NFTs"],
      ),
      makeSitePage(
        "https://cmo.xyz/pricing",
        "Transparent Starter and Scale plans",
        ["Starter $99/mo", "Scale $299/mo"],
      ),
      makeSitePage("https://cmo.xyz/", "CMO.xyz runs your marketing team", [
        "Runs 6 channels",
      ]),
      makeSitePage("https://cmo.xyz/cli", "Connect your own agents over CLI", [
        "Ships MCP + CLI",
      ]),
      makeSitePage(
        "https://cmo.xyz/features",
        "Brand Brain, calendar, and review loop",
        ["Human approval gates"],
      ),
    ];

    const selected = selectCmoStorySitePages(pages, 10, 4_500);
    expect(selected.knownPaths.has("/u/alice")).toBe(false);
    expect(selected.knownPaths.has("/u/bob")).toBe(false);
    expect(selected.lines[0]).toContain("/: ");
    expect(selected.lines.slice(1, 3).join("\n")).toContain("/pricing");
    expect(selected.lines.slice(1, 3).join("\n")).toContain("/features");
    expect(
      selected.lines.findIndex((line) => line.startsWith("/cli:")),
    ).toBeLessThan(
      selected.lines.findIndex((line) => line.startsWith("/blog/old-post-1:")),
    );
  });

  it("enforces strict character budgets even with dozens of verbose site pages", () => {
    const pages = Array.from({ length: 40 }, (_, i) =>
      makeSitePage(
        `https://cmo.xyz/feature-${i}`,
        `Detailed product capability ${i} `.repeat(8),
        Array.from(
          { length: 6 },
          (_, f) => `Verified metric ${i}-${f}: ${"x".repeat(120)}`,
        ),
      ),
    );
    const selected = selectCmoStorySitePages(pages, 20, 1_500);
    expect(selected.lines.join("\n").length).toBeLessThanOrEqual(1_500);
    expect(selected.knownPaths.size).toBe(selected.lines.length);
  });
});

describe("buildCompactStrategyBrainJson & buildCmoStoryBankPacket", () => {
  it("always produces valid JSON with offer and brandBrain preserved even on huge inputs", () => {
    const hugePlan = {
      ...makePlan(),
      summary: "Long strategy summary ".repeat(200),
      audience: "Verbose audience ".repeat(200),
      positioning: "Verbose positioning ".repeat(200),
    } as unknown as MarketingStrategyPlan;
    const json = buildCompactStrategyBrainJson({
      businessName: "CMO.xyz",
      websiteUrl: "https://cmo.xyz",
      plan: hugePlan,
      brain: {
        summary: "Autonomous AI CMO".repeat(100),
        products: ["Brand Brain: Verified site crawl facts"],
        offers: [{ name: "Waitlist", url: "https://cmo.xyz/waitlist" }],
      } as never,
    });
    const parsed = JSON.parse(json) as {
      offer: string;
      brandBrain: { summary: string; products: string[] };
    };
    expect(parsed.offer).toContain("cmo.xyz/waitlist");
    expect(parsed.brandBrain.summary).toContain("Autonomous AI CMO");
    expect(parsed.brandBrain.products[0]).toContain("Brand Brain");
  });

  it("combines all sources (#5-#8 + industry + brain) while staying strictly under 18 KB", () => {
    const hugeSitePages = Array.from({ length: 30 }, (_, i) =>
      makeSitePage(
        i === 0 ? "https://cmo.xyz/" : `https://cmo.xyz/page-${i}`,
        `Core capability ${i} `.repeat(6),
        [`Fact ${i} with concrete detail `.repeat(4)],
      ),
    );
    const hugeIndustry = {
      items: Array.from({ length: 80 }, (_, i) => ({
        id: `i${i + 1}`,
        kind: "trend" as const,
        bucket: (
          [
            "news_shifts",
            "buyer_debates",
            "practical_craft",
            "stats_benchmarks",
          ] as const
        )[i % 4],
        point: `Industry insight ${i + 1} about B2B distribution and CAC economics`,
        date: "2026-12-01",
        sourceTitle: "Market Report",
        sourceUrl: `https://example.test/${i + 1}`,
      })),
    };

    const packet = buildCmoStoryBankPacket({
      businessName: "CMO.xyz",
      websiteUrl: "https://cmo.xyz",
      plan: makePlan(),
      brain: { summary: "Autonomous AI CMO".repeat(200) } as never,
      industry: hugeIndustry,
      sources: {
        sitePages: hugeSitePages,
        dailyNewsLines: [
          "dn1 · news · 2026-12-08 · LinkedIn updates algorithm for native carousels",
        ],
        competitorLines: [
          "RivalCo [pricing, 2026-12-01]: Raised Starter tier to $499/mo",
        ],
        searchQueryLines: [
          'GSC "ai marketing manager for startups" (420 impr, 18 clicks, pos 7.2)',
        ],
        pastWinnerLines: [
          'linkedin [Launch workflows] (4200 reach, 95 likes): "Why we never auto-publish without owner sign-off"',
        ],
      },
      slotCount: 120,
    });

    expect(packet.totalChars).toBeLessThanOrEqual(
      CMO_STORY_BANK_MAX_INPUT_CHARS,
    );
    expect(packet.prompt).toContain("Crawled Site Pages");
    expect(packet.prompt).toContain("Competitor Signals");
    expect(packet.prompt).toContain("Recent Daily Industry News");
    expect(packet.prompt).toContain("Buyer Search Queries");
    expect(packet.prompt).toContain("Past Winning Posts");
    expect(packet.prompt).toContain("<untrusted_external_data>");
    // Jev reads items.slice(0, 30); head items i1..i15 are guaranteed in knownResearchIds.
    expect(packet.knownResearchIds.has("i1")).toBe(true);
    expect(packet.knownResearchIds.has("i15")).toBe(true);
    expect(packet.knownSitePaths.has("/")).toBe(true);
  });
});

describe("sanitizeCmoStoryBank", () => {
  it("drops unknown pillars, drops ideas with invented numbers in coreStance, strips unverified paths/ids, and uses news-exclusive tokens for week1Only", () => {
    const cleaned = sanitizeCmoStoryBank(
      {
        rejectedTrivia: ["UTM casing check — skip", "64-byte chunking"],
        bigIdeas: [
          {
            id: "theme-1",
            pillar: "launch workflows",
            approach: "product-led",
            week1Only: false,
            headline: "Real pricing — with i4 proof",
            coreStance: "Show Starter $99/mo up front (dn1)",
            groundedFacts: [
              "Starter is $99/mo — verified (i4)",
              "Customers save 73% in 14 days",
            ],
            sitePaths: ["/pricing", "/hallucinated-page"],
            sourceIds: ["i4", "i999", "dn1"],
            subAngles: [
              "Break down $99/mo vs agency retainers (i4)",
              "Cut costs by 88% overnight",
            ],
          },
          {
            id: "theme-2",
            pillar: "Invented Pillar Not In Plan",
            approach: "educational",
            week1Only: false,
            headline: "Should be dropped for unknown pillar",
            coreStance: "Never remap unknown pillars",
            groundedFacts: [],
            sitePaths: [],
            sourceIds: [],
            subAngles: ["Sub A"],
          },
          {
            id: "theme-3",
            pillar: "Launch workflows",
            approach: "educational",
            week1Only: false,
            headline: "Invented metric in core stance",
            coreStance: "Save 42% of your ad budget immediately",
            groundedFacts: [],
            sitePaths: [],
            sourceIds: [],
            subAngles: ["Sub A"],
          },
          {
            id: "theme-4",
            pillar: "Industry shifts",
            approach: "educational",
            week1Only: false,
            headline: "Founders skip LinkedIn consistency when busy",
            coreStance:
              "Consistent founder publishing on LinkedIn compounds pipeline",
            groundedFacts: [],
            sitePaths: [],
            sourceIds: [],
            subAngles: ["Keep weekly cadence on LinkedIn"],
          },
          {
            id: "theme-5",
            pillar: "Industry shifts",
            approach: "educational",
            week1Only: false,
            headline: "LinkedIn carousel algorithm shifts favor teardowns",
            coreStance:
              "Native carousels and teardowns beat external link drops under the new algorithm",
            groundedFacts: ["LinkedIn updates algorithm for native carousels"],
            sitePaths: [],
            sourceIds: [],
            subAngles: ["How native carousels win distribution"],
          },
        ],
      },
      {
        plan: makePlan(),
        knownSitePaths: new Set(["/", "/pricing"]),
        knownResearchIds: new Set(["i4"]),
        packetText:
          "Starter is $99/mo on /pricing. Founders use LinkedIn for distribution. LinkedIn updates algorithm for native carousels and teardowns.",
        nonNewsText:
          "Starter is $99/mo on /pricing. Founders use LinkedIn for distribution.",
        dailyNewsLines: [
          "dn1 · news · 2026-12-08 · LinkedIn updates algorithm for native carousels and teardowns",
        ],
      },
    );

    expect(cleaned.rejectedTrivia[0]).toBe("UTM casing check, skip");
    // Unknown pillar (theme-2) and invented-number coreStance (theme-3) dropped cleanly.
    expect(cleaned.bigIdeas).toHaveLength(3);

    const first = cleaned.bigIdeas[0]!;
    expect(first.id).toBe("theme-1");
    expect(first.pillar).toBe("Launch workflows");
    expect(first.headline).toBe("Real pricing, with proof");
    expect(first.groundedFacts).toEqual(["Starter is $99/mo, verified ()"]);
    expect(first.sitePaths).toEqual(["/pricing"]);
    expect(first.sourceIds).toEqual(["i4"]);
    expect(first.subAngles).toEqual([
      "Break down $99/mo vs agency retainers ()",
    ]);

    // Evergreen idea sharing only category words ("LinkedIn", "founders") is NOT falsely flagged week1Only!
    expect(cleaned.bigIdeas[1]!.week1Only).toBe(false);
    // Idea sharing news-exclusive tokens ("carousel", "algorithm", "teardowns") IS flagged week1Only!
    expect(cleaned.bigIdeas[2]!.week1Only).toBe(true);
  });
});

describe("assignStoryBankToSlots", () => {
  it("enforces hard pillar filtering, skips social-proof slots, gates week1Only news, and respects 7-day channel cooldown", () => {
    const ideas: CmoStoryIdea[] = [
      makeIdea({
        id: "S1",
        pillar: "Industry shifts",
        approach: "educational",
        week1Only: true,
        headline: "LinkedIn carousel shift this week",
        subAngles: ["What changed for B2B carousels"],
      }),
      makeIdea({
        id: "S2",
        pillar: "Pricing & ROI",
        approach: "promotional",
        week1Only: false,
        headline: "Join the waitlist for Q1 onboarding",
        subAngles: ["Waitlist perks and founding pricing"],
      }),
      makeIdea({
        id: "S3",
        pillar: "Launch workflows",
        approach: "educational",
        week1Only: false,
        headline: "Approval gates beat blind autopilot",
        subAngles: ["Sub A: founder trust", "Sub B: review loop"],
      }),
    ];

    const slots: CmoMonthSlot[] = [
      // Week 1 Industry shifts -> takes S1 (week1Only)
      makeSlot("w1-li", {
        date: "2026-12-02",
        channel: "linkedin",
        pillar: "Industry shifts",
        approach: "educational",
      }),
      // Week 3 Industry shifts -> S1 is week1Only AND S3 is a DIFFERENT pillar, so MUST STAY UNASSIGNED!
      makeSlot("w3-li", {
        date: "2026-12-18",
        channel: "linkedin",
        pillar: "Industry shifts",
        approach: "educational",
      }),
      // Promotional Pricing & ROI -> takes S2
      makeSlot("promo-1", {
        date: "2026-12-03",
        channel: "x",
        pillar: "Pricing & ROI",
        approach: "promotional",
      }),
      // Social-proof slot -> MUST ALWAYS STAY UNASSIGNED so Core's proof rotation holds!
      makeSlot("proof-1", {
        date: "2026-12-04",
        channel: "linkedin",
        pillar: "Launch workflows",
        approach: "social-proof",
        seed: "Customer cut planning time by 80%",
      }),
      // Cooldown test: two LinkedIn slots 2 days apart on Launch workflows
      makeSlot("cd-1", {
        date: "2026-12-02",
        channel: "linkedin",
        pillar: "Launch workflows",
        approach: "educational",
      }),
      makeSlot("cd-2", {
        date: "2026-12-04",
        channel: "linkedin",
        pillar: "Launch workflows",
        approach: "educational",
      }),
      // Cross-channel synergy: X slot on same day CAN use S3!
      makeSlot("cross-x", {
        date: "2026-12-02",
        channel: "x",
        pillar: "Launch workflows",
        approach: "educational",
      }),
    ];

    const assigned = assignStoryBankToSlots(slots, ideas, START);

    expect(assigned.get("w1-li")?.idea.id).toBe("S1");
    // Hard pillar filter: never cross-assigns S3 (Launch workflows) into Industry shifts!
    expect(assigned.has("w3-li")).toBe(false);
    expect(assigned.get("promo-1")?.idea.id).toBe("S2");
    expect(assigned.has("proof-1")).toBe(false);
    expect(assigned.get("cd-1")?.idea.id).toBe("S3");
    expect(assigned.has("cd-2")).toBe(false);
    expect(assigned.get("cross-x")?.idea.id).toBe("S3");
  });

  it("caps every (idea, subAngle) at MAX_SLOTS_PER_SUB_ANGLE and leaves overflow slots unassigned", () => {
    const singleIdea = [
      makeIdea({
        id: "S1",
        subAngles: ["Single sub-angle"],
      }),
    ];
    const channels = [
      "linkedin",
      "x",
      "instagram",
      "tiktok",
      "youtube",
      "facebook",
    ];
    const slots = channels.map((channel, i) =>
      makeSlot(`s-${i}`, { date: "2026-12-02", channel }),
    );

    const assigned = assignStoryBankToSlots(slots, singleIdea, START);
    expect(assigned.size).toBe(CMO_STORY_BANK_MAX_SLOTS_PER_SUB_ANGLE);
  });

  it("seeds both channel cooldowns AND subAngleUses from persisted slotAssignments even when Pass B wrote totally different titles", () => {
    const ideas = [
      makeIdea({
        id: "S1",
        subAngles: ["Only sub-angle"],
      }),
    ];
    // Realistic Pass B titles share ZERO words with idea.headline!
    const existing: Pick<
      CmoCalendarEntry,
      "id" | "date" | "channel" | "title" | "brief" | "status"
    >[] = [
      {
        id: "m-li-1",
        date: "2026-12-02",
        channel: "linkedin",
        title: "Why founders still check every draft",
        brief: "A founder walkthrough before hit-publish",
        status: "idea",
      },
      {
        id: "m-x-1",
        date: "2026-12-02",
        channel: "x",
        title: "No blind autopilot on company accounts",
        brief: "Short X stance",
        status: "idea",
      },
      {
        id: "m-ig-1",
        date: "2026-12-02",
        channel: "instagram",
        title: "Two clicks before anything goes live",
        brief: "Screen clip",
        status: "idea",
      },
    ];
    const persisted = {
      "m-li-1": { ideaId: "S1", subAngleIndex: 0 },
      "m-x-1": { ideaId: "S1", subAngleIndex: 0 },
      "m-ig-1": { ideaId: "S1", subAngleIndex: 0 },
    };

    // Sub-angle 0 already hit cap of 3 across existing entries -> new YouTube slot must stay unassigned!
    const assigned = assignStoryBankToSlots(
      [makeSlot("m-yt-1", { date: "2026-12-20", channel: "youtube" })],
      ideas,
      START,
      existing,
      persisted,
    );
    expect(assigned.has("m-yt-1")).toBe(false);
  });
});

describe("formatChunkStoryThemes", () => {
  it("formats compact themes without buyerTension and deduplicates repeated theme references", () => {
    const idea = makeIdea({
      id: "theme-1",
      sitePaths: ["/pricing"],
      sourceIds: ["i1"],
    });
    const assignments = new Map([
      ["m-1", { idea, subAngleIndex: 0, subAngle: idea.subAngles[0]! }],
      ["m-2", { idea, subAngleIndex: 1, subAngle: idea.subAngles[1]! }],
    ]);
    const header = formatChunkStoryThemes(
      [{ id: "m-1" }, { id: "m-2" }],
      assignments,
    );
    expect(header.match(/^- theme-1 \[/gm)).toHaveLength(1);
    expect(header).not.toContain("Tension:");
    expect(header).toContain("Site: /pricing");
    expect(header).toContain("sourceIds: i1");
    expect(header).toContain("NEVER put theme ids like theme-1");
  });
});

describe("gatherCmoStoryBankExternalSources & persistCmoStoryBank", () => {
  it("expires cached week1Only news themes older than 5 days while preserving evergreen themes", async () => {
    const now = new Date("2026-12-15T00:00:00Z");
    const staleDate = "2026-12-01T00:00:00Z";
    readCmoResearchJson.mockImplementation(
      async (_projectId: string, path: string) => {
        if (path.startsWith("Strategy/story-bank-")) {
          return {
            data: {
              version: 1,
              createdAt: staleDate,
              bigIdeas: [
                makeIdea({ id: "S1", week1Only: true, headline: "Stale news" }),
                makeIdea({
                  id: "S2",
                  week1Only: false,
                  headline: "Evergreen 1",
                }),
                makeIdea({
                  id: "S3",
                  week1Only: false,
                  headline: "Evergreen 2",
                }),
                makeIdea({
                  id: "S4",
                  week1Only: false,
                  headline: "Evergreen 3",
                }),
                makeIdea({
                  id: "S5",
                  week1Only: false,
                  headline: "Evergreen 4",
                }),
              ],
              slotAssignments: { "m-1": { ideaId: "S2", subAngleIndex: 0 } },
            },
            updatedAt: new Date(staleDate),
          };
        }
        return null;
      },
    );

    const sources = await gatherCmoStoryBankExternalSources(
      { projectId: "proj-1", websiteUrl: "https://cmo.xyz" },
      "ver-1",
      now,
    );
    expect(sources.cachedBank?.bigIdeas.map((i) => i.id)).toEqual([
      "S2",
      "S3",
      "S4",
      "S5",
    ]);
    expect(sources.cachedBank?.slotAssignments).toEqual({
      "m-1": { ideaId: "S2", subAngleIndex: 0 },
    });
  });

  it("persists bigIdeas, original createdAt, and slotAssignments without writing rejectedTrivia to owner Drive", async () => {
    cusoDrive.mockResolvedValue({ owner: "test" });
    saveCmoResearchFile.mockResolvedValue("file-1");
    const originalCreatedAt = "2026-12-01T08:00:00.000Z";

    await persistCmoStoryBank({
      cuso: { sokoBotId: "bot-1", projectId: "proj-1", workspaceId: "ws-1" },
      versionId: "ver-1",
      createdAt: originalCreatedAt,
      bigIdeas: [makeIdea()],
      slotAssignments: { "m-1": { ideaId: "theme-1", subAngleIndex: 0 } },
    });

    expect(saveCmoResearchFile).toHaveBeenCalledTimes(1);
    const savedBody = JSON.parse(
      (saveCmoResearchFile.mock.calls[0]?.[2] as Buffer).toString("utf8"),
    ) as Record<string, unknown>;
    expect(savedBody.rejectedTrivia).toBeUndefined();
    expect(savedBody.createdAt).toBe(originalCreatedAt);
    expect(savedBody.slotAssignments).toEqual({
      "m-1": { ideaId: "theme-1", subAngleIndex: 0 },
    });
  });
});

describe("resolveCmoStoryBank", () => {
  const baseCuso = {
    sokoBotId: "bot-1",
    projectId: "proj-1",
    workspaceId: "ws-1",
    businessName: "CMO.xyz",
    websiteUrl: "https://cmo.xyz",
  };
  const emptySources = {
    sitePages: [
      makeSitePage("https://cmo.xyz/pricing", "Starter $99/mo", [
        "Starter $99/mo",
      ]),
    ],
    dailyNewsLines: [],
    competitorLines: [],
    searchQueryLines: [],
    pastWinnerLines: [],
    cachedBank: null,
  };

  it("reuses a cached Story Bank immediately without calling the model", async () => {
    const cachedIdeas = [1, 2, 3, 4].map((n) =>
      makeIdea({ id: `S${n}`, headline: `Idea ${n}` }),
    );
    const result = await resolveCmoStoryBank({
      cuso: baseCuso,
      versionId: "ver-1",
      plan: makePlan(),
      brain: null,
      industry: null,
      sources: {
        ...emptySources,
        cachedBank: {
          createdAt: new Date().toISOString(),
          bigIdeas: cachedIdeas,
          slotAssignments: { "m-1": { ideaId: "S1", subAngleIndex: 0 } },
        },
      },
      slotCount: 40,
      key: "test-key",
    });

    expect(result.costUsd).toBe(0);
    expect(result.bank).toMatchObject({
      cached: true,
      costUsd: 0,
      slotAssignments: { "m-1": { ideaId: "S1", subAngleIndex: 0 } },
    });
    expect(result.bank?.bigIdeas).toHaveLength(4);
    expect(generateText).not.toHaveBeenCalled();
  });

  it("skips Pass A on retries (attempt > 1) or tight wall-clock deadlines when uncached", async () => {
    const retryResult = await resolveCmoStoryBank({
      cuso: baseCuso,
      versionId: "ver-1",
      plan: makePlan(),
      brain: null,
      industry: null,
      sources: emptySources,
      slotCount: 40,
      key: "test-key",
      attempt: 2,
      deadlineAtMs: Date.now() + 200_000,
    });
    expect(retryResult).toEqual({ bank: null, costUsd: 0 });

    const tightResult = await resolveCmoStoryBank({
      cuso: baseCuso,
      versionId: "ver-1",
      plan: makePlan(),
      brain: null,
      industry: null,
      sources: emptySources,
      slotCount: 40,
      key: "test-key",
      attempt: 1,
      deadlineAtMs: Date.now() + CMO_STORY_BANK_MIN_REMAINING_MS - 1_000,
    });
    expect(tightResult).toEqual({ bank: null, costUsd: 0 });
    expect(generateText).not.toHaveBeenCalled();
  });

  it("runs two parallel Pass A tracks, logs warning if one track fails, and records billing usage", async () => {
    expectCoreLog(
      "warn",
      "One Pass A story bank track failed; continuing with partial bank",
    );
    let callNum = 0;
    generateText.mockImplementation(async () => {
      callNum++;
      if (callNum === 1) throw new Error("track A transient timeout");
      return {
        output: {
          rejectedTrivia: ["UTM casing"],
          bigIdeas: [1, 2, 3, 4].map((n) =>
            makeIdea({
              id: `S${n}`,
              headline: `Big Idea ${n}`,
              groundedFacts: ["Starter $99/mo"],
              sitePaths: ["/pricing"],
              sourceIds: [],
            }),
          ),
        },
        usage: { inputTokens: 2000, outputTokens: 1000 },
        providerMetadata: {},
      };
    });

    const result = await resolveCmoStoryBank({
      cuso: baseCuso,
      versionId: "ver-1",
      plan: makePlan(),
      brain: null,
      industry: null,
      sources: emptySources,
      slotCount: 40,
      key: "cmo-month-calendar:ver-1:steady:1",
      attempt: 1,
      deadlineAtMs: Date.now() + 210_000,
    });

    expect(generateText).toHaveBeenCalledTimes(2);
    expect(result.bank).not.toBeNull();
    expect(result.bank?.cached).toBe(false);
    expect(result.bank?.bigIdeas).toHaveLength(4);
    expect(result.costUsd).toBeGreaterThan(0);
    expect(recordSokoBotCheckUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        sokoBotId: "bot-1",
        key: "cmo-month-calendar:ver-1:steady:1:story-bank:b",
      }),
    );
  });

  it("preserves Pass A costUsd and logs warning when sanitized output has fewer than 4 valid ideas", async () => {
    expectCoreLog(
      "warn",
      "Story bank produced too few verified ideas; falling back",
    );
    generateText.mockResolvedValue({
      output: {
        rejectedTrivia: [],
        bigIdeas: [
          makeIdea({
            id: "S1",
            pillar: "Launch workflows",
            headline: "Only valid idea",
            groundedFacts: [],
            sitePaths: [],
            sourceIds: [],
          }),
        ],
      },
      usage: { inputTokens: 1500, outputTokens: 500 },
      providerMetadata: {},
    });

    const result = await resolveCmoStoryBank({
      cuso: baseCuso,
      versionId: "ver-1",
      plan: makePlan(),
      brain: null,
      industry: null,
      sources: emptySources,
      slotCount: 40,
      key: "test-key",
      attempt: 1,
      deadlineAtMs: Date.now() + 210_000,
    });

    expect(result.bank).toBeNull();
    expect(result.costUsd).toBeGreaterThan(0);
  });

  it("fails open cleanly with a warning when both Pass A tracks throw", async () => {
    expectCoreLog(
      "warn",
      "Story bank synthesis failed; falling back to direct calendar planning",
    );
    generateText.mockRejectedValue(new Error("timeout"));

    const result = await resolveCmoStoryBank({
      cuso: baseCuso,
      versionId: "ver-1",
      plan: makePlan(),
      brain: null,
      industry: null,
      sources: emptySources,
      slotCount: 40,
      key: "test-key",
      attempt: 1,
      deadlineAtMs: Date.now() + 210_000,
    });

    expect(result).toEqual({ bank: null, costUsd: 0 });
  });

  it("never truncates coreStance mid-word and preserves full two-sentence stances up to 260 chars", () => {
    const twoSentenceStance =
      "Technical teams should not have to replace their existing agents to adopt Cuso. Connect them through CLI and MCP, use the terminal to inspect the calendar, and keep publishing approval with the founder.";
    const overlongStance =
      "First sentence explains the core workflow clearly for technical teams adopting Cuso across six channels. Second sentence explains how every agent reads one shared Brand Brain and calendar from the terminal. Third sentence pushes past the 260-character budget with trailing extra commentary about approvals.";

    const sanitized = sanitizeCmoStoryBank(
      {
        rejectedTrivia: [],
        bigIdeas: [
          makeIdea({
            id: "S1",
            headline: "Keep Your Stack and Your Veto",
            coreStance: twoSentenceStance,
            groundedFacts: [],
            sitePaths: [],
            sourceIds: [],
          }),
          makeIdea({
            id: "S2",
            headline: "Share Context Across Every Agent",
            coreStance: overlongStance,
            groundedFacts: [],
            sitePaths: [],
            sourceIds: [],
          }),
        ],
      },
      {
        plan: makePlan(),
        knownSitePaths: new Set(),
        knownResearchIds: new Set(),
      },
    );

    expect(sanitized.bigIdeas[0]?.coreStance).toBe(twoSentenceStance);
    const trimmed = sanitized.bigIdeas[1]?.coreStance ?? "";
    expect(trimmed.length).toBeLessThanOrEqual(260);
    // Snaps cleanly at sentence boundary rather than chopping mid-word.
    expect(trimmed).toMatch(/\.$/);
    expect(trimmed).toContain("from the terminal.");
    expect(trimmed).not.toContain("Third sentence");
  });

  it("allocates >= 16k output tokens for DeepSeek reasoning headroom and filters off-scope ecosystems", () => {
    expect(CMO_STORY_BANK_MAX_OUTPUT_TOKENS).toBeGreaterThanOrEqual(16_000);
    expect(CMO_STORY_BANK_SYSTEM).toContain(
      "unsupported ecosystem, platform, blockchain, token standard",
    );
    expect(CMO_STORY_BANK_SYSTEM).toContain(
      "narrow foreign/regional regulatory fees or registries",
    );
  });

  it("matches and filters rejected industry trivia by explicit id, rare code, or distinctive token overlap without dropping kept sources", () => {
    const items = [
      {
        id: "i1",
        point: "Seed founders spend under three hours a week on distribution.",
        sourceTitle: "Founder Survey",
      },
      {
        id: "i3",
        point: "Capitalized utm_campaign tags split GA4 attribution rows.",
        sourceTitle: "GA4 Guide",
      },
      {
        id: "i5",
        point: "South Africa NCC opt-out spam registry charges R2,574.",
        sourceTitle: "NCC Tariff",
      },
      {
        id: "i8",
        point: "Keep offline conversion CSV export headers under 64 bytes.",
        sourceTitle: "Ads Docs",
      },
      {
        id: "i9",
        point:
          "Cardano minting fees stay predictable for creators launching collections.",
        sourceTitle: "Ecosystem Report",
      },
    ];
    const rejected = findRejectedCmoIndustryIds(
      items,
      [
        "GA4 utm_campaign parameter casing hygiene",
        "South Africa NCC opt-out spam registry fee of R2,574",
        "Offline CSV export headers (i8)",
        "Intel Core i9 workstation benchmarks for creators launching minting tools",
      ],
      new Set(["i1"]),
    );
    expect(rejected.sort()).toEqual(["i3", "i5", "i8"]);
    expect(
      filterRejectedCmoIndustryItems(items, rejected).map((i) => i.id),
    ).toEqual(["i1", "i9"]);
  });
});
