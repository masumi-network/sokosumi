import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";

const {
  executeRawMock,
  transactionMock,
  projectTrendSourceFindMany,
  projectTrendSourceFindUnique,
  projectTrendSourceFindFirst,
  projectTrendSourceCount,
  projectTrendSourceCreate,
  projectTrendSourceUpdate,
  projectTrendSourceDelete,
  trendAccountFindUnique,
  trendAccountUpsert,
  trendAccountUpdate,
  trendAccountDelete,
  trendAccountNicheFindMany,
  trendAccountNicheUpsert,
  trackedCompetitorFindMany,
  trackedCompetitorFindFirst,
  getBrandBrainMock,
  listCusosWithApprovedStrategyMock,
  isEvalCusoProjectMock,
  mockDb,
} = vi.hoisted(() => {
  const executeRawMock = vi.fn();
  const transactionMock = vi.fn();
  const projectTrendSourceFindMany = vi.fn();
  const projectTrendSourceFindUnique = vi.fn();
  const projectTrendSourceFindFirst = vi.fn();
  const projectTrendSourceCount = vi.fn();
  const projectTrendSourceCreate = vi.fn();
  const projectTrendSourceUpdate = vi.fn();
  const projectTrendSourceDelete = vi.fn();
  const trendAccountFindUnique = vi.fn();
  const trendAccountUpsert = vi.fn();
  const trendAccountUpdate = vi.fn();
  const trendAccountDelete = vi.fn();
  const trendAccountNicheFindMany = vi.fn();
  const trendAccountNicheUpsert = vi.fn();
  const trackedCompetitorFindMany = vi.fn();
  const trackedCompetitorFindFirst = vi.fn();
  const getBrandBrainMock = vi.fn();
  const listCusosWithApprovedStrategyMock = vi.fn();
  const isEvalCusoProjectMock = vi.fn();
  const mockDb = {
    $executeRaw: executeRawMock,
    $transaction: transactionMock,
    projectTrendSource: {
      findMany: projectTrendSourceFindMany,
      findUnique: projectTrendSourceFindUnique,
      findFirst: projectTrendSourceFindFirst,
      count: projectTrendSourceCount,
      create: projectTrendSourceCreate,
      update: projectTrendSourceUpdate,
      delete: projectTrendSourceDelete,
    },
    trendAccount: {
      findUnique: trendAccountFindUnique,
      upsert: trendAccountUpsert,
      update: trendAccountUpdate,
      delete: trendAccountDelete,
    },
    trendAccountNiche: {
      findMany: trendAccountNicheFindMany,
      upsert: trendAccountNicheUpsert,
    },
    trackedCompetitor: {
      findMany: trackedCompetitorFindMany,
      findFirst: trackedCompetitorFindFirst,
    },
  };
  return {
    executeRawMock,
    transactionMock,
    projectTrendSourceFindMany,
    projectTrendSourceFindUnique,
    projectTrendSourceFindFirst,
    projectTrendSourceCount,
    projectTrendSourceCreate,
    projectTrendSourceUpdate,
    projectTrendSourceDelete,
    trendAccountFindUnique,
    trendAccountUpsert,
    trendAccountUpdate,
    trendAccountDelete,
    trendAccountNicheFindMany,
    trendAccountNicheUpsert,
    trackedCompetitorFindMany,
    trackedCompetitorFindFirst,
    getBrandBrainMock,
    listCusosWithApprovedStrategyMock,
    isEvalCusoProjectMock,
    mockDb,
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: mockDb,
}));

vi.mock("@/services/cmo-cuso.service", () => ({
  listCusosWithApprovedStrategy: listCusosWithApprovedStrategyMock,
}));

vi.mock("@/lib/evals/eval-guard", () => ({
  isEvalCusoProject: isEvalCusoProjectMock,
}));

vi.mock("@/services/brand-brain.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/brand-brain.service")>();
  return {
    ...actual,
    getBrandBrain: getBrandBrainMock,
  };
});

