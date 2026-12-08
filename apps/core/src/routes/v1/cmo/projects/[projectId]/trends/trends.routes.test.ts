import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  conflict,
  forbidden,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { NETWORK_HEADER } from "@/middleware/network-scope";

const env = vi.hoisted(() => ({
  CMO_OAUTH_CLIENT_ID: "cmo-oauth-client" as string | undefined,
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), ...env }),
  };
});

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const m = vi.hoisted(() => ({
  memberFindUnique: vi.fn(),
  requireCuso: vi.fn(),
  requireNotCmoProject: vi.fn(),
  requireAssignedOrganizationSeat: vi.fn(),
  listProjectTrendSources: vi.fn(),
  addProjectTrendSource: vi.fn(),
  removeProjectTrendSource: vi.fn(),
  seedProjectTrendWatchlist: vi.fn(),
  listProjectBreakouts: vi.fn(),
  listProjectRisingFormats: vi.fn(),
  getProjectTrendPostDetail: vi.fn(),
  refreshProjectTrendAccounts: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    member: {
      findUnique: m.memberFindUnique,
    },
  },
}));
vi.mock("@/helpers/organization-assigned-seat", () => ({
  requireAssignedOrganizationSeat: m.requireAssignedOrganizationSeat,
}));
vi.mock("@/services/cmo-cuso.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-cuso.service")>()),
  requireCuso: m.requireCuso,
  requireNotCmoProject: m.requireNotCmoProject,
}));
vi.mock("@/services/trend-watchlist.service", async (original) => ({
  ...(await original<typeof import("@/services/trend-watchlist.service")>()),
  listProjectTrendSources: m.listProjectTrendSources,
  addProjectTrendSource: m.addProjectTrendSource,
  removeProjectTrendSource: m.removeProjectTrendSource,
  seedProjectTrendWatchlist: m.seedProjectTrendWatchlist,
}));
vi.mock("@/services/trend-query.service", () => ({
  listProjectBreakouts: m.listProjectBreakouts,
  listProjectRisingFormats: m.listProjectRisingFormats,
  getProjectTrendPostDetail: m.getProjectTrendPostDetail,
}));
vi.mock("@/services/trend-ingestion.service", () => ({
  refreshProjectTrendAccounts: m.refreshProjectTrendAccounts,
}));

import { CmoNotFoundError } from "@/services/cmo-cuso.service";
import {
  MAX_PROJECT_TREND_SOURCES,
  TrendWatchlistCapError,
} from "@/services/trend-watchlist.service";

import cmoRouter from "../../../index";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_ID = "44444444-4444-4444-8444-444444444444";
const POST_ID = "55555555-5555-4555-8555-555555555555";
const PATTERN_ID = "66666666-6666-4666-8666-666666666666";
const AT = new Date("2026-11-30T10:00:00.000Z");
const BASE = `/projects/${PROJECT_ID}/trends`;

const CMO_TOKEN: AuthenticationContext = {
  actor: "user",
  userId: "user-1",
  organizationId: null,
  role: "user",
  authenticationMethod: "oauth",
  firstPartyClient: true,
  oauthClientId: "cmo-oauth-client",
};

const SEATLESS_ORG_CMO_TOKEN: AuthenticationContext = {
  ...CMO_TOKEN,
  organizationId: "org-1",
};

const SAMPLE_SOURCE = {
  id: SOURCE_ID,
  projectId: PROJECT_ID,
  trendAccountId: ACCOUNT_ID,
  trackedCompetitorId: null,
  role: "COMPETITOR" as const,
  addedBy: "member",
  createdAt: AT,
  updatedAt: AT,
  account: {
    id: ACCOUNT_ID,
    platform: "tiktok" as const,
    canonicalHandle: "acme",
    externalAccountId: null,
    displayName: "Acme",
    profileUrl: "https://www.tiktok.com/@acme",
    followerCount: 120_000,
    status: "ACTIVE" as const,
    baselinePostCount: 12,
    medianPrimary: 15_000,
    medianSecondary: 0.05,
    baselineUpdatedAt: AT,
    lastPolledAt: AT,
    nextPollAt: AT,
    consecutiveErrors: 0,
    nicheKeys: ["b2b_saas"],
  },
};

