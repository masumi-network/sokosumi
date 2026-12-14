import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";

import mountApproveAdminCmoReviewPost from "./[postId]/approve/post";
import mountRegenerateAdminCmoReviewPost from "./[postId]/regenerate/post";
import mountRewriteAdminCmoReviewPost from "./[postId]/rewrite/post";
import mountListAdminCmoReviewQueue from "./queue/get";

const POST_1_ID = "11111111-1111-4111-8111-111111111111";
const POST_2_ID = "22222222-2222-4222-8222-222222222222";
const POST_3_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_2_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STRATEGY_1_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BOT_1_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const {
  socialPostFindManyMock,
  socialPostFindUniqueMock,
  socialPostUpdateMock,
  marketingStrategyFindUniqueMock,
  marketingStrategyUpdateMock,
  sokoBotFindFirstMock,
  startCmoProductionMock,
  authContextState,
} = vi.hoisted(() => ({
  authContextState: { current: null as AuthenticationContext | null },
  socialPostFindManyMock: vi.fn(),
  socialPostFindUniqueMock: vi.fn(),
  socialPostUpdateMock: vi.fn(),
  marketingStrategyFindUniqueMock: vi.fn(),
  marketingStrategyUpdateMock: vi.fn(),
  sokoBotFindFirstMock: vi.fn(),
  startCmoProductionMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const tx = {
    socialPost: {
      update: socialPostUpdateMock,
    },
    marketingStrategy: {
      findUnique: marketingStrategyFindUniqueMock,
      update: marketingStrategyUpdateMock,
    },
  };
  return {
    default: {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
      socialPost: {
        findMany: socialPostFindManyMock,
        findUnique: socialPostFindUniqueMock,
        update: socialPostUpdateMock,
      },
      marketingStrategy: {
        findUnique: marketingStrategyFindUniqueMock,
        update: marketingStrategyUpdateMock,
      },
      sokoBot: {
        findFirst: sokoBotFindFirstMock,
      },
    },
  };
});

vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...actual,
    startCmoProduction: startCmoProductionMock,
  };
});

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<unknown>,
    ) => {
      if (!authContextState.current) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        });
      }
      c.set("authContext", authContextState.current);
      await next();
    },
  };
});

function createAdminContext(role: "admin" | "user" = "admin") {
  return {
    actor: "user",
    userId: "admin-1",
    organizationId: null,
    role,
  } satisfies UserAuthenticationContext;
}

function buildApp() {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use(
    "*",
    createMiddleware(async (c, next) => {
      requireAdminAuthContext(c.var.authContext);
      await next();
    }),
  );
  mountListAdminCmoReviewQueue(app);
  mountApproveAdminCmoReviewPost(app);
  mountRewriteAdminCmoReviewPost(app);
  mountRegenerateAdminCmoReviewPost(app);
  return app;
}