import {
  AUTO_DISCOVERY_TARGET_SOURCES,
  addProjectTrendSource,
  listProjectTrendSources,
  MAX_PROJECT_TREND_SOURCES,
  removeProjectTrendSource,
  seedProjectTrendWatchlist,
  seedUnseededCmoTrendWatchlists,
  syncCompetitorTrendSources,
  TrendWatchlistCapError,
  trendPlatformOrderForGtmModel,
  trySeedProjectTrendWatchlist,
  trySyncCompetitorTrendSources,
} from "./trend-watchlist.service.js";

const PROJECT_ID = "01960001-0001-7001-8001-000000000001";
const NOW = new Date("2026-04-10T12:00:00.000Z");

function makeSourceRow(overrides: {
  id?: string;
  projectId?: string;
  trendAccountId?: string;
  trackedCompetitorId?: string | null;
  role?: "COMPETITOR" | "CATEGORY_CREATOR" | "NICHE_SEED";
  addedBy?: string;
  removedAt?: Date | null;
  platform?:
    | "TIKTOK"
    | "INSTAGRAM"
    | "X"
    | "LINKEDIN"
    | "YOUTUBE"
    | "FACEBOOK"
    | "META_ADS";
  canonicalHandle?: string;
  followerCount?: bigint | null;
  status?: "ACTIVE" | "NOT_FOUND" | "PRIVATE" | "PAUSED";
}) {
  return {
    id: overrides.id ?? "src-1",
    projectId: overrides.projectId ?? PROJECT_ID,
    trendAccountId: overrides.trendAccountId ?? "acct-1",
    trackedCompetitorId: overrides.trackedCompetitorId ?? null,
    role: overrides.role ?? "CATEGORY_CREATOR",
    addedBy: overrides.addedBy ?? "member",
    removedAt: overrides.removedAt ?? null,
    createdAt: NOW,
    updatedAt: NOW,
    trendAccount: {
      id: overrides.trendAccountId ?? "acct-1",
      platform: overrides.platform ?? "TIKTOK",
      canonicalHandle: overrides.canonicalHandle ?? "acmebrand",
      externalAccountId: null,
      displayName: "Acme Brand",
      profileUrl: "https://www.tiktok.com/@acmebrand",
      followerCount: overrides.followerCount ?? 3_500_000_000n,
      status: overrides.status ?? "ACTIVE",
      baselinePostCount: 12,
      medianPrimary: 15_000,
      medianSecondary: 400,
      baselineUpdatedAt: NOW,
      lastPolledAt: NOW,
      nextPollAt: NOW,
      consecutiveErrors: 0,
      nicheLinks: [{ nicheKey: "d2c_skincare_wellness" }],
    },
  };
}