const SAMPLE_BREAKOUT = {
  id: POST_ID,
  trendAccountId: ACCOUNT_ID,
  platform: "tiktok" as const,
  externalPostId: "ext-1",
  postUrl: "https://www.tiktok.com/@acme/video/1",
  publishedAt: AT,
  format: "short_video",
  caption: "Stop guessing your onboarding flow",
  thumbnailUrl: "https://cdn.example.com/thumb.jpg",
  durationSec: 28,
  views: 250_000,
  likes: 12_000,
  comments: 420,
  shares: 900,
  saves: 1_800,
  adActiveDays: null,
  adEuReach: null,
  primaryMetric: 250_000,
  secondaryMetric: 0.06,
  primaryMultiple: 6.4,
  breakoutScore: 8.2,
  isBreakout: true,
  sourceScope: "watchlist" as const,
  account: {
    id: ACCOUNT_ID,
    platform: "tiktok" as const,
    canonicalHandle: "acme",
    displayName: "Acme",
    profileUrl: "https://www.tiktok.com/@acme",
    followerCount: 120_000,
    medianPrimary: 15_000,
  },
  pattern: {
    id: PATTERN_ID,
    patternTitle: "Contrarian 3-step product teardown",
    hookType: "contrarian_claim" as const,
    formatArchetype: "screen_demo" as const,
    hookTemplate: "Everyone optimizes [X], but [Y] drives 80% of churn.",
    structureSteps: ["Challenge common habit", "Show live metric", "Close"],
    visualMechanics: "Fast split-screen UI zoom",
    ctaMechanism: "Prompt comment with checklist keyword",
    whyItWorked: "Concrete friction immediately visible in first 2 seconds.",
    nicheTags: ["b2b_saas"],
    isNonRepeatableNoise: false,
    extractionModel: "openai/gpt-4.1-mini",
    createdAt: AT,
  },
};

const SAMPLE_RISING = {
  nicheKey: "b2b_saas",
  platform: "tiktok" as const,
  formatArchetype: "screen_demo" as const,
  hookType: "contrarian_claim" as const,
  uniqueAccounts: 4,
  breakoutCountLast14d: 6,
  breakoutCountPrev14d: 1,
  velocity: 6,
  medianBreakoutScore: 7.5,
  trendStatus: "rising" as const,
};

const SAMPLE_REFRESH = {
  claimed: 2,
  polled: 2,
  postsUpserted: 14,
  breakoutsDetected: 2,
  transcriptsFetched: 1,
  patternsExtracted: 2,
  extractionErrors: 0,
  skippedNotConfigured: 0,
  skippedCircuitOpen: 0,
  markedNotFound: 0,
  markedPrivate: 0,
  paused: 0,
  failed: 0,
  skippedCooldown: 1,
  skippedLeased: 0,
  skippedInactive: 0,
};

function createApp(auth: AuthenticationContext = CMO_TOKEN) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", auth);
    return await next();
  });
  app.route("/", cmoRouter);
  app.onError(errorHandler);
  return app;
}

function send(
  method: string,
  path: string,
  body?: unknown,
  auth: AuthenticationContext = CMO_TOKEN,
  extraHeaders?: Record<string, string>,
) {
  return createApp(auth).request(path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  env.CMO_OAUTH_CLIENT_ID = "cmo-oauth-client";
  m.memberFindUnique.mockResolvedValue({ id: "member-1" });
  m.requireCuso.mockResolvedValue({ projectId: PROJECT_ID });
  // If CMO routes ever ran cmoProjectLock or org-seat middleware, these would fail the tests.
  m.requireNotCmoProject.mockRejectedValue(
    conflict("This Project is managed by CMO. Change it in CMO.", {
      kind: "cmo_project_read_only",
    }),
  );
  m.requireAssignedOrganizationSeat.mockRejectedValue(
    forbidden("An assigned seat is required to use this organization", {
      kind: "organization_seat_required",
    }),
  );
  m.listProjectTrendSources.mockResolvedValue([SAMPLE_SOURCE]);
  m.addProjectTrendSource.mockResolvedValue(SAMPLE_SOURCE);
  m.removeProjectTrendSource.mockResolvedValue({
    id: SOURCE_ID,
    trendAccountId: ACCOUNT_ID,
  });
  m.listProjectBreakouts.mockResolvedValue([SAMPLE_BREAKOUT]);
  m.listProjectRisingFormats.mockResolvedValue([SAMPLE_RISING]);
  m.getProjectTrendPostDetail.mockResolvedValue({
    ...SAMPLE_BREAKOUT,
    transcript: "Stop guessing your onboarding flow...",
    metricsRefreshedAt: AT,
  });
  m.refreshProjectTrendAccounts.mockResolvedValue(SAMPLE_REFRESH);
});

