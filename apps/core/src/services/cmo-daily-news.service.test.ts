import { describe, expect, it, onTestFinished, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import {
  buildDailyNewsPacket,
  buildDailyNewsQueries,
  CMO_DAILY_NEWS_GROUNDING_MAX_AGE_MS,
  filterDailyNewsCandidates,
  formatDailyNewsPacket,
  readRecentCmoDailyNewsFacts,
  readRecentCmoDailyNewsLines,
} from "./cmo-daily-news.service";

const hoisted = vi.hoisted(() => ({
  readCmoResearchJson: vi.fn(),
  saveCmoResearchFile: vi.fn(),
  readCmoIndustry: vi.fn(),
  getBrandBrain: vi.fn(),
  cusoDrive: vi.fn(),
  isCmoSubscribed: vi.fn(async () => true),
}));

vi.mock("@/services/cmo-brand-media.service", () => ({
  readCmoResearchJson: hoisted.readCmoResearchJson,
  saveCmoResearchFile: hoisted.saveCmoResearchFile,
}));
vi.mock("@/services/cmo-industry.service", () => ({
  CMO_BRAND_INDUSTRY_FOLDER: "Brand research/Industry",
  readCmoIndustry: hoisted.readCmoIndustry,
}));
vi.mock("@/services/brand-brain.service", () => ({
  getBrandBrain: hoisted.getBrandBrain,
  parseBrandBrain: () => null,
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), EXA_API_KEY: "exa-key" }),
  };
});
vi.mock("@/services/cmo-billing.service", () => ({
  isCmoSubscribed: hoisted.isCmoSubscribed,
}));
vi.mock("@/services/cuso-project-files.service", () => ({
  cusoDrive: hoisted.cusoDrive,
}));

