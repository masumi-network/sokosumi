import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { defaultValidationHook, type EnvVariables } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { NETWORK_HEADER } from "@/middleware/network-scope";
import type { WorkspaceContext } from "@/middleware/workspace";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const m = vi.hoisted(() => ({
  requireProjectAccess: vi.fn(),
  requireNotCmoProject: vi.fn(),
  listProjectTrendSources: vi.fn(),
  addProjectTrendSource: vi.fn(),
  removeProjectTrendSource: vi.fn(),
  listProjectBreakouts: vi.fn(),
  listProjectRisingFormats: vi.fn(),
  getProjectTrendPostDetail: vi.fn(),
  refreshProjectTrendAccounts: vi.fn(),
}));

vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: m.requireProjectAccess,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  requireNotCmoProject: m.requireNotCmoProject,
}));
vi.mock("@/services/trend-watchlist.service", async (original) => ({
  ...(await original<typeof import("@/services/trend-watchlist.service")>()),
  listProjectTrendSources: m.listProjectTrendSources,
  addProjectTrendSource: m.addProjectTrendSource,
  removeProjectTrendSource: m.removeProjectTrendSource,
}));
vi.mock("@/services/trend-query.service", () => ({
  listProjectBreakouts: m.listProjectBreakouts,
  listProjectRisingFormats: m.listProjectRisingFormats,
  getProjectTrendPostDetail: m.getProjectTrendPostDetail,
}));
vi.mock("@/services/trend-ingestion.service", () => ({
  refreshProjectTrendAccounts: m.refreshProjectTrendAccounts,
}));

import {
  MAX_PROJECT_TREND_SOURCES,
  TrendWatchlistCapError,
} from "@/services/trend-watchlist.service";
import { cmoProjectLock } from "../../cmo-project-lock";
import mountListBreakouts from "./breakouts/get";
import mountGetPost from "./posts/[postId]/get";
import mountRefresh from "./refresh/post";
import mountRemoveSource from "./watchlist/[sourceId]/delete";
import mountGetWatchlist from "./watchlist/get";
import mountAddSource from "./watchlist/post";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_ID = "44444444-4444-4444-8444-444444444444";
const POST_ID = "55555555-5555-4555-8555-555555555555";
const PATTERN_ID = "66666666-6666-4666-8666-666666666666";
const AT = new Date("2026-11-30T10:00:00.000Z");
const BASE = `http://localhost/projects/${PROJECT_ID}/trends`;

const AUTH: AuthenticationContext = {
  actor: "user",
  userId: "user_1",
  organizationId: "org_1",
  role: "user",
  authenticationMethod: "session",
};

const WORKSPACE: WorkspaceContext = {
  workspaceId: WORKSPACE_ID,
  userId: "user_1",
  organizationId: "org_1",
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
  caption: "Stop guessing your onboarding funnel",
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
    structureSteps: ["Challenge common habit", "Show live metric", "CTA"],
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

function createApp() {
  const app = new OpenAPIHono<EnvVariables>({
    defaultHook: defaultValidationHook,
  });
  app.use("*", async (c, next) => {
    c.set("requestId", "trend_route_test");
    c.set("isAuthenticated", true);
    c.set("authContext", AUTH);
    c.set("workspaceContext", WORKSPACE);
    await next();
  });
  app.use("/projects/*", cmoProjectLock);
  const projects = new OpenAPIHono<EnvVariables>({
    defaultHook: defaultValidationHook,
  });
  mountGetWatchlist(projects);
  mountAddSource(projects);
  mountRemoveSource(projects);
  mountListBreakouts(projects);
  mountGetPost(projects);
  mountRefresh(projects);
  app.route("/projects", projects);
  app.onError(errorHandler);
  return app;
}

beforeEach(() => {
  vi.resetAllMocks();
  m.requireProjectAccess.mockResolvedValue({
    projectId: PROJECT_ID,
    workspaceId: WORKSPACE_ID,
  });
  m.requireNotCmoProject.mockResolvedValue(undefined);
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
    transcript: "Stop guessing your onboarding funnel...",
    metricsRefreshedAt: AT,
  });
  m.refreshProjectTrendAccounts.mockResolvedValue(SAMPLE_REFRESH);
});

