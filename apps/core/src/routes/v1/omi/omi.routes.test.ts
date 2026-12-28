import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

const { mockEnv, mockPrisma, mockSummarizeOmiSnippet, mockSummarizeOmiDay } =
  vi.hoisted(() => ({
    mockEnv: {
      OMI_API_KEY: "test-omi-api-key" as string | undefined,
      OMI_WEBHOOK_SECRET: "test-omi-webhook-secret" as string | undefined,
    },
    mockPrisma: {
      user: {
        findUnique: vi.fn(),
      },
      omiSnippet: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      omiDailySummary: {
        findMany: vi.fn(),
        upsert: vi.fn(),
      },
      syncMetadata: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
      },
    },
    mockSummarizeOmiSnippet: vi.fn(),
    mockSummarizeOmiDay: vi.fn(),
  }));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/config/env", () => ({
  getEnv: () => mockEnv,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: mockPrisma,
}));

vi.mock("@/lib/omi/ai", () => ({
  summarizeOmiSnippet: mockSummarizeOmiSnippet,
  summarizeOmiDay: mockSummarizeOmiDay,
}));

import mountPostOmiDailySummary from "./daily-summary/post";
import mountGetOmi from "./get";
import mountPostOmiSync from "./sync/post";

function createOmiApp(authContext: AuthenticationContext) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });
  mountGetOmi(app);
  mountPostOmiSync(app);
  mountPostOmiDailySummary(app);
  return app;
}

const patrickAuth: AuthenticationContext = {
  actor: "user",
  userId: "user_patrick",
  organizationId: null,
  role: "admin",
  authenticationMethod: "session",
};

const otherUserAuth: AuthenticationContext = {
  actor: "user",
  userId: "user_other",
  organizationId: null,
  role: "user",
  authenticationMethod: "session",
};

