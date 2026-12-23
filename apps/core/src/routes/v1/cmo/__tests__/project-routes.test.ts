import { beforeEach, describe, expect, it, vi } from "vitest";

import { OpenAPIHonoWithAuth } from "@/lib/hono";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

/**
 * Two businesses the caller markets, each with its own Cuso, plus one they do
 * not belong to and a Project of theirs without a Cuso. org-1 is preferred.
 */
const world = vi.hoisted(() => {
  const projects: Record<string, { organizationId: string | null }> = {
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000001": { organizationId: "org-1" },
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000002": { organizationId: "org-2" },
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000003": { organizationId: "org-3" },
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000004": { organizationId: "org-1" },
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000005": { organizationId: null },
  };
  const bots: Record<string, string> = {
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000001": "bot-1",
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000002": "bot-2",
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000003": "bot-3",
    "aaaaaaaa-aaaa-4aaa-8aaa-000000000005": "bot-5",
  };
  return { projects, bots, memberships: new Set<string>() };
});

function botRow(projectId: string) {
  const project = world.projects[projectId];
  const id = world.bots[projectId];
  if (!project || !id) return null;
  return {
    id,
    createdAt: new Date("2026-10-01T09:00:00Z"),
    project: {
      id: projectId,
      workspaceId: `ws-${project.organizationId}`,
      websiteUrl: `https://${projectId}.example`,
      workspace: { organizationId: project.organizationId },
      brandBrain: null,
    },
  };
}

const retry = vi.hoisted(() => ({
  member: vi.fn(),
  post: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/services/cmo-billing.service", async (load) => ({
  ...(await load<typeof import("@/services/cmo-billing.service")>()),
  isCmoSubscribed: async () => true,
}));
vi.mock("../helpers", async (load) => {
  const actual = await load<typeof import("../helpers")>();
  return { ...actual, requireOverview: vi.fn(actual.requireOverview) };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: retry.member,
    $transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({
        $queryRaw: async () => [{ id: OTHER }],
        project: { findFirst: async () => ({ id: OTHER }) },
        socialPost: { findFirst: retry.post, updateMany: retry.update },
      }),
    socialPost: { updateMany: retry.update },
    user: {
      findUnique: async () => ({ preferredOrganizationId: "org-1" }),
    },
    project: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const project = world.projects[where.id];
        return project
          ? {
              id: where.id,
              workspaceId: `ws-${project.organizationId}`,
              workspace: {
                userId: project.organizationId ? null : "user-1",
                organizationId: project.organizationId,
              },
            }
          : null;
      },
    },
    member: {
      findFirst: async ({
        where,
      }: {
        where: { userId: string; organizationId: string };
      }) =>
        world.memberships.has(`${where.userId}:${where.organizationId}`)
          ? { id: "member" }
          : null,
    },
    sokoBot: {
      findFirst: async ({
        where,
      }: {
        where: {
          projectId?: string;
          project?: {
            workspace: {
              organization: { members: { some: { userId: string } } };
            };
          };
        };
      }) => {
        const row = where.projectId ? botRow(where.projectId) : null;
        const userId =
          where.project?.workspace.organization.members.some.userId;
        if (!row || !userId) return row;
        const { organizationId } = row.project.workspace;
        return organizationId &&
          world.memberships.has(`${userId}:${organizationId}`)
          ? row
          : null;
      },
      // The Cusos of every organization the caller belongs to, newest first.
      findMany: async () =>
        Object.keys(world.bots)
          .map(botRow)
          .filter(
            (row) =>
              row &&
              world.memberships.has(
                `user-1:${row.project.workspace.organizationId}`,
              ),
          ),
    },
    marketingStrategy: {
      findFirst: async ({ where }: { where: { projectId: string } }) => ({
        id: `strategy-of-${where.projectId}`,
      }),
    },
  },
}));