describe("Admin CMO Review routes (Alexa-In-The-Loop)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authContextState.current = createAdminContext("admin");
  });

  it("rejects non-admin users with 403", async () => {
    authContextState.current = createAdminContext("user");
    const app = buildApp();
    const res = await app.request("/queue");
    expect(res.status).toBe(403);
  });

  it("lists pending unreviewed CMO posts and filters out already approved or regenerating posts", async () => {
    socialPostFindManyMock.mockResolvedValue([
      {
        id: POST_1_ID,
        projectId: PROJECT_1_ID,
        provider: "linkedin",
        text: "Why shipping daily beats planning quarterly.",
        scheduledAt: new Date("2026-12-15T10:00:00.000Z"),
        status: "SCHEDULED",
        media: [
          {
            pathname: "drive/orgs/org-1/post-1.jpg",
            fileUrl: "https://cdn.example.com/post-1.jpg",
            name: "post-1.jpg",
            size: 120000,
            mimeType: "image/jpeg",
            kind: "image",
          },
        ],
        planning: {
          id: "entry-1",
          title: "Daily shipping beats quarterly planning",
          format: "carousel",
          pillar: "Founder lessons",
        },
        project: { name: "Acme Labs", websiteUrl: "https://acme.io" },
      },
      {
        id: POST_2_ID,
        projectId: PROJECT_2_ID,
        provider: "x",
        text: "Already approved by Alexa.",
        scheduledAt: new Date("2026-12-15T12:00:00.000Z"),
        status: "SCHEDULED",
        media: [],
        planning: {
          id: "entry-2",
          title: "Approved post",
          format: "post",
          humanReview: {
            status: "approved",
            reviewerName: "Alexa",
            reviewedAt: "2026-12-14T10:00:00.000Z",
          },
        },
        project: { name: "Beta Co", websiteUrl: "https://beta.co" },
      },
      {
        id: POST_3_ID,
        projectId: PROJECT_2_ID,
        provider: "instagram",
        text: "Second pending post",
        scheduledAt: null,
        status: "DRAFT",
        media: [],
        planning: {
          id: "entry-3",
          title: "Instagram story",
          format: "reel",
          pillar: "Product",
        },
        project: { name: "", websiteUrl: "https://www.beta.co" },
      },
    ]);

    const app = buildApp();
    const res = await app.request("/queue?limit=20");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        items: Array<{
          id: string;
          businessName: string;
          provider: string;
          format: string;
          pillar: string | null;
          media: Array<{ url: string; mimeType: string; kind: string }>;
        }>;
        totalPending: number;
        projects: Array<{
          projectId: string;
          businessName: string;
          pendingCount: number;
        }>;
      };
    };

    expect(body.data.totalPending).toBe(2);
    expect(body.data.items).toHaveLength(2);
    expect(body.data.items[0]).toMatchObject({
      id: POST_1_ID,
      businessName: "Acme Labs",
      provider: "linkedin",
      format: "carousel",
      pillar: "Founder lessons",
      media: [
        {
          url: "https://cdn.example.com/post-1.jpg",
          mimeType: "image/jpeg",
          kind: "image",
        },
      ],
    });
    expect(body.data.items[1]).toMatchObject({
      id: POST_3_ID,
      businessName: "beta.co",
      provider: "instagram",
      format: "reel",
    });
    expect(body.data.projects).toEqual([
      { projectId: PROJECT_1_ID, businessName: "Acme Labs", pendingCount: 1 },
      { projectId: PROJECT_2_ID, businessName: "beta.co", pendingCount: 1 },
    ]);
  });

  it("approves a post and preserves existing planning fields", async () => {
    socialPostFindUniqueMock.mockResolvedValue({
      id: POST_1_ID,
      planning: {
        id: "entry-1",
        title: "Keep me",
        format: "post",
        pillar: "Growth",
      },
    });
    socialPostUpdateMock.mockResolvedValue({ id: POST_1_ID });

    const app = buildApp();
    const res = await app.request(`/${POST_1_ID}/approve`, { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        id: string;
        humanReview: {
          status: string;
          reviewerName: string;
          reviewedAt: string;
        };
      };
    };
    expect(body.data.id).toBe(POST_1_ID);
    expect(body.data.humanReview.status).toBe("approved");
    expect(body.data.humanReview.reviewerName).toBe("Alexa");
    expect(socialPostUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: POST_1_ID },
        data: expect.objectContaining({
          revision: { increment: 1 },
          planning: expect.objectContaining({
            id: "entry-1",
            title: "Keep me",
            pillar: "Growth",
            humanReview: expect.objectContaining({
              status: "approved",
              reviewerName: "Alexa",
            }),
          }),
        }),
      }),
    );
  });

  it("rewrites post copy, syncs strategy calendar draft, and marks approved", async () => {
    socialPostFindUniqueMock.mockResolvedValue({
      id: POST_1_ID,
      status: "SCHEDULED",
      revision: 2,
      planning: { id: "entry-1", title: "Original", format: "post" },
      marketingStrategyId: STRATEGY_1_ID,
    });
    socialPostUpdateMock.mockResolvedValue({
      id: POST_1_ID,
      text: "Sharper copy approved by Alexa.",
      status: "SCHEDULED",
      revision: 3,
    });
    marketingStrategyFindUniqueMock.mockResolvedValue({
      id: STRATEGY_1_ID,
      plan: {
        month: "2026-12",
        summary: "December growth plan",
        goals: ["Grow signups"],
        pillars: [{ name: "Growth", share: 100 }],
        channels: [{ channel: "linkedin", cadence: "5 a week" }],
        calendar: [
          {
            id: "entry-1",
            date: "2026-12-15",
            channel: "linkedin",
            format: "post",
            title: "Original",
            status: "scheduled",
            draft: "Old copy",
          },
        ],
      },
    });
    marketingStrategyUpdateMock.mockResolvedValue({ id: STRATEGY_1_ID });

    const app = buildApp();
    const res = await app.request(`/${POST_1_ID}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Sharper copy approved by Alexa." }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        id: string;
        text: string;
        revision: number;
        humanReview: { status: string; reviewerName: string };
      };
    };
    expect(body.data.text).toBe("Sharper copy approved by Alexa.");
    expect(body.data.revision).toBe(3);
    expect(body.data.humanReview.status).toBe("approved");
    expect(marketingStrategyUpdateMock).toHaveBeenCalledTimes(1);
  });

  it("triggers regeneration with note and target and kicks scoped CMO production", async () => {
    socialPostFindUniqueMock.mockResolvedValue({
      id: POST_1_ID,
      projectId: PROJECT_1_ID,
      status: "SCHEDULED",
      revision: 4,
      planning: {
        id: "entry-1",
        title: "Original",
        format: "post",
        mediaRegenVersion: 1,
      },
      marketingStrategyId: STRATEGY_1_ID,
    });
    socialPostUpdateMock.mockResolvedValue({ id: POST_1_ID });
    marketingStrategyFindUniqueMock.mockResolvedValue({
      id: STRATEGY_1_ID,
      plan: {
        month: "2026-12",
        summary: "December growth plan",
        goals: ["Grow signups"],
        pillars: [{ name: "Growth", share: 100 }],
        channels: [{ channel: "linkedin", cadence: "5 a week" }],
        calendar: [
          {
            id: "entry-1",
            date: "2026-12-15",
            channel: "linkedin",
            format: "post",
            title: "Original",
            status: "scheduled",
            draft: "Old copy",
            mediaRegenVersion: 1,
          },
        ],
      },
    });
    marketingStrategyUpdateMock.mockResolvedValue({ id: STRATEGY_1_ID });
    sokoBotFindFirstMock.mockResolvedValue({ id: BOT_1_ID });
    startCmoProductionMock.mockResolvedValue(undefined);

    const app = buildApp();
    const res = await app.request(`/${POST_1_ID}/regenerate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        note: "Make the hook punchier and brighten the visual",
        target: "both",
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        id: string;
        humanReview: {
          status: string;
          reviewerName: string;
          note: string | null;
        };
      };
    };
    expect(body.data.humanReview).toMatchObject({
      status: "regenerating",
      reviewerName: "Alexa",
      note: "Make the hook punchier and brighten the visual",
    });
    expect(socialPostUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "DRAFT",
          text: "",
          media: [],
          planning: expect.objectContaining({
            mediaRegenVersion: 2,
            mediaRegenNote: "Make the hook punchier and brighten the visual",
            textAuthored: false,
            humanReview: expect.objectContaining({
              status: "regenerating",
            }),
          }),
        }),
      }),
    );
    expect(startCmoProductionMock).toHaveBeenCalledWith(BOT_1_ID, {
      onlyForEntryIds: [POST_1_ID, "entry-1"],
    });
  });

  it("returns 404 when approving an unknown post", async () => {
    socialPostFindUniqueMock.mockResolvedValue(null);
    const app = buildApp();
    const res = await app.request(`/${POST_1_ID}/approve`, { method: "POST" });
    expect(res.status).toBe(404);
  });
});