describe("trend-watchlist.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transactionMock.mockImplementation(
      async (fn: (tx: typeof mockDb) => Promise<unknown>) => fn(mockDb),
    );
    executeRawMock.mockResolvedValue(1);
    getBrandBrainMock.mockResolvedValue(null);
    trendAccountNicheFindMany.mockResolvedValue([]);
  });

  it("lists active project trend sources and converts BigInt followerCount safely", async () => {
    projectTrendSourceFindMany.mockResolvedValue([
      makeSourceRow({ followerCount: 3_500_000_000n }),
    ]);

    const result = await listProjectTrendSources(PROJECT_ID);

    expect(projectTrendSourceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: PROJECT_ID, removedAt: null },
      }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.account.platform).toBe("tiktok");
    expect(result[0]?.account.followerCount).toBe(3_500_000_000);
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it("canonicalizes handles, rejects invalid handles, and enforces MAX_PROJECT_TREND_SOURCES = 15", async () => {
    expect(MAX_PROJECT_TREND_SOURCES).toBe(15);

    await expect(
      addProjectTrendSource({
        projectId: PROJECT_ID,
        platform: "instagram",
        handle: "https://evil.example.com/foo",
      }),
    ).rejects.toMatchObject({ status: 422 });

    await expect(
      addProjectTrendSource({
        projectId: PROJECT_ID,
        platform: "tiktok",
        handle: "https://www.tiktok.com/@AcmeBrand",
        profileUrl: "javascript:alert(1)",
      }),
    ).rejects.toMatchObject({ status: 422 });

    // Cap exceeded throws typed TrendWatchlistCapError (409).
    trendAccountFindUnique.mockResolvedValue(null);
    trendAccountUpsert.mockResolvedValue({ id: "acct-new" });
    projectTrendSourceFindUnique.mockResolvedValue(null);
    projectTrendSourceCount.mockResolvedValue(MAX_PROJECT_TREND_SOURCES);

    await expect(
      addProjectTrendSource({
        projectId: PROJECT_ID,
        platform: "tiktok",
        handle: "@NewAccount",
      }),
    ).rejects.toBeInstanceOf(TrendWatchlistCapError);
    expect(projectTrendSourceCreate).not.toHaveBeenCalled();
  });

  it("is idempotent when already watched and reactivates NOT_FOUND/PAUSED accounts on explicit member add", async () => {
    trendAccountFindUnique.mockResolvedValue({
      id: "acct-1",
      status: "PAUSED",
      displayName: null,
      profileUrl: null,
    });
    trendAccountUpdate.mockResolvedValue({ id: "acct-1" });
    projectTrendSourceFindUnique.mockResolvedValue(
      makeSourceRow({
        id: "src-1",
        trendAccountId: "acct-1",
        addedBy: "member",
      }),
    );

    const dto = await addProjectTrendSource(
      {
        projectId: PROJECT_ID,
        platform: "tiktok",
        handle: "https://www.tiktok.com/@AcmeBrand?lang=en",
        addedBy: "member",
      },
      { now: NOW },
    );

    expect(trendAccountUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "acct-1" },
        data: expect.objectContaining({
          status: "ACTIVE",
          consecutiveErrors: 0,
          lastError: null,
          nextPollAt: NOW,
        }),
      }),
    );
    expect(projectTrendSourceCount).not.toHaveBeenCalled();
    expect(projectTrendSourceCreate).not.toHaveBeenCalled();
    expect(dto.id).toBe("src-1");
  });

  it("promotes auto-watched accounts to cuso and reactivates inactive accounts on cuso add without downgrading member", async () => {
    trendAccountFindUnique.mockResolvedValue({
      id: "acct-1",
      status: "PAUSED",
      displayName: null,
      profileUrl: null,
    });
    trendAccountUpdate.mockResolvedValue({ id: "acct-1" });
    projectTrendSourceFindUnique.mockResolvedValueOnce(
      makeSourceRow({
        id: "src-1",
        trendAccountId: "acct-1",
        addedBy: "auto",
      }),
    );
    projectTrendSourceUpdate.mockResolvedValueOnce(
      makeSourceRow({
        id: "src-1",
        trendAccountId: "acct-1",
        addedBy: "cuso",
      }),
    );

    const promoted = await addProjectTrendSource(
      {
        projectId: PROJECT_ID,
        platform: "tiktok",
        handle: "@AcmeBrand",
        addedBy: "cuso",
      },
      { now: NOW },
    );

    expect(trendAccountUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "acct-1" },
        data: expect.objectContaining({ status: "ACTIVE" }),
      }),
    );
    expect(projectTrendSourceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "src-1" },
        data: expect.objectContaining({ addedBy: "cuso" }),
      }),
    );
    expect(promoted.addedBy).toBe("cuso");

    // A member-owned source must never be downgraded to cuso.
    projectTrendSourceUpdate.mockClear();
    projectTrendSourceFindUnique.mockResolvedValueOnce(
      makeSourceRow({
        id: "src-1",
        trendAccountId: "acct-1",
        addedBy: "member",
      }),
    );
    const keptMember = await addProjectTrendSource(
      {
        projectId: PROJECT_ID,
        platform: "tiktok",
        handle: "@AcmeBrand",
        addedBy: "cuso",
      },
      { now: NOW },
    );
    expect(projectTrendSourceUpdate).not.toHaveBeenCalled();
    expect(keptMember.addedBy).toBe("member");
  });

  it("removes only the project-scoped ProjectTrendSource row and never deletes global TrendAccount", async () => {
    projectTrendSourceFindFirst.mockResolvedValueOnce(null);
    await expect(
      removeProjectTrendSource("other-project", "src-1", { now: NOW }),
    ).rejects.toMatchObject({ status: 404 });

    projectTrendSourceFindFirst.mockResolvedValueOnce({
      id: "src-1",
      trendAccountId: "acct-1",
    });
    projectTrendSourceUpdate.mockResolvedValueOnce({});

    const removed = await removeProjectTrendSource(PROJECT_ID, "src-1", {
      now: NOW,
    });
    expect(removed).toEqual({ id: "src-1", trendAccountId: "acct-1" });
    expect(projectTrendSourceUpdate).toHaveBeenCalledWith({
      where: { id: "src-1" },
      data: { removedAt: NOW },
    });
    expect(trendAccountDelete).not.toHaveBeenCalled();
  });

  it("seeds competitor handles by GTM channel priority then curated seeds, preserving member sources and cap", async () => {
    // Verify GTM channel tier prioritization for d2c_ecom (primary: instagram, tiktok, meta_ads).
    const d2cOrder = trendPlatformOrderForGtmModel("d2c_ecom");
    expect(d2cOrder.slice(0, 3)).toEqual(["instagram", "tiktok", "meta_ads"]);

    getBrandBrainMock.mockResolvedValue({
      body: {
        gtmModel: "d2c_ecom",
        summary: "Skincare and daily wellness routine products",
        voice: {
          tone: "Direct and clear",
          do: ["Show real texture"],
          dont: ["Use hype"],
          examples: ["Simple barrier repair every night."],
        },
        audience: ["Adults looking for simple skincare routines"],
        products: ["Daily Barrier Serum"],
        competitors: [],
        channels: [],
      },
    });
    trackedCompetitorFindMany.mockResolvedValue([
      {
        id: "comp-1",
        name: "Rival Co",
        removedAt: null,
        instagramHandle: "@rival_ig",
        tiktokHandle: "@rival_tt",
        linkedinHandle: "company/rival-li",
        facebookHandle: "rival.fb",
        xHandle: null,
        youtubeHandle: null,
      },
    ]);
    trendAccountNicheFindMany.mockResolvedValue([
      {
        trendAccountId: "seed-acct-1",
        nicheKey: "d2c_skincare_wellness",
        trendAccount: { id: "seed-acct-1", platform: "INSTAGRAM" },
      },
      {
        trendAccountId: "seed-acct-2",
        nicheKey: "d2c_skincare_wellness",
        trendAccount: { id: "seed-acct-2", platform: "TIKTOK" },
      },
    ]);

    // Project already has 12 active member sources + 1 member-removed source (rival_tt).
    const existingMemberRows = Array.from({ length: 12 }, (_, idx) => ({
      id: `member-${idx}`,
      trendAccountId: `member-acct-${idx}`,
      addedBy: "member",
      removedAt: null,
      trendAccount: { platform: "INSTAGRAM", canonicalHandle: `member_${idx}` },
    }));
    projectTrendSourceFindMany.mockResolvedValue([
      ...existingMemberRows,
      {
        id: "removed-tt",
        trendAccountId: "acct-rival-tt",
        addedBy: "auto",
        removedAt: NOW,
        trendAccount: { platform: "TIKTOK", canonicalHandle: "rival_tt" },
      },
    ]);

    let seq = 0;
    trendAccountFindUnique.mockResolvedValue(null);
    trendAccountUpsert.mockImplementation(
      async (args: {
        create: { platform: string; canonicalHandle: string };
      }) => {
        seq += 1;
        return {
          id: `acct-${seq}-${args.create.platform}-${args.create.canonicalHandle}`,
        };
      },
    );
    trendAccountNicheUpsert.mockResolvedValue({});
    projectTrendSourceCreate.mockResolvedValue({});

    const res = await seedProjectTrendWatchlist(PROJECT_ID, { now: NOW });

    // Only 3 slots left (15 - 12 = 3): rival_ig (primary), meta_ads rival.fb (primary), facebook rival.fb (supporting).
    // rival_tt was member-removed (skippedRemoved = 1); linkedin + 2 niche seeds hit cap (skippedCap = 3).
    expect(res.added).toBe(3);
    expect(res.skippedRemoved).toBe(1);
    expect(res.skippedCap).toBe(3);
    expect(res.totalActive).toBe(MAX_PROJECT_TREND_SOURCES);
    expect(res.matchedNicheKeys[0]).toBe("d2c_skincare_wellness");

    // Never touched any member-owned row; reads competitors after project lock and orders curated seeds deterministically.
    expect(projectTrendSourceUpdate).not.toHaveBeenCalled();
    expect(executeRawMock.mock.invocationCallOrder[0]).toBeLessThan(
      trackedCompetitorFindMany.mock.invocationCallOrder[0] ?? 0,
    );
    expect(trendAccountNicheFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ nicheKey: "asc" }, { trendAccountId: "asc" }],
      }),
    );
    expect(projectTrendSourceCreate).toHaveBeenCalledTimes(3);
    expect(projectTrendSourceCreate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          trendAccountId: expect.stringContaining("INSTAGRAM-rival_ig"),
          role: "COMPETITOR",
          addedBy: "auto",
        }),
      }),
    );
    expect(projectTrendSourceCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          trendAccountId: expect.stringContaining("META_ADS-rival.fb"),
          role: "COMPETITOR",
          addedBy: "auto",
        }),
      }),
    );
    expect(projectTrendSourceCreate).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        data: expect.objectContaining({
          trendAccountId: expect.stringContaining("FACEBOOK-rival.fb"),
          role: "COMPETITOR",
          addedBy: "auto",
        }),
      }),
    );
  });

  it("syncs one competitor's handles without overwriting or removing member-owned rows", async () => {
    getBrandBrainMock.mockResolvedValue({ body: { gtmModel: "devtool" } });
    trackedCompetitorFindFirst.mockResolvedValue({
      id: "comp-1",
      name: "Dev Rival",
      removedAt: null,
      xHandle: "@devrival_new",
      youtubeHandle: "@devrival_yt",
      instagramHandle: null,
      facebookHandle: null,
      tiktokHandle: null,
      linkedinHandle: null,
    });

    projectTrendSourceFindMany.mockResolvedValue([
      // Stale auto row -> should be soft-removed.
      {
        id: "auto-stale",
        trendAccountId: "acct-old-auto",
        trackedCompetitorId: "comp-1",
        addedBy: "auto",
        removedAt: null,
        trendAccount: { platform: "X", canonicalHandle: "devrival_old" },
      },
      // Member-owned row linked to same competitor -> MUST stay untouched!
      {
        id: "member-keep",
        trendAccountId: "acct-old-member",
        trackedCompetitorId: "comp-1",
        addedBy: "member",
        removedAt: null,
        trendAccount: {
          platform: "LINKEDIN",
          canonicalHandle: "company/devrival-manual",
        },
      },
    ]);

    trendAccountFindUnique.mockResolvedValue(null);
    trendAccountUpsert.mockImplementation(
      async (args: { create: { canonicalHandle: string } }) => ({
        id: `acct-${args.create.canonicalHandle}`,
      }),
    );
    projectTrendSourceUpdate.mockResolvedValue({});
    projectTrendSourceDelete.mockResolvedValue({});
    projectTrendSourceCreate.mockResolvedValue({});

    const res = await syncCompetitorTrendSources(PROJECT_ID, "comp-1", {
      now: NOW,
    });

    expect(res).toEqual({
      added: 2,
      removed: 1,
      skippedMemberOwned: 1,
      skippedRemoved: 0,
      skippedCap: 0,
    });
    // Competitor row read inside transaction AFTER project row lock.
    expect(executeRawMock.mock.invocationCallOrder[0]).toBeLessThan(
      trackedCompetitorFindFirst.mock.invocationCallOrder[0] ?? 0,
    );
    // Stale auto-synced join row is hard-deleted (not tombstoned with removedAt); global TrendAccount untouched.
    expect(projectTrendSourceDelete).toHaveBeenCalledTimes(1);
    expect(projectTrendSourceDelete).toHaveBeenCalledWith({
      where: { id: "auto-stale" },
    });
    expect(projectTrendSourceUpdate).not.toHaveBeenCalled();
    expect(trendAccountDelete).not.toHaveBeenCalled();
  });

  it("fail-open hooks swallow unexpected DB errors without breaking Brand Brain or competitor saves", async () => {
    expectCoreLog("warn", "Could not auto-seed Trend Radar watchlist");
    expectCoreLog(
      "warn",
      "Could not sync competitor handles into Trend Radar watchlist",
    );
    getBrandBrainMock.mockRejectedValueOnce(new Error("transient db failure"));
    await expect(trySeedProjectTrendWatchlist(PROJECT_ID)).resolves.toBeNull();

    executeRawMock.mockRejectedValueOnce(new Error("lock timeout"));
    await expect(
      trySyncCompetitorTrendSources(PROJECT_ID, "comp-1"),
    ).resolves.toBeNull();
  });

  it("resolves Brand Brain gtmModel when addProjectTrendSource receives nicheKey without gtmModel", async () => {
    getBrandBrainMock.mockResolvedValueOnce({
      body: {
        summary: "B2B compliance software",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: ["VP Compliance"],
        products: ["Audit suite"],
        competitors: [],
        channels: [],
        gtmModel: "b2b_sales",
      },
    });
    trendAccountFindUnique.mockResolvedValueOnce(null);
    trendAccountUpsert.mockResolvedValueOnce({ id: "acct-niche-1" });
    projectTrendSourceFindUnique.mockResolvedValueOnce(null);
    projectTrendSourceCount.mockResolvedValueOnce(0);
    projectTrendSourceCreate.mockResolvedValueOnce(
      makeSourceRow({
        id: "src-niche-1",
        trendAccountId: "acct-niche-1",
        canonicalHandle: "compliancepro",
      }),
    );

    const added = await addProjectTrendSource(
      {
        projectId: PROJECT_ID,
        platform: "linkedin",
        handle: "company/compliancepro",
        nicheKey: "b2b_compliance",
      },
      { now: NOW },
    );

    expect(added.id).toBe("src-niche-1");
    expect(getBrandBrainMock).toHaveBeenCalledWith(PROJECT_ID);
    expect(trendAccountNicheUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          trendAccountId_gtmModel_nicheKey: {
            trendAccountId: "acct-niche-1",
            gtmModel: "b2b_sales",
            nicheKey: "b2b_compliance",
          },
        },
        create: expect.objectContaining({
          trendAccountId: "acct-niche-1",
          gtmModel: "b2b_sales",
          nicheKey: "b2b_compliance",
          isCuratedSeed: false,
        }),
      }),
    );
  });

  it("discovers category creator accounts outside the lock when below targetActiveCount", async () => {
    getBrandBrainMock.mockResolvedValue({
      body: {
        gtmModel: "devtool",
        summary: "Cardano NFT minting and tokenization APIs",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: ["Cardano developers"],
        products: ["NMKR Studio"],
        competitors: [],
        channels: [{ name: "X", url: "https://x.com/nmkr_io" }],
      },
    });
    trackedCompetitorFindMany.mockResolvedValue([]);
    trendAccountNicheFindMany.mockResolvedValue([]);
    projectTrendSourceFindMany.mockResolvedValue([]);
    trendAccountFindUnique.mockResolvedValue(null);
    let seq = 0;
    trendAccountUpsert.mockImplementation(async () => {
      seq += 1;
      return { id: `disc-acct-${seq}` };
    });
    trendAccountNicheUpsert.mockResolvedValue({});
    projectTrendSourceCreate.mockResolvedValue({});

    const discoverAccounts = vi.fn().mockResolvedValue([
      {
        platform: "x",
        canonicalHandle: "cardanobuilder",
        displayName: "Cardano Builder",
        profileUrl: "https://x.com/cardanobuilder",
        role: "CATEGORY_CREATOR",
      },
      {
        platform: "youtube",
        canonicalHandle: "web3devchannel",
        displayName: "Web3 Dev Channel",
        profileUrl: "https://www.youtube.com/@web3devchannel",
        role: "CATEGORY_CREATOR",
      },
    ]);

    const res = await seedProjectTrendWatchlist(PROJECT_ID, {
      now: NOW,
      discoverAccounts,
    });

    expect(discoverAccounts).toHaveBeenCalledOnce();
    const callArg = discoverAccounts.mock.calls[0]?.[0];
    expect(callArg?.maxAccounts).toBe(AUTO_DISCOVERY_TARGET_SOURCES);
    expect(callArg?.skipHandleKeys.has("x:nmkr_io")).toBe(true);
    expect(res.added).toBe(2);
    expect(res.totalActive).toBe(2);
    expect(projectTrendSourceCreate).toHaveBeenCalledTimes(2);
    expect(projectTrendSourceCreate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          role: "CATEGORY_CREATOR",
          addedBy: "auto",
        }),
      }),
    );
  });

  it("skips seeding with onlyIfNeverSeeded when the project already has removed sources", async () => {
    getBrandBrainMock.mockResolvedValue({
      body: {
        gtmModel: "devtool",
        summary: "Cardano APIs",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: ["Developers"],
        products: ["API"],
        competitors: [],
        channels: [],
      },
    });
    projectTrendSourceFindMany.mockResolvedValue([
      {
        id: "removed-1",
        trendAccountId: "acct-removed-1",
        addedBy: "auto",
        removedAt: NOW,
        trendAccount: { platform: "X", canonicalHandle: "old_account" },
      },
    ]);
    const discoverAccounts = vi.fn();

    const res = await seedProjectTrendWatchlist(PROJECT_ID, {
      now: NOW,
      onlyIfNeverSeeded: true,
      discoverAccounts,
    });

    expect(res.added).toBe(0);
    expect(res.totalActive).toBe(0);
    expect(discoverAccounts).not.toHaveBeenCalled();
    expect(projectTrendSourceCreate).not.toHaveBeenCalled();
  });

  it("backfills only unseeded non-eval live CMO projects in seedUnseededCmoTrendWatchlists", async () => {
    listCusosWithApprovedStrategyMock.mockResolvedValue([
      { projectId: "eval-proj" },
      { projectId: "already-seeded-proj" },
      { projectId: "unseeded-proj" },
    ]);
    isEvalCusoProjectMock.mockImplementation(
      async (id: string) => id === "eval-proj",
    );
    projectTrendSourceFindFirst
      .mockResolvedValueOnce({ id: "existing-row" })
      .mockResolvedValueOnce(null);
    getBrandBrainMock.mockResolvedValue({
      body: {
        gtmModel: "devtool",
        summary: "Dev API",
        voice: { tone: "Direct", do: [], dont: [], examples: [] },
        audience: ["Devs"],
        products: ["SDK"],
        competitors: [],
        channels: [],
      },
    });
    trackedCompetitorFindMany.mockResolvedValue([
      {
        id: "comp-1",
        name: "Rival",
        removedAt: null,
        xHandle: "@rival_dev",
        youtubeHandle: null,
        instagramHandle: null,
        facebookHandle: null,
        tiktokHandle: null,
        linkedinHandle: null,
      },
    ]);
    trendAccountNicheFindMany.mockResolvedValue([]);
    projectTrendSourceFindMany.mockResolvedValue([]);
    trendAccountFindUnique.mockResolvedValue(null);
    trendAccountUpsert.mockResolvedValue({ id: "acct-rival" });
    trendAccountNicheUpsert.mockResolvedValue({});
    projectTrendSourceCreate.mockResolvedValue({});

    const summary = await seedUnseededCmoTrendWatchlists({
      maxProjects: 3,
      now: NOW,
    });

    expect(summary).toEqual({
      checked: 3,
      seededProjects: 1,
      accountsAdded: 1,
    });
  });
});
