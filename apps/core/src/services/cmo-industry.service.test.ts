import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  searchExa: vi.fn(),
  cusoDrive: vi.fn(),
  saveCmoResearchFile: vi.fn(),
  recordSokoBotCheckUsage: vi.fn(),
  marketingStrategyFindFirst: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    marketingStrategy: {
      findFirst: mocks.marketingStrategyFindFirst,
    },
  },
}));
vi.mock("ai", async (actual) => ({
  ...(await actual<typeof import("ai")>()),
  generateText: mocks.generateText,
}));
vi.mock("@/lib/soko-bot/exa", () => ({
  searchExa: mocks.searchExa,
}));
vi.mock("@/services/cuso-project-files.service", () => ({
  cusoDrive: mocks.cusoDrive,
}));
vi.mock("@/services/cmo-brand-media.service", async (actual) => ({
  ...(await actual<typeof import("@/services/cmo-brand-media.service")>()),
  readCmoResearchJson: vi.fn(async () => null),
  saveCmoResearchFile: mocks.saveCmoResearchFile,
}));
vi.mock("@/services/soko-bot-billing.service", () => ({
  recordSokoBotCheckUsage: mocks.recordSokoBotCheckUsage,
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: vi.fn(),
}));

import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import {
  CMO_INDUSTRY_BUCKETS,
  CMO_INDUSTRY_COVERAGE_SYSTEM,
  CMO_INDUSTRY_MAX_ITEMS,
  CMO_INDUSTRY_PLAN_SYSTEM,
  CMO_INDUSTRY_RESEARCH_VERSION,
  CMO_INDUSTRY_SYNTHESIS_SYSTEM,
  type CmoIndustryItem,
  type CmoIndustryResearch,
  cmoCleanMainTopics,
  cmoIndustryBalancedSlice,
  cmoIndustryContext,
  cmoIndustryDue,
  cmoIndustryFromAnswer,
  cmoIndustryNote,
  cmoIndustryPillarProblems,
  cmoMergeResults,
  cmoReadsIndustry,
  compactBrandEvidenceForPillars,
  deduplicateIndustryItems,
  isStaleIndustryItem,
  researchCmoIndustry,
  resolveIndustryLocale,
} from "./cmo-industry.service";
import {
  cmoPillarFactProblems,
  cmoTopicPillarFacts,
} from "./cmo-plan-review.service";

const result = (id: string, url: string, publishedDate?: string) => ({
  id,
  title: `Title ${id}`,
  url,
  passages: [],
  ...(publishedDate ? { publishedDate } : {}),
});

it("makes room for verified team, buyer and site evidence alongside product lists", () => {
  const many = Array.from({ length: 12 }, (_, i) => String(i));
  const evidence = compactBrandEvidenceForPillars(
    {
      products: many.map((i) => "Product " + i),
      offers: many.map((name) => ({ name })),
      voiceOfCustomer: many.map((quote) => ({ quote })),
      profile: {
        team: {
          findings: [
            { point: "Possible hire", evidence: "inference" },
            {
              point: "Founder hosts a weekly open workshop",
              evidence: "fact",
              confidence: "high",
            },
          ],
        },
        buyers: { answer: "Studios ask about waste" },
        useCases: { answer: "Old claim", fix: { fixed: false } },
      },
    } as never,
    many.map((i) => "Site note " + i),
  );
  expect(evidence).toHaveLength(24);
  const points = evidence.map((item) => item.point);
  expect(points).toContain("Founder hosts a weekly open workshop");
  expect(points).toContain("Studios ask about waste");
  expect(points).toContain("Site note 0");
  expect(points).not.toContain("Old claim");
  expect(points).not.toContain("Possible hire");
});

describe("cmoIndustryDue", () => {
  const research = (researchedAt: string, items = 1) => ({
    version: CMO_INDUSTRY_RESEARCH_VERSION,
    researchedAt,
    items: Array.from({ length: items }, () => ({}) as never),
  });

  it("refreshes invalid and future-dated snapshots", () => {
    const now = new Date("2026-11-23T10:00:00Z");
    expect(cmoIndustryDue(research("not-a-date"), now)).toBe(true);
    expect(cmoIndustryDue(research("2027-03-01T00:00:00Z"), now)).toBe(true);
  });

  it("researches a Cuso that has none, and again from the 25th", () => {
    expect(cmoIndustryDue(null, new Date("2026-11-23T10:00:00Z"))).toBe(true);
    const nov23 = research("2026-11-23T10:00:00Z");
    expect(cmoIndustryDue(nov23, new Date("2026-11-24T10:00:00Z"))).toBe(false);
    expect(cmoIndustryDue(nov23, new Date("2026-11-25T00:00:00Z"))).toBe(true);
    const nov25 = research("2026-11-25T08:00:00Z");
    expect(cmoIndustryDue(nov25, new Date("2026-11-27T09:00:00Z"))).toBe(false);
    expect(cmoIndustryDue(nov25, new Date("2026-12-24T09:00:00Z"))).toBe(false);
    expect(cmoIndustryDue(nov25, new Date("2026-12-25T09:00:00Z"))).toBe(true);
  });

  // NMKR (2026-11-23): its 11:10 research predated the Haiku plan, and a new
  // strategy reused it.
  it("researches again when the research code is newer than the saved one", () => {
    const now = new Date("2026-11-23T12:00:00Z");
    const { version: _, ...unstamped } = research("2026-11-23T11:10:00Z");
    expect(cmoIndustryDue(unstamped, now)).toBe(true);
    expect(cmoIndustryDue({ ...unstamped, version: 1 }, now)).toBe(true);
    expect(cmoIndustryDue(research("2026-11-23T11:10:00Z"), now)).toBe(false);
  });

  it("tries an empty research again after six hours", () => {
    const empty = research("2026-11-23T10:00:00Z", 0);
    expect(cmoIndustryDue(empty, new Date("2026-11-23T15:00:00Z"))).toBe(false);
    expect(cmoIndustryDue(empty, new Date("2026-11-23T16:00:00Z"))).toBe(true);
  });
});