describe("/v1/omi routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mockEnv.OMI_API_KEY = "test-omi-api-key";
    mockEnv.OMI_WEBHOOK_SECRET = "test-omi-webhook-secret";
    mockPrisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "user_patrick"
          ? { id: "user_patrick", email: "Patrick@NMKR.io" }
          : { id: "user_other", email: "someone@example.com" },
    );
    mockPrisma.omiSnippet.findMany.mockResolvedValue([]);
    mockPrisma.omiDailySummary.findMany.mockResolvedValue([]);
    mockPrisma.syncMetadata.findUnique.mockResolvedValue(null);
    mockPrisma.syncMetadata.upsert.mockResolvedValue({});
  });

  it("forbids non-Patrick users and coworker actors across all /v1/omi endpoints", async () => {
    const otherApp = createOmiApp(otherUserAuth);
    expect((await otherApp.request("http://localhost/")).status).toBe(403);
    expect(
      (await otherApp.request("http://localhost/sync", { method: "POST" }))
        .status,
    ).toBe(403);
    expect(
      (
        await otherApp.request("http://localhost/daily-summary", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ date: "2026-12-11" }),
        })
      ).status,
    ).toBe(403);

    const coworkerApp = createOmiApp({
      actor: "coworker",
      coworkerId: "cow_1",
      vendorId: TEST_VENDOR_ID,
    });
    expect((await coworkerApp.request("http://localhost/")).status).toBe(403);
  });

  it("returns Omi overview, snippets, daily summary, and stats for Patrick", async () => {
    const recordedAt = new Date("2026-12-11T09:15:00.000Z");
    mockPrisma.omiSnippet.findMany.mockResolvedValue([
      {
        id: "snip_1",
        externalId: "ext_1",
        sessionId: null,
        source: "api_sync",
        recordedAt,
        durationSeconds: 120,
        audioBlobUrl: null,
        transcript: "You: Discussed Sokosumi roadmap.",
        title: "Roadmap sync",
        summary: "Reviewed upcoming milestones.",
        keyPoints: ["Q1 launch"],
        actionItems: ["Send follow-up notes"],
        category: "work",
        status: "summarized",
        error: null,
        costUsd: 0.0004,
        createdAt: recordedAt,
        updatedAt: recordedAt,
      },
    ]);
    mockPrisma.omiDailySummary.findMany.mockResolvedValue([
      {
        id: "daily_1",
        date: "2026-12-11",
        headline: "Productive roadmap day",
        summary: "Aligned on Q1 milestones.",
        highlights: ["Q1 launch agreed"],
        actionItems: ["Send follow-up notes"],
        snippetCount: 1,
        lastSnippetAt: recordedAt,
        costUsd: 0.0003,
        createdAt: recordedAt,
        updatedAt: recordedAt,
      },
    ]);

    const app = createOmiApp(patrickAuth);
    const response = await app.request("http://localhost/?date=2026-12-11");
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      data: {
        enabled: boolean;
        selectedDate: string;
        snippets: Array<{ id: string }>;
        dailySummary: { headline: string } | null;
        stats: { daySnippets: number; dayDurationSeconds: number };
      };
    };
    expect(payload.data.enabled).toBe(true);
    expect(payload.data.selectedDate).toBe("2026-12-11");
    expect(payload.data.snippets).toHaveLength(1);
    expect(payload.data.dailySummary?.headline).toBe("Productive roadmap day");
    expect(payload.data.stats.daySnippets).toBe(1);
    expect(payload.data.stats.dayDurationSeconds).toBe(120);
  });

  it("syncs conversations from the Omi Developer API and refreshes daily summary", async () => {
    const startedAt = new Date("2026-12-11T10:00:00.000Z");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            id: "omi_conv_1",
            started_at: startedAt.toISOString(),
            finished_at: "2026-12-11T10:02:00.000Z",
            transcript_segments: [
              { text: "Plan the release notes for Omi beta.", is_user: true },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    mockPrisma.omiSnippet.findUnique.mockResolvedValue(null);
    mockPrisma.omiSnippet.create.mockResolvedValue({
      id: "snip_new_1",
      userId: "user_patrick",
      externalId: "omi_conv_1",
      source: "api_sync",
      recordedAt: startedAt,
      durationSeconds: 120,
      transcript: "You: Plan the release notes for Omi beta.",
      title: null,
      costUsd: 0,
    });
    mockPrisma.omiSnippet.update.mockResolvedValue({});
    mockPrisma.omiSnippet.findMany.mockResolvedValue([
      {
        id: "snip_new_1",
        recordedAt: startedAt,
        transcript: "You: Plan the release notes for Omi beta.",
        title: "Omi release notes",
        summary: "Planned Omi release notes.",
        keyPoints: ["Release notes"],
        actionItems: ["Write changelog"],
      },
    ]);
    mockSummarizeOmiSnippet.mockResolvedValue({
      title: "Omi release notes",
      summary: "Planned Omi release notes.",
      keyPoints: ["Release notes"],
      actionItems: ["Write changelog"],
      category: "work",
      costUsd: 0.0002,
    });
    mockSummarizeOmiDay.mockResolvedValue({
      headline: "Omi release planning",
      summary: "Prepared release notes.",
      highlights: ["Release notes planned"],
      actionItems: ["Write changelog"],
      costUsd: 0.0003,
    });
    mockPrisma.omiDailySummary.upsert.mockResolvedValue({
      id: "daily_1",
      date: "2026-12-11",
      headline: "Omi release planning",
      summary: "Prepared release notes.",
      highlights: ["Release notes planned"],
      actionItems: ["Write changelog"],
      snippetCount: 1,
      lastSnippetAt: startedAt,
      costUsd: 0.0003,
      createdAt: startedAt,
      updatedAt: startedAt,
    });

    const app = createOmiApp(patrickAuth);
    const response = await app.request("http://localhost/sync", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("https://api.omi.me/v1/dev/user/conversations"),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer test-omi-api-key",
        }),
      }),
    );

    const payload = (await response.json()) as {
      data: {
        fetched: number;
        imported: number;
        summarized: number;
        refreshedDates: string[];
        warning: string | null;
      };
    };
    expect(payload.data.fetched).toBe(1);
    expect(payload.data.imported).toBe(1);
    expect(payload.data.summarized).toBe(1);
    expect(payload.data.refreshedDates).toEqual(["2026-12-11"]);
    expect(payload.data.warning).toBeNull();
  });

  it("regenerates the daily summary for the requested date", async () => {
    const recordedAt = new Date("2026-12-11T15:00:00.000Z");
    mockPrisma.omiSnippet.findMany.mockResolvedValue([
      {
        id: "snip_1",
        recordedAt,
        transcript: "You: Wrap up sprint review.",
        title: "Sprint review",
        summary: "Wrapped up sprint review.",
        keyPoints: ["Sprint closed"],
        actionItems: [],
      },
    ]);
    mockSummarizeOmiDay.mockResolvedValue({
      headline: "Sprint wrapped cleanly",
      summary: "Closed out the sprint.",
      highlights: ["Sprint closed"],
      actionItems: [],
      costUsd: 0.0002,
    });
    mockPrisma.omiDailySummary.upsert.mockResolvedValue({
      id: "daily_2",
      date: "2026-12-11",
      headline: "Sprint wrapped cleanly",
      summary: "Closed out the sprint.",
      highlights: ["Sprint closed"],
      actionItems: [],
      snippetCount: 1,
      lastSnippetAt: recordedAt,
      costUsd: 0.0002,
      createdAt: recordedAt,
      updatedAt: recordedAt,
    });

    const app = createOmiApp(patrickAuth);
    const response = await app.request("http://localhost/daily-summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: "2026-12-11" }),
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data: { headline: string; snippetCount: number };
    };
    expect(payload.data.headline).toBe("Sprint wrapped cleanly");
    expect(payload.data.snippetCount).toBe(1);
  });
});