describe("Project Trend Radar routes", () => {
  it("GET /watchlist returns watched sources, cap, and remaining slots", async () => {
    const res = await createApp().request(`${BASE}/watchlist`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.maxSources).toBe(MAX_PROJECT_TREND_SOURCES);
    expect(body.data.remainingSlots).toBe(MAX_PROJECT_TREND_SOURCES - 1);
    expect(body.data.sources).toHaveLength(1);
    expect(body.data.sources[0].id).toBe(SOURCE_ID);
    expect(m.listProjectTrendSources).toHaveBeenCalledWith(PROJECT_ID);
  });

  it("POST /watchlist returns 201 and always sets addedBy: member", async () => {
    const res = await createApp().request(`${BASE}/watchlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "tiktok",
        handle: "@acme",
        role: "COMPETITOR",
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.id).toBe(SOURCE_ID);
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
  });

  it("POST /watchlist maps TrendWatchlistCapError to 409 and invalid handles to 422", async () => {
    m.addProjectTrendSource.mockRejectedValueOnce(
      new TrendWatchlistCapError(PROJECT_ID),
    );
    const capRes = await createApp().request(`${BASE}/watchlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: "tiktok", handle: "@overflow" }),
    });
    expect(capRes.status).toBe(409);

    m.addProjectTrendSource.mockRejectedValueOnce(
      unprocessableEntity("Invalid handle for tiktok"),
    );
    const invalidRes = await createApp().request(`${BASE}/watchlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: "tiktok", handle: "https://bad.host" }),
    });
    expect(invalidRes.status).toBe(422);
  });

  it("DELETE /watchlist/:sourceId removes the source and maps missing/cross-project to 404", async () => {
    const okRes = await createApp().request(`${BASE}/watchlist/${SOURCE_ID}`, {
      method: "DELETE",
    });
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.data).toEqual({ id: SOURCE_ID, trendAccountId: ACCOUNT_ID });
    expect(m.removeProjectTrendSource).toHaveBeenCalledWith(
      PROJECT_ID,
      SOURCE_ID,
    );

    m.removeProjectTrendSource.mockRejectedValueOnce(
      notFound("Trend source not found"),
    );
    const missingRes = await createApp().request(
      `${BASE}/watchlist/${SOURCE_ID}`,
      { method: "DELETE" },
    );
    expect(missingRes.status).toBe(404);
  });

  it("GET /breakouts forwards query filters and returns breakouts plus risingFormats", async () => {
    const res = await createApp().request(
      `${BASE}/breakouts?platform=tiktok&hookType=contrarian_claim&formatArchetype=screen_demo&windowDays=21&limit=10&includeNichePeers=false`,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.breakouts).toHaveLength(1);
    expect(body.data.risingFormats).toHaveLength(1);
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

    const badQuery = await createApp().request(
      `${BASE}/breakouts?windowDays=999`,
    );
    expect(badQuery.status).toBe(422);
  });

  it("GET /posts/:postId returns full post detail + transcript and 404 when not accessible", async () => {
    const okRes = await createApp().request(`${BASE}/posts/${POST_ID}`);
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.data.id).toBe(POST_ID);
    expect(body.data.transcript).toBe(
      "Stop guessing your onboarding funnel...",
    );
    expect(m.getProjectTrendPostDetail).toHaveBeenCalledWith(
      PROJECT_ID,
      POST_ID,
    );

    m.getProjectTrendPostDetail.mockResolvedValueOnce(null);
    const missingRes = await createApp().request(`${BASE}/posts/${POST_ID}`);
    expect(missingRes.status).toBe(404);
  });

  it("POST /refresh triggers bounded refresh with deadline and extraction cap", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(AT);
    try {
      const res = await createApp().request(`${BASE}/refresh`, {
        method: "POST",
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toEqual(SAMPLE_REFRESH);
      expect(m.refreshProjectTrendAccounts).toHaveBeenCalledWith(PROJECT_ID, {
        maxExtractionsPerRun: 5,
        shouldContinue: expect.any(Function),
      });
      const options = m.refreshProjectTrendAccounts.mock.calls[0]?.[1] as {
        shouldContinue: () => boolean;
      };
      expect(options.shouldContinue()).toBe(true);
      vi.advanceTimersByTime(45_001);
      expect(options.shouldContinue()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects Preprod requests on /projects/:id/trends/* via mainnetOnly before invoking handlers", async () => {
    const { default: projectsRouter } = await import("../../index");
    const mounted = new OpenAPIHono<EnvVariables>({
      defaultHook: defaultValidationHook,
    });
    mounted.route("/projects", projectsRouter);
    mounted.onError(errorHandler);

    for (const [method, suffix] of [
      ["GET", "/watchlist"],
      ["POST", "/watchlist"],
      ["GET", "/breakouts"],
      ["POST", "/refresh"],
    ] as const) {
      const res = await mounted.request(`${BASE}${suffix}`, {
        method,
        headers: { [NETWORK_HEADER]: "preprod" },
      });
      expect(res.status, `${method} ${suffix}`).toBe(422);
    }
    expect(m.listProjectTrendSources).not.toHaveBeenCalled();
    expect(m.addProjectTrendSource).not.toHaveBeenCalled();
    expect(m.listProjectBreakouts).not.toHaveBeenCalled();
    expect(m.refreshProjectTrendAccounts).not.toHaveBeenCalled();
  });

  it("applies cmoProjectLock (409) to Trend Radar writes while leaving reads open", async () => {
    m.requireNotCmoProject.mockRejectedValue(
      conflict("CMO project is read-only"),
    );

    expect((await createApp().request(`${BASE}/watchlist`)).status).toBe(200);
    expect((await createApp().request(`${BASE}/breakouts`)).status).toBe(200);
    expect((await createApp().request(`${BASE}/posts/${POST_ID}`)).status).toBe(
      200,
    );

    expect(
      (
        await createApp().request(`${BASE}/watchlist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ platform: "tiktok", handle: "@acme" }),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await createApp().request(`${BASE}/watchlist/${SOURCE_ID}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(409);
    expect(
      (await createApp().request(`${BASE}/refresh`, { method: "POST" })).status,
    ).toBe(409);
  });
});