describe("cmoIndustryFromAnswer", () => {
  it("keeps only items with a real result as source, with its address and date", () => {
    const found = cmoIndustryFromAnswer({
      results: [
        result("r1", "https://news.example/a", "2026-11-10"),
        result("r2", "https://blog.example/b"),
      ],
      answer: {
        items: [
          {
            kind: "news",
            topic: "Cardano",
            point: "Cardano fees fell.",
            source: "r1",
          },
          { kind: "trend", topic: "NFTs", point: "Made up.", source: "r9" },
          {
            kind: "problem",
            topic: "NFTs",
            point: "Launches fail on demand.",
            source: "r2",
          },
          {
            kind: "problem",
            topic: "NFTs",
            point: "Launches fail on demand.",
            source: "r2",
          },
        ],
        topics: [
          { name: "Launch demand", why: "What sells out", items: [2, 3, 4] },
          { name: "Nothing", why: "Rests on no kept item", items: [2] },
        ],
      },
    });
    expect(found.items).toEqual([
      {
        id: "i1",
        kind: "news",
        point: "Cardano fees fell.",
        date: "2026-11-10",
        sourceTitle: "Title r1",
        sourceUrl: "https://news.example/a",
      },
      {
        id: "i2",
        kind: "problem",
        point: "Launches fail on demand.",
        date: null,
        sourceTitle: "Title r2",
        sourceUrl: "https://blog.example/b",
      },
    ]);
    expect(found.topics).toEqual([
      { name: "Launch demand", why: "What sells out", itemIds: ["i2"] },
    ]);
  });

  it("drops items no main topic covers and tags the rest with theirs", () => {
    const found = cmoIndustryFromAnswer({
      results: [
        result("r1", "https://news.example/a", "2026-11-10"),
        result("r2", "https://shop.example/b"),
      ],
      mainTopics: [
        { name: "NFTs", variants: ["NFT"] },
        { name: "Cardano", variants: ["ADA"] },
      ],
      answer: {
        items: [
          {
            kind: "news",
            topic: "cardano",
            point: "Cardano fees fell.",
            source: "r1",
          },
          {
            kind: "problem",
            topic: "Free shipping",
            point: "Digital items do not count toward free shipping.",
            source: "r2",
          },
        ],
        topics: [],
      },
    });
    expect(found.items.map((item) => [item.point, item.topic])).toEqual([
      ["Cardano fees fell.", "Cardano"],
    ]);
  });
});

describe("the research as Cuso reads it", () => {
  const research: CmoIndustryResearch = {
    version: CMO_INDUSTRY_RESEARCH_VERSION,
    researchedAt: "2026-11-23T10:00:00.000Z",
    industry: "Token launches on Cardano",
    buyer: "Founders launching a token",
    items: [
      {
        id: "i1",
        kind: "news",
        point: "Cardano fees fell.",
        date: "2026-11-10",
        sourceTitle: "News",
        sourceUrl: "https://news.example/a",
      },
    ],
    topics: [
      { name: "Launch costs", why: "What a launch costs", itemIds: ["i1"] },
    ],
  };

  it("gives each item its id, date and source in one line with structured topics", () => {
    expect(cmoIndustryContext(research)).toEqual({
      researchedAt: "2026-11-23",
      industry: "Token launches on Cardano",
      buyer: "Founders launching a token",
      items: [
        "i1 · news · 2026-11-10 · Cardano fees fell. (source: News, https://news.example/a)",
      ],
      topics: [
        {
          name: "Launch costs",
          why: "What a launch costs",
          itemIds: ["i1"],
        },
      ],
    });
    expect(cmoIndustryNote(research)).toContain(
      "- i1 (2026-11-10): Cardano fees fell. [News](https://news.example/a)",
    );
  });

  it("never restores topic references when no cited item was selected", () => {
    const ctx = cmoIndustryContext({
      ...research,
      items: Array.from({ length: 25 }, (_, i) => ({
        ...research.items[0]!,
        id: "i" + (i + 1),
      })),
      topics: [{ name: "Fees", why: "Examples", itemIds: ["i25"] }],
    });
    expect(ctx.items).toHaveLength(24);
    expect(ctx.topics).toEqual([]);
  });

  it("is read by cmo-v21 only", () => {
    expect(cmoReadsIndustry("cmo-v21")).toBe(true);
    expect(cmoReadsIndustry("cmo-v20")).toBe(false);
  });
});

