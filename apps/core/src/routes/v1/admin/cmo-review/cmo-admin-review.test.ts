import { randomUUID } from "node:crypto";

import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type {
  AuthenticationContext,
  UserAuthenticationContext,
} from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";
import { cmoReviewedVisualKey } from "@/services/cmo-media-maker.service";

import mountApproveAdminCmoReviewPost from "./[postId]/approve/post";
import mountRegenerateAdminCmoReviewPost from "./[postId]/regenerate/post";
import mountRewriteAdminCmoReviewPost from "./[postId]/rewrite/post";
import mountListAdminCmoReviewQueue from "./queue/get";

const POST_1_ID = "11111111-1111-4111-8111-111111111111";
const POST_2_ID = "22222222-2222-4222-8222-222222222222";
const POST_3_ID = "33333333-3333-4333-8333-333333333333";
const POST_4_ID = "44444444-4444-4444-8444-444444444444";
const POST_5_ID = "55555555-5555-4555-8555-555555555555";
const POST_6_ID = "66666666-6666-4666-8666-666666666666";
const PROJECT_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_2_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STRATEGY_1_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BOT_1_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const {
  queryRawMock,
  socialPostFindManyMock,
  socialPostFindUniqueMock,
  socialPostUpdateManyMock,
  marketingStrategyFindUniqueMock,
  marketingStrategyUpdateManyMock,
  sokoBotFindFirstMock,
  startCmoProductionMock,
  authContextState,
} = vi.hoisted(() => ({
  authContextState: { current: null as AuthenticationContext | null },
  queryRawMock: vi.fn(),
  socialPostFindManyMock: vi.fn(),
  socialPostFindUniqueMock: vi.fn(),
  socialPostUpdateManyMock: vi.fn(),
  marketingStrategyFindUniqueMock: vi.fn(),
  marketingStrategyUpdateManyMock: vi.fn(),
  sokoBotFindFirstMock: vi.fn(),
  startCmoProductionMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const tx = {
    socialPost: {
      findUnique: socialPostFindUniqueMock,
      updateMany: socialPostUpdateManyMock,
    },
    marketingStrategy: {
      findUnique: marketingStrategyFindUniqueMock,
      updateMany: marketingStrategyUpdateManyMock,
    },
  };
  return {
    default: {
      $queryRaw: queryRawMock,
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
      socialPost: {
        findMany: socialPostFindManyMock,
        findUnique: socialPostFindUniqueMock,
        updateMany: socialPostUpdateManyMock,
      },
      marketingStrategy: {
        findUnique: marketingStrategyFindUniqueMock,
        updateMany: marketingStrategyUpdateManyMock,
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

/** Serves the queue's reads the way Postgres would: by status or id, at most `take` rows. */
function queueRows<
  Row extends { id: string; status: string; planning?: unknown },
>(rows: Row[]) {
  socialPostFindManyMock.mockImplementation(
    async (args: {
      where: { status?: { in: string[] }; id?: { in: string[] } };
      take: number;
    }) =>
      rows
        .filter((row) =>
          args.where.id
            ? args.where.id.in.includes(row.id)
            : args.where.status?.in.includes(row.status),
        )
        .slice(0, args.take),
  );
  queryRawMock.mockImplementation(
    async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      const [statuses, path, value] = values.filter(
        (v) => Array.isArray(v) || typeof v === "string",
      ) as [string[], [string, string], string];
      return rows
        .filter((row) => {
          const planning = row.planning as Record<string, unknown> | undefined;
          const field = planning?.[path[0]] as
            | Record<string, unknown>
            | undefined;
          return statuses.includes(row.status) && field?.[path[1]] === value;
        })
        .map(({ id }) => ({ id }));
    },
  );
}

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
    queryRawMock.mockResolvedValue([]);
    authContextState.current = createAdminContext("admin");
  });

  it("rejects non-admin users with 403", async () => {
    authContextState.current = createAdminContext("user");
    const app = buildApp();
    const res = await app.request("/queue");
    expect(res.status).toBe(403);
  });

  it("lists pending written CMO posts, excludes approved/placeholder/in-flight regenerating posts, and re-surfaces settled regenerated posts", async () => {
    queueRows([
      {
        id: POST_1_ID,
        projectId: PROJECT_1_ID,
        marketingStrategyId: STRATEGY_1_ID,
        provider: "linkedin",
        text: "Why shipping daily beats planning quarterly.",
        scheduledAt: new Date("2026-12-15T10:00:00.000Z"),
        status: "SCHEDULED",
        revision: 2,
        updatedAt: new Date("2026-12-14T10:00:00.000Z"),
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
          format: "image",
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
        revision: 3,
        updatedAt: new Date("2026-12-14T11:00:00.000Z"),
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
        // Unwritten placeholder draft (text matches planning.brief) -> excluded.
        id: POST_4_ID,
        projectId: PROJECT_1_ID,
        provider: "linkedin",
        text: "Explain how weekly launches compound.",
        scheduledAt: null,
        status: "DRAFT",
        revision: 1,
        updatedAt: new Date("2026-12-14T11:00:00.000Z"),
        media: [],
        planning: {
          id: "entry-4",
          title: "Weekly launches",
          brief: "Explain how weekly launches compound.",
          format: "post",
        },
        project: { name: "Acme Labs", websiteUrl: "https://acme.io" },
      },
      {
        // Still regenerating (revision === requestedRevision) -> excluded.
        id: POST_5_ID,
        projectId: PROJECT_1_ID,
        provider: "x",
        text: "Existing text waiting for visual remake.",
        scheduledAt: null,
        status: "DRAFT",
        revision: 5,
        updatedAt: new Date("2026-12-14T11:00:00.000Z"),
        media: [],
        planning: {
          id: "entry-5",
          title: "Visual remake in flight",
          format: "post",
          textAuthored: true,
          humanReview: {
            status: "regenerating",
            reviewerName: "Alexa",
            reviewedAt: "2026-12-14T11:00:00.000Z",
            requestedRevision: 5,
            requestedTarget: "visual",
          },
        },
        project: { name: "Acme Labs", websiteUrl: "https://acme.io" },
      },
      {
        // Regenerated copy settled (revision > requestedRevision && postWritten) -> re-enters queue!
        id: POST_6_ID,
        projectId: PROJECT_1_ID,
        provider: "linkedin",
        text: "Fresh copy rewritten by Cuso after Alexa's feedback.",
        scheduledAt: new Date("2026-12-16T10:00:00.000Z"),
        status: "SCHEDULED",
        revision: 6,
        updatedAt: new Date("2026-12-14T12:00:00.000Z"),
        media: [],
        planning: {
          id: "entry-6",
          title: "Regenerated post",
          format: "post",
          textAuthored: true,
          humanReview: {
            status: "regenerating",
            reviewerName: "Alexa",
            reviewedAt: "2026-12-14T11:00:00.000Z",
            requestedRevision: 5,
            requestedTarget: "copy",
          },
        },
        project: { name: "Acme Labs", websiteUrl: "https://acme.io" },
      },
      {
        id: POST_3_ID,
        projectId: PROJECT_2_ID,
        marketingStrategyId: STRATEGY_1_ID,
        provider: "instagram",
        text: "Second pending post",
        scheduledAt: null,
        status: "DRAFT",
        revision: 1,
        updatedAt: new Date("2026-12-14T11:30:00.000Z"),
        media: [
          {
            pathname: "drive/orgs/org-2/post-3.mp4",
            fileUrl: "https://cdn.example.com/post-3.mp4",
            name: "post-3.mp4",
            size: 120000,
            mimeType: "video/mp4",
            kind: "video",
          },
        ],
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

    expect(body.data.totalPending).toBe(3);
    expect(body.data.items.map((item) => item.id)).toEqual([
      POST_1_ID,
      POST_6_ID,
      POST_3_ID,
    ]);
    expect(body.data.items[0]).toMatchObject({
      id: POST_1_ID,
      businessName: "Acme Labs",
      provider: "linkedin",
      format: "image",
      pillar: "Founder lessons",
      media: [
        {
          url: "https://cdn.example.com/post-1.jpg",
          mimeType: "image/jpeg",
          kind: "image",
        },
      ],
    });
    expect(body.data.items[2]).toMatchObject({
      id: POST_3_ID,
      businessName: "beta.co",
      provider: "instagram",
      format: "reel",
    });
    expect(body.data.projects).toEqual([
      {
        projectId: PROJECT_1_ID,
        businessName: "Acme Labs",
        pendingCount: 2,
        dueSoonCount: 2,
      },
      {
        projectId: PROJECT_2_ID,
        businessName: "beta.co",
        pendingCount: 1,
        dueSoonCount: 0,
      },
    ]);
    // The remake in flight stays visible instead of vanishing.
    expect(
      (body.data as unknown as { remaking: { id: string }[] }).remaking.map(
        (remake) => remake.id,
      ),
    ).toEqual([POST_5_ID]);
  });

  it("keeps a regenerating partial carousel out of the queue and blocks both approvals", async () => {
    const partial = {
      id: POST_1_ID,
      projectId: PROJECT_1_ID,
      marketingStrategyId: STRATEGY_1_ID,
      project: { name: "Acme", websiteUrl: null },
      status: "DRAFT",
      provider: "linkedin",
      revision: 5,
      text: "Ready caption.",
      updatedAt: new Date("2026-12-15"),
      media: [
        {
          pathname: "drive/a.png",
          fileUrl: "https://blob.example/a.png",
          name: "a.png",
          size: 100,
          mimeType: "image/png",
          kind: "image",
        },
      ],
      planning: {
        id: "entry-1",
        title: "Carousel",
        format: "images",
        slides: ["a", "b", "c", "d"],
        humanReview: {
          status: "regenerating",
          reviewerName: "Alexa",
          reviewedAt: "2026-12-14",
          requestedTarget: "visual",
          requestedRevision: 4,
        },
      },
    };
    queueRows([partial]);
    socialPostFindUniqueMock.mockResolvedValue(partial);
    const app = buildApp();
    const queue = await app.request("/queue");
    expect(await queue.json()).toMatchObject({ data: { totalPending: 0 } });
    for (const action of ["approve", "rewrite"]) {
      const response = await app.request(`/${POST_1_ID}/${action}`, {
        method: "POST",
        ...(action === "rewrite"
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ text: "New caption." }),
            }
          : {}),
      });
      expect(response.status).toBe(409);
    }
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it("approves a post with optimistic revision check and preserves existing planning fields", async () => {
    socialPostFindUniqueMock.mockResolvedValue({
      id: POST_1_ID,
      provider: "linkedin",
      text: "Approved copy",
      marketingStrategyId: STRATEGY_1_ID,
      media: [],
      status: "SCHEDULED",
      revision: 4,
      planning: {
        id: "entry-1",
        title: "Keep me",
        format: "post",
        pillar: "Growth",
      },
    });
    socialPostUpdateManyMock.mockResolvedValue({ count: 1 });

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
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: POST_1_ID,
          revision: 4,
          status: { not: "CANCELED" },
        },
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

  it("returns 409 when approving a CANCELED post or hitting a concurrent revision mismatch", async () => {
    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      status: "CANCELED",
      revision: 2,
      planning: null,
    });
    const app = buildApp();
    const canceledRes = await app.request(`/${POST_1_ID}/approve`, {
      method: "POST",
    });
    expect(canceledRes.status).toBe(409);
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();

    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      status: "SCHEDULED",
      revision: 2,
      planning: null,
    });
    socialPostUpdateManyMock.mockResolvedValueOnce({ count: 0 });
    const raceRes = await app.request(`/${POST_1_ID}/approve`, {
      method: "POST",
    });
    expect(raceRes.status).toBe(409);
  });

  it("rewrites post copy, syncs strategy calendar draft with optimistic lock, and marks approved", async () => {
    const strategyUpdatedAt = new Date("2026-12-14T09:00:00.000Z");
    socialPostFindUniqueMock.mockResolvedValue({
      id: POST_1_ID,
      provider: "linkedin",
      text: "Old copy",
      status: "SCHEDULED",
      revision: 2,
      planning: { id: "entry-1", title: "Original", format: "post" },
      marketingStrategyId: STRATEGY_1_ID,
      media: [],
      socialConnection: null,
    });
    socialPostUpdateManyMock.mockResolvedValue({ count: 1 });
    marketingStrategyFindUniqueMock.mockResolvedValue({
      id: STRATEGY_1_ID,
      updatedAt: strategyUpdatedAt,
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
    marketingStrategyUpdateManyMock.mockResolvedValue({ count: 1 });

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
    expect(marketingStrategyUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: STRATEGY_1_ID, updatedAt: strategyUpdatedAt },
      }),
    );
  });

  it.each([
    ["rewrite", { text: "November's figures." }, "November's figures."],
    ["rewrite", { firstComment: "See the report." }, "Last month's figures."],
    ["approve", undefined, "Last month's figures."],
  ])(
    "stamps what a %s approved, so production keeps it",
    async (action, body, text) => {
      socialPostFindUniqueMock.mockResolvedValueOnce({
        id: POST_1_ID,
        provider: "linkedin",
        text: "Last month's figures.",
        firstComment: null,
        status: "SCHEDULED",
        revision: 2,
        planning: {
          id: "entry-1",
          title: "Volume",
          format: "image",
          imageTreatment: "card",
          headline: "Volume is not your quote",
          textAuthored: true,
        },
        marketingStrategyId: null,
        media: [],
        socialConnection: null,
      });
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });
      const res = await buildApp().request(`/${POST_1_ID}/${action}`, {
        method: "POST",
        ...(body
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      });
      expect(res.status).toBe(200);
      const { planning } = socialPostUpdateManyMock.mock.calls.at(-1)![0].data;
      expect(planning.reviewedVisualKey).toMatch(/^[a-f0-9]{10}$/);
      expect(planning.reviewedVisualKey).toBe(
        cmoReviewedVisualKey({ provider: "linkedin", text, planning }),
      );
    },
  );

  it("marks a post edited when the reviewer changed its words, and keeps the mark until it is regenerated", async () => {
    const post = (planning: Record<string, unknown>) => ({
      id: POST_1_ID,
      provider: "linkedin",
      text: "Old copy",
      firstComment: null,
      status: "SCHEDULED",
      revision: 2,
      planning: {
        id: "entry-1",
        title: "Original",
        format: "post",
        ...planning,
      },
      marketingStrategyId: null,
      media: [],
      socialConnection: null,
    });
    const app = buildApp();
    const rewrite = async (text: string, planning = {}) => {
      socialPostFindUniqueMock.mockResolvedValueOnce(post(planning));
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });
      const res = await app.request(`/${POST_1_ID}/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { humanReview: object } }).data
        .humanReview;
    };
    const approve = async (humanReview: Record<string, unknown>) => {
      socialPostFindUniqueMock.mockResolvedValueOnce(post({ humanReview }));
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });
      const res = await app.request(`/${POST_1_ID}/approve`, {
        method: "POST",
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { data: { humanReview: object } }).data
        .humanReview;
    };
    const reviewed = {
      reviewerName: "Alexa",
      reviewedAt: "2026-12-14T09:00:00.000Z",
    };

    expect(await rewrite("Sharper copy.")).toMatchObject({ edited: true });
    expect(await rewrite(" Old copy ")).not.toHaveProperty("edited");
    expect(
      await approve({ ...reviewed, status: "approved", edited: true }),
    ).toMatchObject({ edited: true });
    expect(
      await approve({ ...reviewed, status: "regenerating", edited: true }),
    ).not.toHaveProperty("edited");
  });

  it("enforces provider character limits on rewrite and rejects non-reviewable statuses with 409", async () => {
    const app = buildApp();

    // Standard X limit is 280 chars.
    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      provider: "x",
      status: "SCHEDULED",
      revision: 1,
      planning: null,
      marketingStrategyId: null,
      socialConnection: { subscriptionType: null },
    });
    const overLimitRes = await app.request(`/${POST_1_ID}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "a".repeat(281) }),
    });
    expect(overLimitRes.status).toBe(400);
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();

    // Non-reviewable status (FAILED) rejected with 409.
    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      provider: "linkedin",
      status: "FAILED",
      revision: 1,
      planning: null,
      marketingStrategyId: null,
      socialConnection: null,
    });
    const failedRes = await app.request(`/${POST_1_ID}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Updated copy" }),
    });
    expect(failedRes.status).toBe(409);
    expect(socialPostUpdateManyMock).not.toHaveBeenCalled();
  });

  it("gives the reviewer Core's own X count, where a bare domain is a 23-character link", async () => {
    // 269 raw characters; X counts cmo.xyz as a link, so 285.
    const text =
      "Your old price called. It’s in the AI draft.\n\nBefore you pay for an AI marketing tool, ask who checks the facts. If the answer is always you, you’ve hired a proofreader, not a marketer.\n\nJoin Cuso’s waitlist at cmo.xyz for a free strategy and sample posts once invited.";
    socialPostFindManyMock.mockResolvedValue([
      {
        id: POST_1_ID,
        projectId: PROJECT_1_ID,
        provider: "x",
        text,
        firstComment: null,
        scheduledAt: new Date("2026-12-15T10:00:00.000Z"),
        createdAt: new Date("2026-12-14T09:00:00.000Z"),
        status: "SCHEDULED",
        revision: 1,
        updatedAt: new Date("2026-12-14T10:00:00.000Z"),
        media: [],
        planning: { id: "entry-1", title: "First", format: "post" },
        project: { name: "CMO", websiteUrl: "https://cmo.xyz" },
        socialConnection: { subscriptionType: null },
      },
    ]);
    const app = buildApp();
    const queue = (await (await app.request("/queue")).json()) as {
      data: { items: { textLength: number; textLimit: number | null }[] };
    };
    expect(queue.data.items[0]).toMatchObject({
      textLength: 285,
      textLimit: 280,
    });

    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      provider: "x",
      status: "SCHEDULED",
      revision: 1,
      planning: null,
      marketingStrategyId: null,
      socialConnection: { subscriptionType: null },
    });
    const rewrite = await app.request(`/${POST_1_ID}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    expect(rewrite.status).toBe(400);
    expect(JSON.stringify(await rewrite.json())).toContain(
      "it is 285 as X counts them (each link counts 23",
    );
  });

  it("paginates pending queue items with cursor/nextCursor and exposes firstComment", async () => {
    const post1CreatedAt = new Date("2026-12-14T09:00:00.000Z");
    const post1ScheduledAt = new Date("2026-12-15T10:00:00.000Z");
    const post1Row = {
      id: POST_1_ID,
      projectId: PROJECT_1_ID,
      provider: "x",
      text: "First pending X post.",
      firstComment: "Read more at https://example.com/1",
      scheduledAt: post1ScheduledAt,
      createdAt: post1CreatedAt,
      status: "SCHEDULED",
      revision: 1,
      updatedAt: new Date("2026-12-14T10:00:00.000Z"),
      media: [],
      planning: { id: "entry-1", title: "First", format: "post" },
      project: { name: "Acme Labs", websiteUrl: "https://acme.io" },
    };
    const post3Row = {
      id: POST_3_ID,
      projectId: PROJECT_1_ID,
      provider: "linkedin",
      text: "Second pending LinkedIn post.",
      firstComment: null,
      scheduledAt: new Date("2026-12-16T10:00:00.000Z"),
      createdAt: new Date("2026-12-14T09:30:00.000Z"),
      status: "SCHEDULED",
      revision: 1,
      updatedAt: new Date("2026-12-14T10:00:00.000Z"),
      media: [],
      planning: { id: "entry-3", title: "Second", format: "post" },
      project: { name: "Acme Labs", websiteUrl: "https://acme.io" },
    };

    queueRows([post1Row, post3Row]);

    const app = buildApp();
    const page1Res = await app.request("/queue?limit=1");
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      data: {
        items: Array<{ id: string; firstComment: string | null }>;
        totalPending: number;
        nextCursor: string | null;
      };
    };
    expect(page1.data.totalPending).toBe(2);
    expect(page1.data.items).toEqual([
      expect.objectContaining({
        id: POST_1_ID,
        firstComment: "Read more at https://example.com/1",
      }),
    ]);
    expect(page1.data.nextCursor).toBe(POST_1_ID);

    const page2Res = await app.request(`/queue?limit=1&cursor=${POST_1_ID}`);
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      data: {
        items: Array<{ id: string; firstComment: string | null }>;
        totalPending: number;
        nextCursor: string | null;
      };
    };
    expect(page2.data.totalPending).toBe(2);
    expect(page2.data.items).toEqual([
      expect.objectContaining({
        id: POST_3_ID,
        firstComment: null,
      }),
    ]);
    expect(page2.data.nextCursor).toBeNull();

    const preCursorRow = {
      id: POST_2_ID,
      projectId: PROJECT_1_ID,
      provider: "x",
      text: "Earlier unapproved post before cursor.",
      firstComment: null,
      scheduledAt: new Date("2026-12-15T09:00:00.000Z"),
      createdAt: new Date("2026-12-14T08:00:00.000Z"),
      status: "SCHEDULED",
      revision: 1,
      updatedAt: new Date("2026-12-14T08:00:00.000Z"),
      media: [],
      planning: { id: "entry-0", title: "Earlier", format: "post" },
      project: { name: "Acme Labs", websiteUrl: "https://acme.io" },
    };

    // Case A: approved cursor post still returned in findMany (resolved via rowKeys, no findUnique).
    queueRows([
      preCursorRow,
      {
        ...post1Row,
        planning: {
          ...post1Row.planning,
          humanReview: {
            status: "approved",
            reviewerName: "Alexa",
            reviewedAt: "2026-12-14T11:00:00.000Z",
            note: null,
          },
        },
      },
      post3Row,
    ]);
    const rowKeysResumed = await app.request(
      `/queue?limit=1&cursor=${POST_1_ID}`,
    );
    expect(rowKeysResumed.status).toBe(200);
    expect(
      (await rowKeysResumed.json()) as {
        data: { items: Array<{ id: string }>; nextCursor: string | null };
      },
    ).toMatchObject({
      data: { items: [{ id: POST_3_ID }], nextCursor: null },
    });
    expect(socialPostFindUniqueMock).not.toHaveBeenCalled();

    // Case B: cursor post absent from findMany (resolved via findUnique fallback), still skipping pre-cursor row.
    queueRows([preCursorRow, post3Row]);
    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      status: "SCHEDULED",
      scheduledAt: post1ScheduledAt,
      createdAt: post1CreatedAt,
    });
    const resumedRes = await app.request(`/queue?limit=1&cursor=${POST_1_ID}`);
    expect(resumedRes.status).toBe(200);
    const resumed = (await resumedRes.json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null };
    };
    expect(resumed.data.items.map((item) => item.id)).toEqual([POST_3_ID]);
    expect(resumed.data.nextCursor).toBeNull();
  });

  it("lists scheduled and waiting posts ahead of more unmade drafts than any scan reads", async () => {
    const row = (id: string, status: string, scheduledAt: string) => ({
      id,
      projectId: PROJECT_1_ID,
      provider: "linkedin",
      text: `Written ${id}`,
      firstComment: null,
      scheduledAt: new Date(scheduledAt),
      createdAt: new Date("2026-12-01T09:00:00.000Z"),
      status,
      revision: 1,
      updatedAt: new Date("2026-12-01T09:00:00.000Z"),
      media: [],
      planning: { id: `entry-${id}`, title: id, format: "post" },
      project: { name: "Acme Labs", websiteUrl: null },
    });
    const drafts = Array.from({ length: 2100 }, (_, index) => ({
      ...row(randomUUID(), "DRAFT", "2026-12-23T10:00:00.000Z"),
      text: `Brief ${index}`,
      planning: {
        id: `d-${index}`,
        title: "Idea",
        brief: `Brief ${index}`,
        format: "post",
      },
    }));
    const writtenDraft = row(POST_4_ID, "DRAFT", "2026-12-24T10:00:00.000Z");
    queueRows([
      ...drafts,
      writtenDraft,
      row(POST_1_ID, "SCHEDULED", "2027-01-10T10:00:00.000Z"),
      row(POST_2_ID, "NEEDS_APPROVAL", "2027-01-12T10:00:00.000Z"),
      row(POST_3_ID, "SCHEDULED", "2027-01-17T10:00:00.000Z"),
    ]);

    const app = buildApp();
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await app.request(
        `/queue?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
      );
      const body = (await res.json()) as {
        data: { items: Array<{ id: string }>; nextCursor: string | null };
      };
      ids.push(...body.data.items.map((item) => item.id));
      cursor = body.data.nextCursor;
    } while (cursor);

    expect(ids).toEqual([POST_1_ID, POST_2_ID, POST_3_ID]);
    expect(socialPostFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] },
          OR: [
            { scheduledAt: null },
            { scheduledAt: { gte: expect.any(Date) } },
          ],
        }),
      }),
    );
  });

  it("supports updating or clearing firstComment and enforces provider comment and placeholder guards", async () => {
    const app = buildApp();

    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      provider: "x",
      text: "Existing X hook.",
      firstComment: "Old link",
      status: "SCHEDULED",
      revision: 3,
      planning: { id: "entry-1", title: "Hook", format: "post" },
      marketingStrategyId: null,
      media: [],
      socialConnection: { subscriptionType: null },
    });
    socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });

    const commentOnlyRes = await app.request(`/${POST_1_ID}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ firstComment: "Updated reply link" }),
    });
    expect(commentOnlyRes.status).toBe(200);
    expect(await commentOnlyRes.json()).toMatchObject({
      data: {
        id: POST_1_ID,
        text: "Existing X hook.",
        firstComment: "Updated reply link",
        revision: 4,
        humanReview: { status: "approved", reviewerName: "Alexa" },
      },
    });

    // Clearing firstComment with null and whitespace stores null.
    for (const clearValue of [null, "   "]) {
      socialPostFindUniqueMock.mockResolvedValueOnce({
        id: POST_1_ID,
        provider: "x",
        text: "Existing X hook.",
        firstComment: "Old link",
        status: "SCHEDULED",
        revision: 4,
        planning: { id: "entry-1", title: "Hook", format: "post" },
        marketingStrategyId: null,
        media: [],
        socialConnection: { subscriptionType: null },
      });
      socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });

      const clearRes = await app.request(`/${POST_1_ID}/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstComment: clearValue }),
      });
      expect(clearRes.status).toBe(200);
      expect(await clearRes.json()).toMatchObject({
        data: { id: POST_1_ID, firstComment: null },
      });
      expect(socialPostUpdateManyMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ firstComment: null }),
        }),
      );
    }

    // Standard X limit is 280 weighted chars; Instagram comment limit is 300 chars.
    for (const [provider, tooLong] of [
      ["x", 281],
      ["instagram", 301],
    ] as const) {
      socialPostFindUniqueMock.mockResolvedValueOnce({
        id: POST_1_ID,
        provider,
        text: "Existing written copy.",
        firstComment: null,
        status: "SCHEDULED",
        revision: 5,
        planning: null,
        marketingStrategyId: null,
        media: [],
        socialConnection: { subscriptionType: null },
      });
      const limitRes = await app.request(`/${POST_1_ID}/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstComment: "a".repeat(tooLong) }),
      });
      expect(limitRes.status).toBe(400);
    }

    // TikTok does not support first comments.
    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      provider: "tiktok",
      text: "TikTok post copy.",
      firstComment: null,
      status: "DRAFT",
      revision: 1,
      planning: null,
      marketingStrategyId: null,
      media: [],
      socialConnection: null,
    });
    const unsupportedRes = await app.request(`/${POST_1_ID}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ firstComment: "Unsupported comment" }),
    });
    expect(unsupportedRes.status).toBe(400);

    // Placeholder DRAFT copy cannot be approved via firstComment-only rewrite.
    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      provider: "x",
      text: "Same brief text",
      firstComment: null,
      status: "DRAFT",
      revision: 1,
      planning: {
        id: "entry-1",
        title: "Title",
        brief: "Same brief text",
        format: "post",
      },
      marketingStrategyId: null,
      media: [],
      socialConnection: { subscriptionType: null },
    });
    const placeholderRes = await app.request(`/${POST_1_ID}/rewrite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ firstComment: "Link in reply" }),
    });
    expect(placeholderRes.status).toBe(409);
  });

  it("triggers regeneration with note, target, requestedRevision and kicks scoped CMO production", async () => {
    const strategyUpdatedAt = new Date("2026-12-14T09:00:00.000Z");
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
    socialPostUpdateManyMock.mockResolvedValue({ count: 1 });
    marketingStrategyFindUniqueMock.mockResolvedValue({
      id: STRATEGY_1_ID,
      updatedAt: strategyUpdatedAt,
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
    marketingStrategyUpdateManyMock.mockResolvedValue({ count: 1 });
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
          requestedRevision?: number;
          requestedTarget?: string;
        };
      };
    };
    expect(body.data.humanReview).toMatchObject({
      status: "regenerating",
      reviewerName: "Alexa",
      note: "Make the hook punchier and brighten the visual",
      requestedRevision: 5,
      requestedTarget: "both",
    });
    expect(socialPostUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: POST_1_ID,
          revision: 4,
          status: { in: ["SCHEDULED", "NEEDS_APPROVAL", "DRAFT"] },
        },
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
              requestedRevision: 5,
              requestedTarget: "both",
            }),
          }),
        }),
      }),
    );
    expect(startCmoProductionMock).toHaveBeenCalledWith(BOT_1_ID, {
      onlyForEntryIds: [POST_1_ID, "entry-1"],
    });
  });

  it("keeps a held video held when only its words are made again, and lets a new video clear it", async () => {
    const flagged = {
      status: "flagged",
      reviewerName: "Studio review",
      reviewedAt: "2026-12-20T00:00:00.000Z",
      findings: ["Frozen presenter"],
    };
    const held = {
      id: POST_1_ID,
      projectId: PROJECT_1_ID,
      status: "DRAFT",
      revision: 4,
      planning: { title: "Reel", format: "reel", humanReview: flagged },
      marketingStrategyId: null,
    };
    socialPostFindUniqueMock.mockResolvedValue(held);
    socialPostUpdateManyMock.mockResolvedValue({ count: 1 });
    sokoBotFindFirstMock.mockResolvedValue({ id: BOT_1_ID });
    startCmoProductionMock.mockResolvedValue(undefined);
    const app = buildApp();
    const regenerate = (target: string) =>
      app.request(`/${POST_1_ID}/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
    const reviewWritten = () =>
      (
        socialPostUpdateManyMock.mock.lastCall?.[0] as {
          data: { planning: { humanReview: Record<string, unknown> } };
        }
      ).data.planning.humanReview;

    expect((await regenerate("copy")).status).toBe(200);
    expect(reviewWritten()).toMatchObject({
      status: "regenerating",
      findings: ["Frozen presenter"],
    });
    expect((await regenerate("visual")).status).toBe(200);
    expect(reviewWritten()).not.toHaveProperty("findings");
  });

  it("rejects regeneration on non-reviewable statuses or concurrent strategy update with 409", async () => {
    const app = buildApp();

    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      projectId: PROJECT_1_ID,
      status: "CANCELED",
      revision: 2,
      planning: null,
      marketingStrategyId: null,
    });
    const canceledRes = await app.request(`/${POST_1_ID}/regenerate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "copy" }),
    });
    expect(canceledRes.status).toBe(409);

    socialPostFindUniqueMock.mockResolvedValueOnce({
      id: POST_1_ID,
      projectId: PROJECT_1_ID,
      status: "SCHEDULED",
      revision: 2,
      planning: { id: "entry-1", title: "Original", format: "post" },
      marketingStrategyId: STRATEGY_1_ID,
    });
    socialPostUpdateManyMock.mockResolvedValueOnce({ count: 1 });
    marketingStrategyFindUniqueMock.mockResolvedValueOnce({
      id: STRATEGY_1_ID,
      updatedAt: new Date("2026-12-14T09:00:00.000Z"),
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
    marketingStrategyUpdateManyMock.mockResolvedValueOnce({ count: 0 });
    const strategyRaceRes = await app.request(`/${POST_1_ID}/regenerate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "copy" }),
    });
    expect(strategyRaceRes.status).toBe(409);
    expect(startCmoProductionMock).not.toHaveBeenCalled();
  });

  it("returns 404 when approving an unknown post", async () => {
    socialPostFindUniqueMock.mockResolvedValue(null);
    const app = buildApp();
    const res = await app.request(`/${POST_1_ID}/approve`, { method: "POST" });
    expect(res.status).toBe(404);
  });
});