describe("CMO Trend Radar routes (/v1/cmo/projects/{projectId}/trends/*)", () => {
  it("allows a CMO project (including a seatless org member) to read and write without hitting 409 lock or 403 seat gate", async () => {
    const watchlistRes = await send(
      "GET",
      `${BASE}/watchlist`,
      undefined,
      SEATLESS_ORG_CMO_TOKEN,
    );
    expect(watchlistRes.status).toBe(200);
    const watchlistBody = await watchlistRes.json();
    expect(watchlistBody.data.maxSources).toBe(MAX_PROJECT_TREND_SOURCES);
    expect(watchlistBody.data.remainingSlots).toBe(
      MAX_PROJECT_TREND_SOURCES - 1,
    );
    expect(watchlistBody.data.sources).toHaveLength(1);
    expect(m.requireCuso).toHaveBeenCalledWith({
      userId: "user-1",
      projectId: PROJECT_ID,
    });
    expect(m.listProjectTrendSources).toHaveBeenCalledWith(PROJECT_ID);

    const addRes = await send(
      "POST",
      `${BASE}/watchlist`,
      { platform: "tiktok", handle: "@acme", role: "COMPETITOR" },
      SEATLESS_ORG_CMO_TOKEN,
    );
    expect(addRes.status).toBe(201);
    expect((await addRes.json()).data.id).toBe(SOURCE_ID);
    expect(m.addProjectTrendSource).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      platform: "tiktok",
      handle: "@acme",
      role: "COMPETITOR",
      addedBy: "member",
      displayName: undefined,
      profileUrl: undefined,
      nicheKey: undefined,
    });

    const delRes = await send(
      "DELETE",
      `${BASE}/watchlist/${SOURCE_ID}`,
      undefined,
      SEATLESS_ORG_CMO_TOKEN,
    );
    expect(delRes.status).toBe(200);
    expect((await delRes.json()).data).toEqual({
      id: SOURCE_ID,
      trendAccountId: ACCOUNT_ID,
    });
    expect(m.removeProjectTrendSource).toHaveBeenCalledWith(
      PROJECT_ID,
      SOURCE_ID,
    );

    const breakoutsRes = await send(
      "GET",
      `${BASE}/breakouts?platform=tiktok&hookType=contrarian_claim&formatArchetype=screen_demo&windowDays=21&limit=10&includeNichePeers=false`,
      undefined,
      SEATLESS_ORG_CMO_TOKEN,
    );
    expect(breakoutsRes.status).toBe(200);
    const breakoutsBody = await breakoutsRes.json();
    expect(breakoutsBody.data.breakouts).toHaveLength(1);
    expect(breakoutsBody.data.risingFormats).toHaveLength(1);
    expect(m.listProjectBreakouts).toHaveBeenCalledWith(PROJECT_ID, {
      platform: "tiktok",
      hookType: "contrarian_claim",
      formatArchetype: "screen_demo",
      windowDays: 21,
      limit: 10,
      includeNichePeers: false,
    });
    expect(m.listProjectRisingFormats).toHaveBeenCalledWith(PROJECT_ID, {
      platform: "tiktok",
      includeNichePeers: false,
    });

    const postRes = await send(
      "GET",
      `${BASE}/posts/${POST_ID}`,
      undefined,
      SEATLESS_ORG_CMO_TOKEN,
    );
    expect(postRes.status).toBe(200);
    expect((await postRes.json()).data.transcript).toBe(
      "Stop guessing your onboarding flow...",
    );
    expect(m.getProjectTrendPostDetail).toHaveBeenCalledWith(
      PROJECT_ID,
      POST_ID,
    );

    const refreshRes = await send(
      "POST",
      `${BASE}/refresh`,
      undefined,
      SEATLESS_ORG_CMO_TOKEN,
    );
    expect(refreshRes.status).toBe(200);
    expect((await refreshRes.json()).data).toEqual(SAMPLE_REFRESH);

    expect(m.requireNotCmoProject).not.toHaveBeenCalled();
    expect(m.requireAssignedOrganizationSeat).not.toHaveBeenCalled();
  });

  it("POST /watchlist enforces addedBy: member, maps cap to 409 and invalid handle to 422", async () => {
    const res = await send("POST", `${BASE}/watchlist`, {
      platform: "tiktok",
      handle: "@acme",
      addedBy: "auto_seed",
    });
    expect(res.status).toBe(201);
    expect(m.addProjectTrendSource).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        addedBy: "member",
      }),
    );

    m.addProjectTrendSource.mockRejectedValueOnce(
      new TrendWatchlistCapError(PROJECT_ID),
    );
    const capRes = await send("POST", `${BASE}/watchlist`, {
      platform: "tiktok",
      handle: "@overflow",
    });
    expect(capRes.status).toBe(409);

    m.addProjectTrendSource.mockRejectedValueOnce(
      unprocessableEntity("Invalid handle for tiktok"),
    );
    const invalidRes = await send("POST", `${BASE}/watchlist`, {
      platform: "tiktok",
      handle: "https://bad.host",
    });
    expect(invalidRes.status).toBe(422);

    const badQuery = await send("GET", `${BASE}/breakouts?windowDays=999`);
    expect(badQuery.status).toBe(422);

    m.requireCuso.mockClear();
    expect(
      (await send("GET", "/projects/not-a-uuid/trends/watchlist")).status,
    ).toBe(422);
    expect((await send("DELETE", `${BASE}/watchlist/not-a-uuid`)).status).toBe(
      422,
    );
    expect((await send("GET", `${BASE}/posts/not-a-uuid`)).status).toBe(422);
    expect(m.requireCuso).not.toHaveBeenCalled();
  });

  it("POST /refresh passes bounded extraction cap (5) and 45s wall-clock deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(AT);
    try {
      const res = await send("POST", `${BASE}/refresh`);
      expect(res.status).toBe(200);
      expect(m.refreshProjectTrendAccounts).toHaveBeenCalledWith(PROJECT_ID, {
        maxExtractionsPerRun: 5,
        shouldContinue: expect.any(Function),
      });
      const options: unknown = m.refreshProjectTrendAccounts.mock.calls[0]?.[1];
      if (
        !options ||
        typeof options !== "object" ||
        !("shouldContinue" in options) ||
        typeof options.shouldContinue !== "function"
      ) {
        throw new Error("Expected shouldContinue callback");
      }
      expect(options.shouldContinue()).toBe(true);
      vi.advanceTimersByTime(45_001);
      expect(options.shouldContinue()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed with 404 on cross-project / missing Cuso and missing source or post", async () => {
    m.requireCuso.mockRejectedValue(
      new CmoNotFoundError("Cuso is not hired yet"),
    );

    expect((await send("GET", `${BASE}/watchlist`)).status).toBe(404);
    expect(
      (
        await send("POST", `${BASE}/watchlist`, {
          platform: "tiktok",
          handle: "@acme",
        })
      ).status,
    ).toBe(404);
    expect(
      (await send("DELETE", `${BASE}/watchlist/${SOURCE_ID}`)).status,
    ).toBe(404);
    expect((await send("GET", `${BASE}/breakouts`)).status).toBe(404);
    expect((await send("GET", `${BASE}/posts/${POST_ID}`)).status).toBe(404);
    expect((await send("POST", `${BASE}/refresh`)).status).toBe(404);

    expect(m.listProjectTrendSources).not.toHaveBeenCalled();
    expect(m.addProjectTrendSource).not.toHaveBeenCalled();
    expect(m.removeProjectTrendSource).not.toHaveBeenCalled();
    expect(m.listProjectBreakouts).not.toHaveBeenCalled();
    expect(m.getProjectTrendPostDetail).not.toHaveBeenCalled();
    expect(m.refreshProjectTrendAccounts).not.toHaveBeenCalled();

    m.requireCuso.mockResolvedValue({ projectId: PROJECT_ID });
    m.removeProjectTrendSource.mockRejectedValueOnce(
      notFound("Trend source not found"),
    );
    expect(
      (await send("DELETE", `${BASE}/watchlist/${SOURCE_ID}`)).status,
    ).toBe(404);

    m.getProjectTrendPostDetail.mockResolvedValueOnce(null);
    expect((await send("GET", `${BASE}/posts/${POST_ID}`)).status).toBe(404);
  });

  it("enforces cmoClientCheck (403 cmo_client_required) on writes while keeping reads open to members", async () => {
    const sessionUser: AuthenticationContext = {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    };

    expect(
      (await send("GET", `${BASE}/watchlist`, undefined, sessionUser)).status,
    ).toBe(200);
    expect(
      (await send("GET", `${BASE}/breakouts`, undefined, sessionUser)).status,
    ).toBe(200);
    expect(
      (await send("GET", `${BASE}/posts/${POST_ID}`, undefined, sessionUser))
        .status,
    ).toBe(200);

    for (const [method, path, body] of [
      ["POST", `${BASE}/watchlist`, { platform: "tiktok", handle: "@acme" }],
      ["POST", `${BASE}/watchlist/discover`, { onlyIfNeverSeeded: true }],
      ["DELETE", `${BASE}/watchlist/${SOURCE_ID}`, undefined],
      ["POST", `${BASE}/refresh`, undefined],
    ] as const) {
      const res = await send(method, path, body, sessionUser);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await res.json()).toMatchObject({ kind: "cmo_client_required" });
    }
    expect(m.addProjectTrendSource).not.toHaveBeenCalled();
    expect(m.seedProjectTrendWatchlist).not.toHaveBeenCalled();
    expect(m.removeProjectTrendSource).not.toHaveBeenCalled();
    expect(m.refreshProjectTrendAccounts).not.toHaveBeenCalled();

    const coworker: AuthenticationContext = {
      actor: "coworker",
      coworkerId: "cw-1",
      vendorId: "v-1",
    };
    expect(
      (await send("GET", `${BASE}/watchlist`, undefined, coworker)).status,
    ).toBe(403);
  });

  it("auto-discovers watchlist accounts via POST /watchlist/discover and returns updated slots", async () => {
    m.seedProjectTrendWatchlist.mockResolvedValue({
      added: 1,
      skippedAlreadyTracked: 0,
      skippedRemoved: 0,
      skippedCap: 0,
      totalActive: 1,
      matchedNicheKeys: ["devtool_apis_sdks"],
    });
    m.listProjectTrendSources.mockResolvedValue([SAMPLE_SOURCE]);

    const res = await send("POST", `${BASE}/watchlist/discover`, {
      onlyIfNeverSeeded: true,
    });
    expect(res.status).toBe(200);
    expect(m.seedProjectTrendWatchlist).toHaveBeenCalledWith(PROJECT_ID, {
      discover: true,
      onlyIfNeverSeeded: true,
    });
    expect(await res.json()).toMatchObject({
      data: {
        added: 1,
        maxSources: MAX_PROJECT_TREND_SOURCES,
        remainingSlots: MAX_PROJECT_TREND_SOURCES - 1,
        sources: [{ id: SOURCE_ID }],
      },
    });
  });

  it("rejects Preprod requests on all 7 routes via mainnetOnly (422 mainnet_only_feature) before touching handlers", async () => {
    for (const [method, path, body] of [
      ["GET", `${BASE}/watchlist`, undefined],
      ["POST", `${BASE}/watchlist`, { platform: "tiktok", handle: "@acme" }],
      ["POST", `${BASE}/watchlist/discover`, {}],
      ["DELETE", `${BASE}/watchlist/${SOURCE_ID}`, undefined],
      ["GET", `${BASE}/breakouts`, undefined],
      ["GET", `${BASE}/posts/${POST_ID}`, undefined],
      ["POST", `${BASE}/refresh`, undefined],
    ] as const) {
      const res = await send(method, path, body, CMO_TOKEN, {
        [NETWORK_HEADER]: "preprod",
      });
      expect(res.status, `${method} ${path}`).toBe(422);
      expect(await res.json()).toMatchObject({ kind: "mainnet_only_feature" });
    }
    expect(m.requireCuso).not.toHaveBeenCalled();
    expect(m.listProjectTrendSources).not.toHaveBeenCalled();
    expect(m.addProjectTrendSource).not.toHaveBeenCalled();
    expect(m.seedProjectTrendWatchlist).not.toHaveBeenCalled();
    expect(m.removeProjectTrendSource).not.toHaveBeenCalled();
    expect(m.listProjectBreakouts).not.toHaveBeenCalled();
    expect(m.getProjectTrendPostDetail).not.toHaveBeenCalled();
    expect(m.refreshProjectTrendAccounts).not.toHaveBeenCalled();
  });
});