describe("cmo-v21's pillar check", () => {
  it("names a pillar that is a step of using the product", async () => {
    const counted = await cmoTopicPillarFacts(
      {
        pillars: [
          { name: "Choose Minting Setup", share: 50 },
          { name: "Launch demand", share: 50 },
        ],
        offer: null as never,
      },
      [
        { id: "i1", point: "a" },
        { id: "i2", point: "b" },
        { id: "i3", point: "c" },
      ],
      async () => ({
        output: {
          pillars: [
            { id: "p1", itemIds: ["i1"], productStep: true },
            { id: "p2", itemIds: ["i1", "i2", "i3"], productStep: false },
          ],
        } as never,
        costUsd: 0.001,
      }),
    );
    const problems = cmoPillarFactProblems(counted.pillars, "industry");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /"Choose Minting Setup" is a step of using the product/,
    );
  });

  it("counts a thin topic against the industry research", () => {
    expect(
      cmoPillarFactProblems(
        [
          { name: "A", share: 50, facts: ["a"] },
          { name: "B", share: 50, facts: ["b", "c", "d"] },
        ],
        "industry",
      )[0],
    ).toMatch(/"A" rests on one fact from the industry research/);
  });

  it("defers non-software physical/local brands to Brand Brain and site-page pillar checks", async () => {
    const result = await cmoIndustryPillarProblems(
      "project-1",
      {
        pillars: [{ name: "Wood-fired sourdough", share: 50 }],
        offer: undefined,
      },
      {
        summary: "Artisan sourdough bakery and cafe in Zurich.",
        products: ["Wood-fired sourdough", "Morning pastries"],
        offers: [],
        voice: { tone: "Warm.", do: [], dont: [], examples: [] },
        audience: [],
        competitors: [],
        alternatives: [],
        channels: [],
        questions: [],
        profile: {},
      },
    );
    expect(result).toBeNull();
  });
});

// Owner, 2026-11-24: NMKR's research leaned on MiCA and tokenized funds; it
// should start from the buyer's own job and fill what it misses.
describe("research of the buyer's job", () => {
  it("plans from the job, keeps what touches it and checks coverage", () => {
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("the buyer's own job");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("their own ecosystem");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("local_smb");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("dtc_ecommerce");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("news_shifts");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("buyer_debates");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("practical_craft");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("stats_benchmarks");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("strategic buyer outcomes");
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain("support-FAQ troubleshooting");
    expect(CMO_INDUSTRY_SYNTHESIS_SYSTEM).toContain(
      "Keep only items that touch the buyer's day-to-day job",
    );
    expect(CMO_INDUSTRY_SYNTHESIS_SYSTEM).toContain(
      "unless the buyers are institutions",
    );
    expect(CMO_INDUSTRY_SYNTHESIS_SYSTEM).toContain(
      "unsupported platform, chain, or ecosystem",
    );
    expect(CMO_INDUSTRY_SYNTHESIS_SYSTEM).toContain(
      "chain-agnostic buyer, creator, and brand strategy insights",
    );
    expect(CMO_INDUSTRY_SYNTHESIS_SYSTEM).not.toContain("Write in English.");
    expect(CMO_INDUSTRY_COVERAGE_SYSTEM).toContain("At most four searches");
    expect(CMO_INDUSTRY_RESEARCH_VERSION).toBe(7);
  });

  it("keeps searches, items and gap searches inside the brand's main topics without a minimum count", () => {
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain(
      "mainTopics: the 2 to 5 subjects",
    );
    expect(CMO_INDUSTRY_PLAN_SYSTEM).toContain(
      "Every query sits inside at least one main topic",
    );
    expect(CMO_INDUSTRY_SYNTHESIS_SYSTEM).toContain(
      "Drop every item that no main topic covers",
    );
    expect(CMO_INDUSTRY_SYNTHESIS_SYSTEM).toContain("never pad it");
    expect(CMO_INDUSTRY_COVERAGE_SYSTEM).toContain(
      "Never widen to a neighbouring field",
    );
    expect(CMO_INDUSTRY_COVERAGE_SYSTEM).not.toContain("80-120");
  });

  it("cleans the plan's main topics: trimmed, unique, capped at five", () => {
    expect(
      cmoCleanMainTopics([
        { name: " NFTs ", variants: ["NFT", "nfts", "NFT", " "] },
        { name: "nfts", variants: [] },
        { name: "Cardano", variants: ["ADA"] },
        { name: "Midnight", variants: [] },
        { name: "A", variants: [] },
        { name: "B", variants: [] },
        { name: "C", variants: [] },
        { name: "", variants: ["x"] },
      ]),
    ).toEqual([
      { name: "NFTs", variants: ["NFT"] },
      { name: "Cardano", variants: ["ADA"] },
      { name: "Midnight", variants: [] },
      { name: "A", variants: [] },
      { name: "B", variants: [] },
    ]);
  });

  it("numbers a gap round's results on from the first, each canonical address once", () => {
    const first = cmoMergeResults(
      [],
      [
        {
          title: "A",
          url: "https://a.example/post?utm_source=x",
          passages: [],
        },
        { title: "A again", url: "https://a.example/post/#top", passages: [] },
      ],
    );
    expect(first.map((result) => result.id)).toEqual(["r1"]);
    const both = cmoMergeResults(first, [
      { title: "A dup", url: "https://a.example/post", passages: [] },
      { title: "Case path", url: "https://a.example/Post", passages: [] },
      { title: "B", url: "https://b.example/", passages: [] },
    ]);
    expect(both.map((result) => `${result.id} ${result.url}`)).toEqual([
      "r1 https://a.example/post?utm_source=x",
      "r2 https://a.example/Post",
      "r3 https://b.example/",
    ]);
  });
});

