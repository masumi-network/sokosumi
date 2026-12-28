import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    projectSeoSuggestion: {
      count: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
  },
  requireCuso: vi.fn(),
  startCmoTurn: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ default: mocks.prisma }));
vi.mock("@/services/cmo-seo-market", () => ({
  cmoSeoMarket: vi.fn(async () => ({
    locationCode: 2840,
    languageCode: "en",
  })),
}));
vi.mock("@/services/cmo-competitor-keywords.service", () => ({
  comparisonSearchVolume: vi.fn(async () => null),
}));
vi.mock("@/services/cmo-seo-audit.service", () => ({
  auditSuggestionKey: vi.fn(),
  latestCmoSeoAudit: vi.fn(async () => ({
    id: "obs-1",
    observedAt: new Date("2026-12-01T00:00:00Z"),
    payload: {
      actions: [],
      checks: [
        {
          rowId: "r1",
          severity: "major",
          result: "fired",
          title: "Missing meta description",
          pageUrl: "https://acme.io/pricing",
        },
      ],
      keywords: [],
    },
  })),
  pageCarriesText: vi.fn(async () => true),
  readCmoSeoAudit: vi.fn(),
}));
vi.mock("@/services/cmo-keyword-purchases", () => ({
  keywordSearchesLeft: vi.fn(),
}));
vi.mock("@/services/cmo-seo-research.service", () => ({
  normalizeKeyword: (value: string) => value.trim().toLowerCase(),
  readCmoSearchConsole: vi.fn(),
  recentKeywordSearches: vi.fn(async () => [
    {
      observedAt: new Date("2026-12-01T00:00:00Z"),
      ideas: [
        {
          keyword: "acme pricing",
          searchVolume: 400,
          competition: "LOW",
          intent: "commercial",
        },
      ],
    },
  ]),
  siteSearchesFor: vi.fn(),
  storedSearchConsole: vi.fn(async () => null),
}));
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-cuso.service")>()),
  requireCuso: mocks.requireCuso,
  startCmoTurn: mocks.startCmoTurn,
}));

import {
  requestCmoArticleDraft,
  saveCmoSeoSuggestions,
} from "@/services/cmo-seo.service";

const cuso = {
  projectId: "proj-1",
  sokoBotId: "bot-1",
  workspaceId: "ws-1",
  businessName: "Acme",
  websiteUrl: "https://acme.io",
  brandBrain: null,
  pendingAdBudget: null,
} as never;

describe("saveCmoSeoSuggestions and requestCmoArticleDraft status/audit guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.projectSeoSuggestion.count.mockResolvedValue(1);
    mocks.requireCuso.mockResolvedValue(cuso);
  });

  it("refuses overwriting done and verified suggestions instead of mutating them in place", async () => {
    for (const status of ["done", "verified"] as const) {
      mocks.prisma.projectSeoSuggestion.findFirst.mockResolvedValueOnce(null);
      mocks.prisma.projectSeoSuggestion.findUnique.mockResolvedValueOnce({
        id: `sug-${status}`,
        status,
        source: "cuso",
      });

      const res = await saveCmoSeoSuggestions(cuso, {
        articles: [
          {
            title: "Acme pricing guide",
            keyword: "acme pricing",
            why: "Buyers search pricing.",
            outline: "## Pricing",
          },
        ],
      });

      expect(res.saved).toEqual([]);
      expect(res.refused[0]).toContain(`already ${status}`);
      expect(mocks.prisma.projectSeoSuggestion.update).not.toHaveBeenCalled();
      expect(mocks.prisma.projectSeoSuggestion.create).not.toHaveBeenCalled();
    }
  });

  it("refuses overwriting source=audit rows when Cuso passes an audit suggestion id", async () => {
    mocks.prisma.projectSeoSuggestion.findFirst.mockResolvedValueOnce({
      id: "audit-row-1",
      status: "open",
      source: "audit",
    });

    const res = await saveCmoSeoSuggestions(cuso, {
      pageChanges: [
        {
          id: "audit-row-1",
          pageUrl: "https://acme.io/pricing",
          keyword: "acme pricing",
          title: "Rewrite pricing heading",
          change: "Clarify pricing tier names.",
          newText: "Simple flat pricing",
          why: "Matches buyer search terms.",
        },
      ],
    });

    expect(res.saved).toEqual([]);
    expect(res.refused[0]).toContain("managed by the weekly audit");
    expect(mocks.prisma.projectSeoSuggestion.update).not.toHaveBeenCalled();
    expect(mocks.prisma.projectSeoSuggestion.create).not.toHaveBeenCalled();
  });

  it("refuses requestCmoArticleDraft on done or verified articles before spending turn credits", async () => {
    mocks.prisma.projectSeoSuggestion.findFirst.mockResolvedValueOnce({
      id: "art-done-1",
      title: "Acme pricing guide",
      keyword: "acme pricing",
      body: "## Pricing",
      status: "done",
    });

    await expect(
      requestCmoArticleDraft(
        { projectId: "proj-1", userId: "user-1" },
        "art-done-1",
      ),
    ).rejects.toThrow("already done and cannot be rewritten");
    expect(mocks.startCmoTurn).not.toHaveBeenCalled();
  });

  it("still allows updating an open cuso-authored suggestion", async () => {
    mocks.prisma.projectSeoSuggestion.findFirst.mockResolvedValueOnce(null);
    mocks.prisma.projectSeoSuggestion.findUnique.mockResolvedValueOnce({
      id: "cuso-open-1",
      status: "open",
      source: "cuso",
    });
    mocks.prisma.projectSeoSuggestion.update.mockResolvedValueOnce({
      id: "cuso-open-1",
      title: "Acme pricing guide v2",
    });

    const res = await saveCmoSeoSuggestions(cuso, {
      articles: [
        {
          title: "Acme pricing guide v2",
          keyword: "acme pricing",
          why: "Buyers search pricing.",
          outline: "## Pricing tiers",
        },
      ],
    });

    expect(res.refused).toEqual([]);
    expect(res.saved).toEqual([
      { id: "cuso-open-1", title: "Acme pricing guide v2" },
    ]);
    expect(mocks.prisma.projectSeoSuggestion.update).toHaveBeenCalledTimes(1);
  });
});
