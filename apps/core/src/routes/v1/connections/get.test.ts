import { Hono } from "hono";
import type { RequestIdVariables } from "hono/request-id";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface BotFixture {
  id: string;
  userId: string | null;
  projectId: string | null;
  workspaceId: string;
  name: string | null;
  avatarImageUrl: string | null;
  avatarSeed: string | null;
  archivedAt: Date | null;
  deletedAt: Date | null;
}

const mocks = vi.hoisted(() => ({
  sokoBotFindFirst: vi.fn(),
  sokoBotFindMany: vi.fn(),
  sokoBotIntegrationFindMany: vi.fn(),
  seoFindMany: vi.fn(),
  socialFindMany: vi.fn(),
  adFindMany: vi.fn(),
  userFindMany: vi.fn(),
  managesCompany: vi.fn(),
  getComposio: vi.fn(),
  listCatalog: vi.fn(),
  readGoogleIdentity: vi.fn(),
}));

const USER_ID = "user_1";
const WORKSPACE_ID = "01960001-0001-7001-8001-000000000010";
const OTHER_WORKSPACE_ID = "01960001-0001-7001-8001-000000000020";
const PERSONAL_BOT_ID = "01960001-0001-7001-8001-000000000099";
const PROJECT_BOT_ID = "01960001-0001-7001-8001-000000000088";
const PROJECT_ID = "01960001-0001-7001-8001-000000000077";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/middleware/coworker-context", () => ({
  coworkerContextMiddleware: async (_c: unknown, next: () => Promise<void>) =>
    await next(),
}));

vi.mock("@/middleware/organization", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/middleware/organization")>();
  return {
    ...actual,
    organizationContextMiddleware: async (
      _c: unknown,
      next: () => Promise<void>,
    ) => await next(),
  };
});

vi.mock("@/middleware/workspace", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/middleware/workspace")>();
  return {
    ...actual,
    workspaceMiddleware: () => async (_c: unknown, next: () => Promise<void>) =>
      await next(),
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    sokoBot: {
      findFirst: mocks.sokoBotFindFirst,
      findMany: mocks.sokoBotFindMany,
    },
    sokoBotIntegration: {
      findMany: mocks.sokoBotIntegrationFindMany,
    },
    seoConnection: { findMany: mocks.seoFindMany },
    projectSocialConnection: { findMany: mocks.socialFindMany },
    projectAdConnection: { findMany: mocks.adFindMany },
    user: { findMany: mocks.userFindMany },
  },
}));

vi.mock("@/services/company.service", () => ({
  managesCompany: mocks.managesCompany,
}));

vi.mock("@/clients/composio.client", () => ({
  getComposio: mocks.getComposio,
}));

vi.mock("@/services/soko-bot-integrations.service", () => ({
  listSokoBotIntegrationCatalog: mocks.listCatalog,
}));

vi.mock("@/lib/seo/google-account-identity", () => ({
  readGoogleAccountIdentity: mocks.readGoogleIdentity,
}));

import { errorHandler } from "@/helpers/error-handler";
import type { EnvVariables } from "@/lib/hono";

import connectionsRouter from "./index";

function createTestApp(
  workspaceContext: {
    workspaceId: string;
    userId: string | null;
    organizationId: string | null;
  } | null = {
    workspaceId: WORKSPACE_ID,
    userId: null,
    organizationId: "org_1",
  },
) {
  const app = new Hono<EnvVariables & { Variables: RequestIdVariables }>();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("requestId", "req-test");
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: USER_ID,
      organizationId: workspaceContext?.organizationId ?? null,
      role: "user",
    });
    c.set("workspaceContext", workspaceContext);
    await next();
  });
  app.route("/", connectionsRouter);
  return app;
}

function matchBot(row: BotFixture, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(
    ([key, value]) => row[key as keyof BotFixture] === value,
  );
}