describe("cmo-daily-news.service", () => {
  it("builds up to 2 focused queries from industry profile and topics", () => {
    const queries = buildDailyNewsQueries({
      businessName: "NMKR",
      brain: null,
      industry: {
        industry: "Cardano NFT and tokenization infrastructure",
        buyer: "Web3 founders and creators",
        geography: null,
        job: {
          goal: "Launch on-chain collections",
          success: "Reliable minting and royalties",
          struggles: "Hidden mint costs",
          ecosystem: "Cardano",
        },
        topics: [
          { name: "CIP-68 metadata", why: "Dynamic assets", itemIds: ["i1"] },
          { name: "Cardano DeFi", why: "Liquidity", itemIds: ["i2"] },
        ],
      },
    });
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("Cardano NFT and tokenization infrastructure");
    expect(queries[1]).toContain("CIP-68 metadata OR Cardano DeFi");
  });

  it("filters junk/social domains, stale articles, and duplicate URLs/titles", () => {
    const now = new Date("2026-12-08T10:00:00Z");
    const candidates = filterDailyNewsCandidates(
      [
        {
          title: "Reddit thread about minting",
          url: "https://www.reddit.com/r/cardano/123",
          publishedDate: "2026-12-07",
          passages: ["Some forum chatter about minting."],
        },
        {
          title: "Cardano Foundation ships CIP-68 tooling update",
          url: "https://coindesk.com/tech/cardano-cip68?utm_source=twitter",
          publishedDate: "2026-12-07T08:00:00Z",
          passages: [
            "The update cuts on-chain metadata validation latency by 40% for minting platforms.",
          ],
        },
        {
          title: "Cardano Foundation ships CIP-68 tooling update",
          url: "https://coindesk.com/tech/cardano-cip68",
          publishedDate: "2026-12-07",
          passages: ["Duplicate canonical URL should be dropped."],
        },
        {
          title: "Very old 2025 industry retrospective",
          url: "https://techcrunch.com/2025/01/old-story",
          publishedDate: "2025-01-15",
          passages: ["Old story outside the lookback window."],
        },
        {
          title: "Short",
          url: "https://example.com/short",
          publishedDate: "2026-12-08",
          passages: ["Too short title."],
        },
      ],
      now,
    );

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      title: "Cardano Foundation ships CIP-68 tooling update",
      url: "https://coindesk.com/tech/cardano-cip68",
      sourceTitle: "coindesk.com",
      date: "2026-12-07",
    });
  });

  it("never dates unknown, impossible, future or expired stories as fresh news", () => {
    const candidates = [
      undefined,
      "invalid",
      "2026-02-30",
      "2026-03-04",
      "2026-02-27",
      "2026-03-02",
    ].map((publishedDate, index) => ({
      title: "Latest product launch " + index,
      url: "https://reuters.com/story/" + index,
      passages: [],
      publishedDate,
    }));
    expect(
      filterDailyNewsCandidates(
        candidates,
        new Date("2026-03-03T10:00:00Z"),
      ).map((item) => item.date),
    ).toEqual(["2026-03-02"]);
  });

  it("checks individual article ages in a recently refreshed snapshot for both writer and reviewer", async () => {
    const now = new Date("2026-12-08T10:00:00Z");
    const data = {
      fetchedAt: now.toISOString(),
      items: ["2026-11-30", "2026-12-07", "2026-12-09", "bad"].map(
        (date, i) => ({
          id: "dn" + i,
          date,
          headline: "Launch",
          fact: "A new tool launched.",
          sourceTitle: "Publisher",
          sourceUrl: "https://reuters.com/story/" + i,
        }),
      ),
    };
    hoisted.readCmoResearchJson
      .mockResolvedValueOnce({ data })
      .mockResolvedValueOnce({ data });
    expect(
      (await readRecentCmoDailyNewsFacts("proj", now)).map((fact) => fact.id),
    ).toEqual(["dn1"]);
    expect(await readRecentCmoDailyNewsLines("proj", now)).toEqual([
      expect.stringContaining("dn1 · news"),
    ]);
  });

  it("keeps usable news when the first URL exceeds the entire packet budget", () => {
    const item = {
      id: "dn1",
      date: "2026-12-07",
      headline: "Launch",
      fact: "A new tool launched.",
      sourceTitle: "Publisher",
      sourceUrl: "https://reuters.com/story",
    };
    const packet = formatDailyNewsPacket([
      { ...item, id: "huge", sourceUrl: item.sourceUrl + "a".repeat(2000) },
      item,
    ]);
    expect(packet).toContain("[dn1]");
    expect(packet.length).toBeLessThanOrEqual(1800);
  });

  it("formats a bounded untainted Markdown packet with no em dashes", () => {
    const markdown = formatDailyNewsPacket([
      {
        id: "dn1",
        headline: "Stripe launches instant USDC settlement for SaaS billing",
        date: "2026-12-08",
        fact: "SaaS merchants in 45 countries can settle subscription payouts in USDC with 0.5% fees.",
        sourceTitle: "techcrunch.com",
        sourceUrl: "https://techcrunch.com/2026/12/08/stripe-usdc",
        whyItMatters: "Lowers cross-border payout costs for global creators.",
      },
    ]);

    expect(markdown).toContain("## Today's Industry News & Shifts (last 72h)");
    expect(markdown).toContain("[dn1]");
    expect(markdown).toContain("https://techcrunch.com/2026/12/08/stripe-usdc");
    expect(markdown).toContain("firstComment");
    expect(markdown).toContain("Assume readers have NOT seen the story yet");
    expect(markdown).toContain("NEWS:");
    expect(markdown).toContain("BREAKING:");
    expect(markdown).toContain('"news_share"');
    expect(markdown).toContain('"breaking_news"');
    expect(markdown.length).toBeLessThanOrEqual(1_800);
    expect(markdown).not.toMatch(/[—–]/);
  });

  it("returns grounding lines for recent daily news and skips expired snapshots", async () => {
    const now = new Date("2026-12-08T10:00:00Z");
    hoisted.readCmoResearchJson.mockResolvedValueOnce({
      data: {
        version: 1,
        fetchedAt: "2026-12-07T09:00:00Z",
        items: [
          {
            id: "dn1",
            headline: "EU AI Act transparency rules take effect",
            date: "2026-12-07",
            fact: "Automated social accounts must label AI-generated videos clearly.",
            sourceTitle: "reuters.com",
            sourceUrl: "https://reuters.com/tech/eu-ai-act-2026",
          },
        ],
      },
      updatedAt: new Date("2026-12-07T09:00:00Z"),
    });

    const lines = await readRecentCmoDailyNewsLines("proj-1", now);
    expect(lines).toEqual([
      "dn1 · news · 2026-12-07 · EU AI Act transparency rules take effect: Automated social accounts must label AI-generated videos clearly. (reuters.com, https://reuters.com/tech/eu-ai-act-2026)",
    ]);

    const staleTime = new Date(
      now.getTime() - CMO_DAILY_NEWS_GROUNDING_MAX_AGE_MS - 60_000,
    ).toISOString();
    hoisted.readCmoResearchJson.mockResolvedValueOnce({
      data: {
        version: 1,
        fetchedAt: staleTime,
        items: [
          {
            id: "dn1",
            headline: "Old news",
            date: "2026-11-20",
            fact: "Expired.",
            sourceTitle: "reuters.com",
            sourceUrl: "https://reuters.com/old",
          },
        ],
      },
      updatedAt: new Date(staleTime),
    });

    expect(await readRecentCmoDailyNewsLines("proj-1", now)).toEqual([]);
  });

  it("does not overwrite daily-news.json when all Exa queries fail with network errors", async () => {
    const now = new Date("2026-12-08T10:00:00Z");
    hoisted.readCmoResearchJson.mockResolvedValueOnce(null);
    hoisted.readCmoIndustry.mockResolvedValueOnce({
      industry: "Cardano NFT infrastructure",
      buyer: "Web3 founders",
      topics: [{ name: "CIP-68", why: "Metadata", itemIds: ["i1"] }],
    });
    hoisted.getBrandBrain.mockResolvedValueOnce(null);
    hoisted.cusoDrive.mockResolvedValueOnce({});
    hoisted.saveCmoResearchFile.mockClear();
    expectCoreLog("warn", "Daily news search query failed", 2);

    const res = await buildDailyNewsPacket({
      cuso: {
        projectId: "proj-1",
        workspaceId: "ws-1",
        businessName: "NMKR",
      },
      now,
      search: async () => {
        throw new Error("ETIMEDOUT");
      },
    });

    expect(res).toEqual({ markdown: "", itemCount: 0, refreshed: false });
    expect(hoisted.saveCmoResearchFile).not.toHaveBeenCalled();
  });

  it.each([
    { ended: "before the search", paid: [false], searches: 0 },
    { ended: "during the search", paid: [true, false], searches: 2 },
  ])(
    "buys nothing more once the subscription ended $ended",
    async ({ paid, searches }) => {
      const now = new Date("2026-12-08T10:00:00Z");
      hoisted.readCmoResearchJson.mockResolvedValueOnce(null);
      hoisted.readCmoIndustry.mockResolvedValueOnce({
        industry: "Cardano NFT infrastructure",
        buyer: "Web3 founders",
        topics: [{ name: "CIP-68", why: "Metadata", itemIds: ["i1"] }],
      });
      hoisted.getBrandBrain.mockResolvedValueOnce(null);
      hoisted.saveCmoResearchFile.mockClear();
      for (const answer of paid)
        hoisted.isCmoSubscribed.mockResolvedValueOnce(answer);
      const search = vi.fn(async () => ({
        results: [
          {
            title: "Fresh story today",
            url: "https://coindesk.com/tech/fresh-today",
            publishedDate: "2026-12-08",
            passages: [
              "Fresh verified passage with concrete industry numbers for buyers.",
            ],
          },
        ],
        costUsd: 0.01,
      }));
      const distill = vi.fn(async () => ({ output: { items: [] } }));

      const res = await buildDailyNewsPacket({
        cuso: {
          projectId: "proj-1",
          workspaceId: "ws-1",
          businessName: "NMKR",
        },
        now,
        search,
        distill: distill as never,
      });

      expect(res).toEqual({ markdown: "", itemCount: 0, refreshed: false });
      expect(search).toHaveBeenCalledTimes(searches);
      expect(distill).not.toHaveBeenCalled();
      // An unfinished refresh is not cached: the next paid run searches again.
      expect(hoisted.saveCmoResearchFile).not.toHaveBeenCalled();
    },
  );

  it("never repeats a rate-limited search, which could bill after the subscription ended", async () => {
    let paid = true;
    hoisted.isCmoSubscribed.mockImplementation(async () => paid);
    const fetchMock = vi.fn(async () => {
      paid = false;
      return new Response("{}", {
        status: 429,
        headers: { "retry-after": "0.01" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      hoisted.isCmoSubscribed.mockImplementation(async () => true);
    });
    hoisted.readCmoResearchJson.mockResolvedValueOnce(null);
    hoisted.readCmoIndustry.mockResolvedValueOnce({
      industry: "Cardano NFT infrastructure",
      buyer: "Web3 founders",
      topics: [{ name: "CIP-68", why: "Metadata", itemIds: ["i1"] }],
    });
    hoisted.getBrandBrain.mockResolvedValueOnce(null);
    hoisted.saveCmoResearchFile.mockClear();

    const res = await buildDailyNewsPacket({
      cuso: { projectId: "proj-1", workspaceId: "ws-1", businessName: "NMKR" },
      now: new Date("2026-12-08T10:00:00Z"),
    });

    expect(res).toEqual({ markdown: "", itemCount: 0, refreshed: false });
    // One POST for each of the two queries.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(hoisted.saveCmoResearchFile).not.toHaveBeenCalled();
  });

  it("merges prior <7d items with stable URL-hash IDs and prunes >7d items on refresh", async () => {
    const now = new Date("2026-12-08T10:00:00Z");
    hoisted.readCmoResearchJson.mockResolvedValueOnce({
      data: {
        version: 1,
        fetchedAt: "2026-12-06T10:00:00Z",
        items: [
          {
            id: "dn-yesterday",
            headline: "Yesterday item within 7 days",
            date: "2026-12-06",
            fact: "Still valid for grounding.",
            sourceTitle: "reuters.com",
            sourceUrl: "https://reuters.com/tech/yesterday",
          },
          {
            id: "dn-ancient",
            headline: "Expired item over 7 days old",
            date: "2026-11-20",
            fact: "Should be pruned.",
            sourceTitle: "reuters.com",
            sourceUrl: "https://reuters.com/tech/ancient",
          },
        ],
      },
    });
    hoisted.readCmoIndustry.mockResolvedValueOnce({
      industry: "Cardano NFT infrastructure",
      buyer: "Web3 founders",
      topics: [{ name: "CIP-68", why: "Metadata", itemIds: ["i1"] }],
    });
    hoisted.getBrandBrain.mockResolvedValueOnce(null);
    hoisted.cusoDrive.mockResolvedValueOnce({});
    hoisted.saveCmoResearchFile.mockClear();

    const res = await buildDailyNewsPacket({
      cuso: {
        projectId: "proj-1",
        workspaceId: "ws-1",
        businessName: "NMKR",
      },
      now,
      search: async () => ({
        results: [
          {
            title: "Fresh story today",
            url: "https://coindesk.com/tech/fresh-today",
            publishedDate: "2026-12-08",
            passages: [
              "Fresh verified passage with concrete industry numbers for buyers.",
            ],
          },
        ],
        costUsd: 0.01,
      }),
      distill: (async () => ({
        output: {
          items: [
            {
              url: "https://coindesk.com/tech/fresh-today",
              headline: "Fresh story today",
              fact: "Fresh verified passage with concrete industry numbers.",
              whyItMatters: "Matters to buyers.",
            },
          ],
        },
      })) as never,
    });

    expect(res.refreshed).toBe(true);
    expect(res.itemCount).toBe(1);
    expect(hoisted.saveCmoResearchFile).toHaveBeenCalledTimes(1);
    const savedBuf = hoisted.saveCmoResearchFile.mock.calls[0]?.[2] as Buffer;
    const saved = JSON.parse(savedBuf.toString("utf8")) as {
      items: { id: string; sourceUrl: string }[];
    };
    expect(saved.items).toHaveLength(2);
    expect(saved.items[0]?.id).toMatch(/^dn-[a-f0-9]{8}$/);
    expect(saved.items.map((item) => item.sourceUrl)).toEqual([
      "https://coindesk.com/tech/fresh-today",
      "https://reuters.com/tech/yesterday",
    ]);
  });
});
