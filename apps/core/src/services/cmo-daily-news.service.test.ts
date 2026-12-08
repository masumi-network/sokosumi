import { describe, expect, it, vi } from "vitest";
import {
  buildDailyNewsQueries,
  CMO_DAILY_NEWS_GROUNDING_MAX_AGE_MS,
  filterDailyNewsCandidates,
  formatDailyNewsPacket,
  readRecentCmoDailyNewsLines,
} from "./cmo-daily-news.service";

const hoisted = vi.hoisted(() => ({
  readCmoResearchJson: vi.fn(),
}));

vi.mock("@/services/cmo-brand-media.service", () => ({
  readCmoResearchJson: hoisted.readCmoResearchJson,
  saveCmoResearchFile: vi.fn(),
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
});