describe("GET /connections", () => {
  let bots: BotFixture[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    bots = [];
    mocks.sokoBotFindFirst.mockImplementation(
      async (args: { where: Record<string, unknown> }) =>
        bots.find((row) => matchBot(row, args.where)) ?? null,
    );
    mocks.sokoBotFindMany.mockImplementation(
      async (args: { where: Record<string, unknown> }) =>
        bots.filter((row) => matchBot(row, args.where)),
    );
    mocks.sokoBotIntegrationFindMany.mockResolvedValue([]);
    mocks.managesCompany.mockResolvedValue(false);
    mocks.getComposio.mockResolvedValue({});
    mocks.readGoogleIdentity.mockResolvedValue({ email: "me@acme.com" });
    mocks.userFindMany.mockResolvedValue([]);
    mocks.listCatalog.mockResolvedValue({
      entries: [
        {
          provider: "notion",
          name: "Notion",
          description: "Pages",
          logoUrl: "https://logo/notion.png",
          kinds: [],
          categories: ["Productivity & Project Management"],
        },
      ],
      hidden: [],
    });
    mocks.seoFindMany.mockResolvedValue([
      {
        id: "seo-1",
        provider: "search_console",
        userId: USER_ID,
        status: "ACTIVE",
        composioAccountId: "ca-seo",
        accountEmail: "owner@acme.com",
        accountPictureUrl: null,
        connectedAt: null,
      },
    ]);
    mocks.socialFindMany.mockResolvedValue([
      {
        id: "soc-1",
        provider: "x",
        status: "active",
        connectedAt: null,
        connectorUserId: `sokosumi:user:${USER_ID}`,
        externalAccountId: "ext-1",
        externalHandle: "acme",
        displayName: "Acme",
        avatarUrl: null,
        project: { id: PROJECT_ID, name: "Launch" },
      },
    ]);
    mocks.adFindMany.mockResolvedValue([]);
  });

  it.each<{ label: string; rows: BotFixture[] }>([
    {
      label: "the user has no personal Soko Bot in this workspace",
      rows: [
        {
          id: PROJECT_BOT_ID,
          userId: null,
          projectId: PROJECT_ID,
          workspaceId: WORKSPACE_ID,
          name: "Launcher",
          avatarImageUrl: null,
          avatarSeed: null,
          archivedAt: null,
          deletedAt: null,
        },
      ],
    },
    {
      label: "the user's personal Soko Bot lives only in another workspace",
      rows: [
        {
          id: PERSONAL_BOT_ID,
          userId: USER_ID,
          projectId: null,
          workspaceId: OTHER_WORKSPACE_ID,
          name: "Other WS Bot",
          avatarImageUrl: null,
          avatarSeed: null,
          archivedAt: null,
          deletedAt: null,
        },
      ],
    },
    {
      label: "the user's personal Soko Bot was archived or deleted",
      rows: [
        {
          id: PERSONAL_BOT_ID,
          userId: USER_ID,
          projectId: null,
          workspaceId: WORKSPACE_ID,
          name: null,
          avatarImageUrl: null,
          avatarSeed: null,
          archivedAt: new Date("2026-12-04T00:00:00.000Z"),
          deletedAt: new Date("2026-12-04T00:00:00.000Z"),
        },
      ],
    },
  ])("returns 200 with other connections when $label", async ({ rows }) => {
    bots = rows;
    const app = createTestApp();

    const response = await app.request("/");

    expect(response.status).toBe(200);
    expect(mocks.sokoBotIntegrationFindMany).not.toHaveBeenCalled();

    const body = (await response.json()) as {
      data: {
        configured: boolean;
        connections: Array<{
          provider: string;
          source: string;
          status: string;
          accountLabel: string | null;
        }>;
      };
    };
    expect(body.data.configured).toBe(true);
    expect(
      body.data.connections.find(
        (c) => c.provider === "x" && c.source === "social",
      ),
    ).toMatchObject({ status: "connected", accountLabel: "@acme" });
    expect(
      body.data.connections.find((c) => c.provider === "search_console"),
    ).toMatchObject({ status: "connected", accountLabel: "owner@acme.com" });
    expect(
      body.data.connections.find((c) => c.provider === "gmail"),
    ).toMatchObject({ status: "not_connected" });
    expect(
      body.data.connections.find((c) => c.provider === "notion"),
    ).toMatchObject({ status: "not_connected" });
  });

  it("returns the personal bot's connected integrations when a live bot exists in this workspace", async () => {
    bots = [
      {
        id: PERSONAL_BOT_ID,
        userId: USER_ID,
        projectId: null,
        workspaceId: WORKSPACE_ID,
        name: "My Bot",
        avatarImageUrl: null,
        avatarSeed: null,
        archivedAt: null,
        deletedAt: null,
      },
    ];
    mocks.sokoBotIntegrationFindMany.mockResolvedValue([
      {
        id: "int-1",
        composioAccountId: "ca-1",
        provider: "gmail",
        name: "Gmail",
        logoUrl: null,
        status: "ACTIVE",
        connectedAt: null,
        lastIngestAt: null,
        lastError: null,
      },
    ]);
    const app = createTestApp();

    const response = await app.request("/");

    expect(response.status).toBe(200);
    expect(mocks.sokoBotIntegrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sokoBotId: PERSONAL_BOT_ID } }),
    );
    const body = (await response.json()) as {
      data: {
        connections: Array<{
          provider: string;
          status: string;
          accountLabel: string | null;
        }>;
      };
    };
    expect(
      body.data.connections.find((c) => c.provider === "gmail"),
    ).toMatchObject({ status: "connected", accountLabel: "me@acme.com" });
  });

  it("still rejects requests without a workspace context", async () => {
    const app = createTestApp(null);

    const response = await app.request("/");

    expect(response.status).toBe(403);
    expect(mocks.sokoBotFindFirst).not.toHaveBeenCalled();
  });
});