vi.mock(
  "@/services/marketing-strategy-files.service",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/services/marketing-strategy-files.service")
      >();
    return {
      ...actual,
      readMarketingPieceText: async (
        version: { id: string },
        entryId: string,
      ) => `${entryId} of ${version.id}`,
    };
  },
);

import { requireOverview } from "../helpers";
import cmoRouter from "../index";

const OTHER = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const STRANGER = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";
const NO_CUSO = "aaaaaaaa-aaaa-4aaa-8aaa-000000000004";
const PERSONAL = "aaaaaaaa-aaaa-4aaa-8aaa-000000000005";
const UNKNOWN = "aaaaaaaa-aaaa-4aaa-8aaa-000000000009";

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role: "user",
      authenticationMethod: "oauth",
      oauthClientId: "cmo-oauth-client",
      firstPartyClient: true,
    });
    return await next();
  });
  app.route("/", cmoRouter);
  return app;
}

async function readPiece(path: string) {
  const response = await createApp().request(path);
  const body = await response.text();
  return {
    status: response.status,
    body: response.ok ? JSON.parse(body) : body,
  };
}

describe("CMO routes naming a Cuso by his Project", () => {
  beforeEach(() => {
    retry.member.mockResolvedValue([]);
    retry.update.mockResolvedValue({ count: 1 });
    world.memberships.clear();
    world.memberships.add("user-1:org-1");
    world.memberships.add("user-1:org-2");
  });

  it("reaches the named Project's Cuso, not the preferred organization's", async () => {
    const { status, body } = await readPiece(
      `/projects/${OTHER}/calendar/article/text`,
    );
    expect(status).toBe(200);
    expect(body.data.text).toBe(`article of strategy-of-${OTHER}`);
  });

  it("answers 404 for a Project of an organization the caller is not in", async () => {
    const { status } = await readPiece(
      `/projects/${STRANGER}/calendar/article/text`,
    );
    expect(status).toBe(404);
  });

  it("answers 404 once the caller left the Project's organization", async () => {
    world.memberships.delete("user-1:org-2");
    const { status } = await readPiece(
      `/projects/${OTHER}/calendar/article/text`,
    );
    expect(status).toBe(404);
  });

  it("answers a Project the caller may not see like one that does not exist", async () => {
    const stranger = await readPiece(
      `/projects/${STRANGER}/calendar/article/text`,
    );
    const unknown = await readPiece(
      `/projects/${UNKNOWN}/calendar/article/text`,
    );
    expect(stranger).toEqual(unknown);
  });

  it("answers 404 for a Project without a Cuso", async () => {
    const { status } = await readPiece(
      `/projects/${NO_CUSO}/calendar/article/text`,
    );
    expect(status).toBe(404);
  });

  it("answers 404 for a personal Project even when it has a matching bot", async () => {
    const { status } = await readPiece(
      `/projects/${PERSONAL}/calendar/article/text`,
    );
    expect(status).toBe(404);
  });

  const ID = "aaaaaaaa-aaaa-4aaa-8aaa-0000000000ff";
  const RETURN_URL = { returnUrl: "https://cmo.xyz/back" };
  const retryPath = `/calendar/${ID}/retry-first-comment`;
  function retryReply(projectId: string) {
    return createApp().request(`/projects/${projectId}${retryPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 0 }),
    });
  }

  it("answers 404 when the member's Project has no Cuso", async () => {
    const response = await retryReply(NO_CUSO);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Cuso is not hired yet");
    expect(retry.post).not.toHaveBeenCalled();
  });

  const membership = {
    projectId: OTHER,
    projectWorkspaceId: "ws-org-2",
    websiteUrl: "https://example.com",
  };

  it("answers 403 before reading the post for a regular member", async () => {
    retry.member.mockResolvedValueOnce([
      { ...membership, memberRole: "member" },
    ]);
    const response = await retryReply(OTHER);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe(
      "Only an owner or admin can retry a public comment.",
    );
    expect(retry.post).not.toHaveBeenCalled();
    expect(retry.update).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin"])(
    "allows the %s to retry a failed first comment",
    async (memberRole) => {
      retry.member.mockResolvedValueOnce([{ ...membership, memberRole }]);
      retry.post.mockResolvedValueOnce({
        id: ID,
        projectId: OTHER,
        provider: "x",
        project: { workspace: { organization: null } },
        firstComment: "https://example.com/offer",
        publishedExternalId: "parent",
        threadParts: [],
        socialConnection: {
          id: "account",
          provider: "x",
          status: "active",
          composioConnectedAccountId: "eval:route",
          externalAccountId: "account",
        },
      });
      vi.mocked(requireOverview, { partial: true }).mockResolvedValueOnce({
        projectId: OTHER,
      });

      const response = await retryReply(OTHER);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { projectId: OTHER },
      });
      expect(retry.post).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: ID,
            projectId: OTHER,
            revision: 0,
            firstCommentStatus: "failed",
          }),
        }),
      );
      expect(retry.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ firstCommentStatus: "sent" }),
        }),
      );
    },
  );

  // Every CMO route that acts on a Cuso, after `/projects/{projectId}`.
  it.each([
    ["GET", "", undefined],
    ["POST", "/onboarding/retry", undefined],
    ["POST", "/start-over", undefined],
    ["POST", "/strategy", {}],
    ["POST", "/channels/linkedin/mode", { mode: "review" }],
    ["POST", "/channels/x/mode", { mode: "auto" }],
    ["POST", "/channels/instagram/mode", { mode: "review-week" }],
    ["POST", "/strategy/ads", { monthly: 100, currency: "usd" }],
    ["POST", "/strategy/answers/apply", undefined],
    ["POST", "/calendar/article/pause", undefined],
    ["POST", retryPath, { revision: 0 }],
    ["GET", "/calendar/article/text", undefined],
    ["POST", `/updates/${ID}/revert`, undefined],
    ["POST", "/measurement/google_analytics/connect", RETURN_URL],
    ["POST", "/measurement/google_analytics/finalize", undefined],
    ["POST", "/seo/google-access", { access: "both" }],
    ["POST", "/ads/meta_ads/connect", RETURN_URL],
    ["POST", "/top-up", RETURN_URL],
    ["POST", "/ads/finalize", { connectionId: "c", sessionUri: null }],
    ["GET", `/ads/connections/${ID}/choices`, undefined],
    ["POST", "/ads/accounts", { adConnectionId: ID, externalAccountId: "1" }],
    ["GET", "/ads/campaigns", undefined],
    ["GET", "/ads/tuning", undefined],
    ["POST", "/ads/tuning", { reviewId: ID, index: 0, decision: "apply" }],
    ["GET", "/ads/meta?entryId=article", undefined],
    [
      "POST",
      "/ads/meta",
      {
        entryId: "article",
        pageId: "123",
        revision: "a".repeat(64),
        dailyBudget: 5,
      },
    ],
    ["POST", "/ads/launch", { entryId: "article" }],
    [
      "POST",
      "/ads/campaigns/status",
      { accountId: ID, campaignId: "1", status: "PAUSED" },
    ],
  ])(
    "%s %s answers 404 for a stranger's Project",
    async (method, path, body) => {
      const response = await createApp().request(
        `/projects/${STRANGER}${path}`,
        {
          method,
          ...(body
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }
            : {}),
        },
      );
      expect(response.status).toBe(404);
      // The access check refused it, not a route that does not exist.
      expect(await response.text()).toBe("Project not found");
    },
  );

  // A CMO page loaded before the split still sends the Meta currency: saying
  // no beats storing the same number as US dollars.
  it("refuses a managed ad budget in another currency", async () => {
    const response = await createApp().request(
      `/projects/${STRANGER}/strategy/ads`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ monthly: 100, currency: "EUR" }),
      },
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).not.toBe(404);
    expect(await response.text()).toContain("US dollars");
  });
});