describe("localized deep multi-angle industry pool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cusoDrive.mockResolvedValue({ folderId: "folder-1" });
    mocks.saveCmoResearchFile.mockResolvedValue(undefined);
    mocks.recordSokoBotCheckUsage.mockResolvedValue(undefined);
    mocks.marketingStrategyFindFirst.mockResolvedValue(null);
  });

  it("resolves locale from contentLanguage, website ccTLD/path, and Brand Brain language", () => {
    expect(
      resolveIndustryLocale({
        brain: {
          summary:
            "Unsere Bäckerei backt frisches Sauerteigbrot für Kunden in Zürich und der Schweiz.",
          audience: ["Familien und Berufstätige in Zürich"],
          profile: {},
        },
        websiteUrl: "https://sauerteig-zurich.ch",
      }),
    ).toEqual({ language: "German", geography: "Switzerland" });

    expect(
      resolveIndustryLocale({
        brain: {
          summary: "Modern developer API platform.",
          audience: ["Engineers"],
          profile: {},
        },
        websiteUrl: "https://api-tool.example/fr/docs",
        contentLanguage: "Spanish",
      }),
    ).toEqual({ language: "Spanish", geography: null });
  });

  it("deduplicates cross-bucket near-duplicates, interleaves across four buckets, and remaps topic itemIds", () => {
    const raw: CmoIndustryItem[] = [
      {
        id: "news_shifts:i1",
        kind: "news",
        bucket: "news_shifts",
        point:
          "Specialty coffee bean prices climbed 18 percent in Q4 across European roasters.",
        date: "2026-11-12",
        sourceTitle: "Trade Wire",
        sourceUrl: "https://trade.example/coffee-q4",
      },
      {
        id: "stats_benchmarks:i1",
        kind: "trend",
        bucket: "stats_benchmarks",
        point:
          "Specialty coffee bean prices climbed 18 percent in Q4 across European roasters!",
        date: "2026-11-12",
        sourceTitle: "Trade Wire",
        sourceUrl: "https://trade.example/coffee-q4?utm_medium=social",
      },
      {
        id: "buyer_debates:i1",
        kind: "problem",
        bucket: "buyer_debates",
        point:
          "Home baristas debate conical versus flat burrs for light-roast filter extraction clarity.",
        date: null,
        sourceTitle: "Brew Forum",
        sourceUrl: "https://brew.example/burrs",
      },
      {
        id: "practical_craft:i1",
        kind: "problem",
        bucket: "practical_craft",
        point:
          "Resting light-roast espresso beans 10 days after roasting prevents channeling and sour shots.",
        date: null,
        sourceTitle: "Roast Craft",
        sourceUrl: "https://craft.example/resting",
      },
      {
        id: "stats_benchmarks:i2",
        kind: "trend",
        bucket: "stats_benchmarks",
        point:
          "Survey of 2,400 Swiss coffee buyers shows 64 percent now brew whole beans at home daily.",
        date: "2026-10-01",
        sourceTitle: "Swiss Coffee Report",
        sourceUrl: "https://report.example/swiss-coffee",
      },
    ];

    const deduped = deduplicateIndustryItems(raw, [
      {
        name: "Bean economics",
        why: "Roast costs and home demand",
        itemIds: ["stats_benchmarks:i1", "stats_benchmarks:i2"],
      },
    ]);

    expect(deduped.items).toHaveLength(4);
    expect(deduped.items.map((item) => item.id)).toEqual([
      "i1",
      "i2",
      "i3",
      "i4",
    ]);
    expect(deduped.topics).toEqual([
      {
        name: "Bean economics",
        why: "Roast costs and home demand",
        itemIds: ["i1", "i4"],
      },
    ]);
  });

  it("balances compact context slices and full-length pools evenly across all four buckets", () => {
    const items: CmoIndustryItem[] = CMO_INDUSTRY_BUCKETS.flatMap((bucket) =>
      Array.from({ length: 25 }, (_, index) => ({
        id: `${bucket}-${index + 1}`,
        kind: "trend" as const,
        bucket,
        point: `Distinct ${bucket} insight number ${index + 1} with unique token alpha${index}`,
        date: null,
        sourceTitle: "Source",
        sourceUrl: `https://example.test/${bucket}/${index}`,
      })),
    );
    const slice = cmoIndustryBalancedSlice(items, 24);
    expect(slice).toHaveLength(24);
    for (const bucket of CMO_INDUSTRY_BUCKETS) {
      expect(slice.filter((item) => item.bucket === bucket)).toHaveLength(6);
    }

    // Even when limit >= items.length (e.g. maxItems = 120 or full pool), items interleave across buckets.
    const fullInterleaved = cmoIndustryBalancedSlice(items, 120);
    expect(fullInterleaved).toHaveLength(100);
    for (const bucket of CMO_INDUSTRY_BUCKETS) {
      expect(
        fullInterleaved.slice(0, 60).filter((item) => item.bucket === bucket),
      ).toHaveLength(15);
    }

    // cmoIndustryContext scopes topic itemIds to those present in the 24-item slice.
    const ctx = cmoIndustryContext({
      version: CMO_INDUSTRY_RESEARCH_VERSION,
      researchedAt: "2026-11-28T10:00:00Z",
      industry: "Coffee",
      buyer: "Home baristas",
      items: fullInterleaved.map((item, idx) => ({
        ...item,
        id: `i${idx + 1}`,
      })),
      topics: [
        {
          name: "Visible topic",
          why: "Has sliced items",
          itemIds: ["i1", "i99"],
        },
        {
          name: "Hidden topic",
          why: "Only past 24",
          itemIds: ["i80", "i81"],
        },
      ],
    });
    expect(ctx.items).toHaveLength(24);
    expect(ctx.topics).toEqual([
      {
        name: "Visible topic",
        why: "Has sliced items",
        itemIds: ["i1"],
      },
    ]);
  });

  it("avoids false non-English locale detection on English brands, supports English on local ccTLDs, Unicode markers, and BCP-47 paths", () => {
    expect(
      resolveIndustryLocale({
        brain: {
          summary:
            "Cloud billing at $29 per seat per month, up to 1000 events per second.",
          audience: ["Engineering leaders"],
          profile: {},
        },
        websiteUrl: "https://acme.com",
        contentLanguage: null,
      }),
    ).toEqual({ language: "English", geography: null });

    expect(
      resolveIndustryLocale({
        brain: {
          summary:
            "Founded by MIT alumni; MIT licensed SDK built for MIT researchers.",
          audience: ["Developers and clients"],
          profile: {},
        },
        websiteUrl: "https://devtools.io",
        contentLanguage: null,
      }),
    ).toEqual({ language: "English", geography: null });

    // Clearly English Brand Brain on .ch stays English while keeping Switzerland geography.
    expect(
      resolveIndustryLocale({
        brain: {
          summary:
            "We build cloud developer tooling for engineering teams across Europe and North America.",
          audience: ["Software engineers and CTOs"],
          profile: {},
        },
        websiteUrl: "https://acme.ch",
        contentLanguage: null,
      }),
    ).toEqual({ language: "English", geography: "Switzerland" });

    // Non-ASCII Unicode word boundaries match Austrian/French/Italian markers cleanly.
    expect(
      resolveIndustryLocale({
        brain: {
          summary: "Höchste Qualität in Österreich und Deutschland.",
          audience: [],
          profile: {},
        },
        websiteUrl: "https://example.com",
        contentLanguage: null,
      }).language,
    ).toBe("German");

    // BCP-47 locale path prefixes resolve their language subtag.
    expect(
      resolveIndustryLocale({
        brain: { summary: "Craft coffee", audience: [], profile: {} },
        websiteUrl: "https://roastery.com/de-ch/shop",
        contentLanguage: null,
      }),
    ).toEqual({ language: "German", geography: null });
  });

  it("throws instead of overwriting Drive with empty items when all bucket syntheses fail or budget is exhausted", async () => {
    mocks.marketingStrategyFindFirst.mockResolvedValue(null);
    mocks.searchExa.mockResolvedValue({
      results: [
        {
          title: "Article",
          url: "https://example.com/1",
          publishedDate: "2026-11-20",
          passages: ["Real passage"],
        },
      ],
      costUsd: 0.005,
    });
    const brain = {
      summary: "We build cloud developer tooling for engineering teams.",
      voice: { tone: "Clear", do: [], dont: [], examples: [] },
      audience: ["Engineers"],
      products: ["CLI"],
      offers: [],
      competitors: [],
      alternatives: [],
      channels: [],
      profile: {},
      questions: [],
    };
    const planOutput = {
      output: {
        mainTopics: [{ name: "DevOps", variants: ["CI", "deploys"] }],
        job: {
          goal: "Ship faster",
          success: "Reliable deploys",
          struggles: "Flaky CI",
          ecosystem: "DevOps",
        },
        industry: "DevOps",
        buyer: "Platform engineers",
        language: "English",
        geography: null,
        archetype: "dev_tools",
        searches: CMO_INDUSTRY_BUCKETS.map((bucket) => ({
          part: "new",
          bucket,
          query: `devops ${bucket}`,
          recent: false,
        })),
      },
      usage: { inputTokens: 100, outputTokens: 100 },
      providerMetadata: {},
    };

    mocks.generateText.mockResolvedValueOnce(planOutput);
    for (const _bucket of CMO_INDUSTRY_BUCKETS)
      mocks.searchExa.mockRejectedValueOnce(new Error("offline"));
    await expect(
      researchCmoIndustry({
        sokoBotId: "bot-offline",
        projectId: "proj-offline",
        workspaceId: "ws-offline",
        businessName: "DevCo",
        websiteUrl: "https://devco.ch",
        brandBrain: brain,
      } as never),
    ).rejects.toThrow("offline");
    expect(mocks.saveCmoResearchFile).not.toHaveBeenCalled();

    // Total round-1 synthesis failure throws instead of writing empty items:[] to Drive.
    let call = 0;
    mocks.generateText.mockImplementation(async () => {
      call += 1;
      if (call === 1) return planOutput;
      throw new Error("transient 503");
    });
    await expect(
      researchCmoIndustry(
        {
          sokoBotId: "bot-err",
          projectId: "proj-err",
          workspaceId: "ws-err",
          businessName: "DevCo",
          websiteUrl: "https://devco.ch",
          brandBrain: brain,
        } as never,
        new Date("2026-11-28T10:00:00Z"),
      ),
    ).rejects.toThrow("transient 503");
    expect(mocks.saveCmoResearchFile).not.toHaveBeenCalled();

    // Planner received contentLanguage: null + languageHint: "English" when no strategy set it.
    const planPrompt = JSON.parse(
      mocks.generateText.mock.calls[0]![0].prompt as string,
    ) as {
      contentLanguage: string | null;
      languageHint: string;
      geographyHint: string | null;
    };
    expect(planPrompt.contentLanguage).toBeNull();
    expect(planPrompt.languageHint).toBe("English");
    expect(planPrompt.geographyHint).toBe("Switzerland");

    // Fatal AiGatewayBudgetError propagates immediately even on partial failure.
    let call2 = 0;
    mocks.generateText.mockImplementation(async () => {
      call2 += 1;
      if (call2 === 1) return planOutput;
      if (call2 === 2) throw new AiGatewayBudgetError();
      return {
        output: {
          items: [
            {
              kind: "trend",
              topic: "DevOps",
              point:
                "Teams adopt ephemeral environments to cut CI flake by 40%.",
              source: "r1",
            },
          ],
          topics: [{ name: "CI reliability", why: "Cuts flake", items: [1] }],
        },
        usage: { inputTokens: 100, outputTokens: 100 },
        providerMetadata: {},
      };
    });
    await expect(
      researchCmoIndustry(
        {
          sokoBotId: "bot-budget",
          projectId: "proj-budget",
          workspaceId: "ws-budget",
          businessName: "DevCo",
          websiteUrl: "https://devco.com",
          brandBrain: brain,
        } as never,
        new Date("2026-11-28T10:00:00Z"),
      ),
    ).rejects.toBeInstanceOf(AiGatewayBudgetError);
    expect(mocks.saveCmoResearchFile).not.toHaveBeenCalled();
  });

  it("runs localized 4-bucket synthesis to build a 100-item pool for a non-English local SMB", async () => {
    mocks.marketingStrategyFindFirst.mockResolvedValue({
      plan: { contentLanguage: "German" },
    });
    let searchCounter = 0;
    mocks.searchExa.mockImplementation(async ({ query }: { query: string }) => {
      searchCounter += 1;
      return {
        results: Array.from({ length: 4 }, (_, index) => ({
          title: `Artikel ${searchCounter}-${index + 1}`,
          url: `https://quelle.ch/${searchCounter}/${index + 1}`,
          publishedDate: "2026-11-15",
          passages: [`${query} Befund ${searchCounter}-${index + 1}`],
        })),
        costUsd: 0.01,
      };
    });

    mocks.generateText.mockImplementation(
      async ({ prompt }: { prompt: string }) => {
        const parsed = JSON.parse(prompt) as {
          bucket?: (typeof CMO_INDUSTRY_BUCKETS)[number];
          totalItems?: number;
          results?: { id: string }[];
        };
        if (parsed.bucket) {
          const resultIds = (parsed.results ?? []).map((item) => item.id);
          const subjects = [
            "Sauerteigbrot",
            "Mittagsmenüs",
            "Kaffeebohnen",
            "Gemüsekisten",
            "Abendkarte",
            "Tischreservierung",
            "Lieferservice",
            "Käseauswahl",
            "Weinkarte",
            "Küchenpersonal",
            "Lebensmittelabfälle",
            "Sonntagsbrunch",
            "Terrassenplätze",
            "Pflanzenmilch",
            "Tagesfisch",
            "Saisonobst",
            "Allergene",
            "Takeaway",
            "Stammkundschaft",
            "Catering",
            "Kräutergarten",
            "Preiskalkulation",
            "Energiekosten",
            "Barista",
            "Dessertkarte",
            "Wochenmarkt",
          ];
          const angles = [
            "kürzen Wartezeiten",
            "steigern Deckungsbeitrag",
            "prägen Bestellgewohnheiten",
            "drücken Einkaufspreise",
            "fördern Wiederkehr",
            "entlasten Schichtplanung",
            "verbessern Wareneinsatz",
            "verändern Trinkgeldquote",
            "reduzieren Stromverbrauch",
            "erleichtern Lagerhaltung",
            "beeinflussen Bewertungen",
            "verkürzen Zubereitung",
            "vermeiden Retouren",
            "vergrößern Bonwert",
            "schärfen Positionierung",
            "stabilisieren Auslastung",
            "senken Personalfluktuation",
            "verhindern Engpässe",
            "vereinfachen Nachbestellung",
            "erhöhen Weiterempfehlung",
            "klären Herkunftsfragen",
            "modernisieren Kassensystem",
            "optimieren Kühlkette",
            "stärken Nachbarschaftsbezug",
            "beschleunigen Tischwechsel",
            "mindern Überproduktion",
          ];
          const districts = [
            "Seefeld",
            "Wiedikon",
            "Enge",
            "Oerlikon",
            "Altstetten",
            "Hottingen",
            "Wollishofen",
            "Wipkingen",
            "Höngg",
            "Riesbach",
            "Fluntern",
            "Unterstrass",
            "Oberstrass",
          ];
          return {
            output: {
              items: subjects.map((subject, index) => ({
                kind:
                  parsed.bucket === "news_shifts"
                    ? "news"
                    : parsed.bucket === "stats_benchmarks"
                      ? "trend"
                      : "problem",
                topic: "Mittagsküche",
                point: `${subject} ${angles[index]}: Umfrage ${parsed.bucket} in ${districts[index % districts.length]} meldet Faktor ${index + 17}.`,
                source: resultIds[index % resultIds.length]!,
              })),
              topics: [
                {
                  name: `Thema ${parsed.bucket}`,
                  why: `Wichtig für Gäste im Bereich ${parsed.bucket}`,
                  items: [1, 2, 3, 4],
                },
              ],
            },
            usage: { inputTokens: 1000, outputTokens: 800 },
            providerMetadata: {},
          };
        }
        if (typeof parsed.totalItems === "number") {
          return {
            output: {
              covered: { struggles: true, new: true, success: true },
              gaps: [],
            },
            usage: { inputTokens: 500, outputTokens: 100 },
            providerMetadata: {},
          };
        }
        return {
          output: {
            mainTopics: [
              { name: "Mittagsküche", variants: ["Mittagsmenü", "Lunch"] },
              { name: "Zürich", variants: ["Zürcher"] },
            ],
            job: {
              goal: "Frische regionale Mittagsküche in Zürich entdecken",
              success:
                "Saisonale Zutaten, klare Herkunft und schnelle Mittagspause",
              struggles: "Überfüllte Lokale und intransparente Zutaten",
              ecosystem: "Zürcher Gastronomie und lokale Wochenmärkte",
            },
            industry: "Urbane Gastronomie in Zürich",
            buyer: "Berufstätige Gäste in Zürich",
            language: "German",
            geography: "Zurich, Switzerland",
            archetype: "local_smb",
            searches: CMO_INDUSTRY_BUCKETS.flatMap((bucket) =>
              Array.from({ length: 4 }, (_, index) => ({
                part:
                  bucket === "news_shifts"
                    ? "new"
                    : bucket === "buyer_debates"
                      ? "struggles"
                      : bucket === "practical_craft"
                        ? "success"
                        : "market",
                bucket,
                query: `Zürich Gastronomie ${bucket} Suche ${index + 1}`,
                recent: bucket === "news_shifts",
              })),
            ),
          },
          usage: { inputTokens: 800, outputTokens: 400 },
          providerMetadata: {},
        };
      },
    );

    const research = await researchCmoIndustry(
      {
        sokoBotId: "bot-zh",
        projectId: "proj-zh",
        workspaceId: "ws-zh",
        businessName: "Küche Limmat",
        websiteUrl: "https://kueche-limmat.ch",
        brandBrain: {
          summary:
            "Saisonale Mittagsküche in Zürich mit frischen Zutaten aus der Region.",
          voice: {
            tone: "Herzlich und direkt",
            do: [],
            dont: [],
            examples: [],
          },
          audience: ["Berufstätige in Zürich"],
          products: ["Saisonales Mittagsmenü"],
          offers: [],
          competitors: [],
          alternatives: [],
          channels: [],
          profile: {},
          questions: [],
        },
      } as never,
      new Date("2026-11-28T10:00:00Z"),
    );

    expect(research).not.toBeNull();
    expect(research?.version).toBe(CMO_INDUSTRY_RESEARCH_VERSION);
    expect(research?.language).toBe("German");
    expect(research?.geography).toBe("Zurich, Switzerland");
    expect(research?.archetype).toBe("local_smb");
    expect(research?.items.length).toBeGreaterThanOrEqual(80);
    expect(research?.items.length).toBeLessThanOrEqual(CMO_INDUSTRY_MAX_ITEMS);
    for (const bucket of CMO_INDUSTRY_BUCKETS) {
      expect(
        research?.items.filter((item) => item.bucket === bucket).length,
      ).toBeGreaterThanOrEqual(20);
    }
    // Planner received explicit strategy contentLanguage, languageHint & Switzerland geography hint.
    const planPrompt = JSON.parse(
      mocks.generateText.mock.calls[0]![0].prompt as string,
    ) as {
      contentLanguage: string | null;
      languageHint: string;
      geographyHint: string;
    };
    expect(planPrompt.contentLanguage).toBe("German");
    expect(planPrompt.languageHint).toBe("German");
    expect(planPrompt.geographyHint).toBe("Switzerland");
    // Compact context caps at 24 balanced items while full research holds 100+.
    expect(cmoIndustryContext(research!).items).toHaveLength(24);
    // Main topics are saved, reach every synthesis call and tag each item.
    expect(research?.mainTopics?.map((topic) => topic.name)).toEqual([
      "Mittagsküche",
      "Zürich",
    ]);
    expect(research?.items.every((item) => item.topic === "Mittagsküche")).toBe(
      true,
    );
    const synthesisPrompt = mocks.generateText.mock.calls
      .map((call) => JSON.parse(call[0].prompt as string))
      .find((prompt: { bucket?: string }) => prompt.bucket) as {
      mainTopics: { name: string }[];
    };
    expect(synthesisPrompt.mainTopics.map((topic) => topic.name)).toEqual([
      "Mittagsküche",
      "Zürich",
    ]);
    expect(cmoIndustryContext(research!).mainTopics).toBe(
      "Mittagsküche (Mittagsmenü, Lunch); Zürich (Zürcher)",
    );
  });

  it("drops stale dated news and stats_benchmarks items while keeping recent stats and evergreen craft items", () => {
    const now = new Date("2026-12-06T00:00:00Z");

    expect(
      isStaleIndustryItem(
        {
          kind: "trend",
          bucket: "stats_benchmarks",
          point: "Ethereum average fee hit $200.27 on May 1, 2022.",
          date: "2026-06-01",
        },
        now,
      ),
    ).toBe(true);

    expect(
      isStaleIndustryItem(
        {
          kind: "news",
          bucket: "news_shifts",
          point: "Legacy fee report published in 2024.",
          date: "2024-05-01",
        },
        now,
      ),
    ).toBe(true);

    expect(
      isStaleIndustryItem(
        {
          kind: "trend",
          bucket: "stats_benchmarks",
          point:
            "Q3 2026 survey shows 68% of teams prefer predictable per-mint pricing.",
          date: "2026-09-15",
        },
        now,
      ),
    ).toBe(false);

    expect(
      isStaleIndustryItem(
        {
          kind: "problem",
          bucket: "practical_craft",
          point:
            "Test metadata links before publishing so collectors never see broken art.",
          date: "2023-04-01",
        },
        now,
      ),
    ).toBe(false);

    const filtered = cmoIndustryFromAnswer({
      bucket: "stats_benchmarks",
      now,
      results: [
        {
          id: "r1",
          url: "https://example.com/old-2022",
          title: "Old 2022 spike",
          publishedDate: "2022-05-02",
          passages: [],
        },
        {
          id: "r2",
          url: "https://example.com/fresh-2026",
          title: "Fresh 2026 benchmark",
          publishedDate: "2026-08-10",
          passages: [],
        },
      ],
      answer: {
        items: [
          {
            kind: "trend",
            topic: "Minting",
            point: "Average gas fee hit $200.27 on May 1, 2022.",
            source: "r1",
          },
          {
            kind: "trend",
            topic: "Minting",
            point:
              "2026 benchmark: fixed per-mint pricing cuts launch budgeting errors by 40%.",
            source: "r2",
          },
        ],
        topics: [
          {
            name: "Minting economics",
            why: "Helps teams budget launches.",
            items: [1, 2],
          },
        ],
      },
    });

    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]?.id).toBe("i1");
    expect(filtered.items[0]?.sourceUrl).toBe("https://example.com/fresh-2026");
    expect(filtered.topics[0]?.itemIds).toEqual(["i1"]);
  });
});
