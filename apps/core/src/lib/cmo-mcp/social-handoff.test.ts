import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_SOCIAL_PROVIDERS } from "@/config/social-providers";

/**
 * End-to-end offline social provider handoff tests for CMO MCP (Codex #9 / Neon #1).
 *
 * Exercises REAL `createZernioIntent`, REAL `completeComposioCallback`, and REAL
 * `finalizeProjectSocialConnection` against an in-memory intent/connection store
 * and offline provider API fixtures (ZERO mocking of `finalizeProjectSocialConnection`
 * or `createZernioIntent`).
 */

interface IntentRow {
  id: string;
  projectId: string;
  workspaceId: string;
  initiatingUserId: string;
  provider: string;
  action: "connect" | "reconnect" | "replace";
  socialConnectionId: string | null;
  connectionId: string;
  authConfigId: string;
  zernioConnectionId?: string;
  expiresAt: Date;
  callbackRedeemedAt: Date | null;
}

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const ORG_ID = "org-1";
const USER_ID = "user-cmo-1";
const ZERNIO_PROFILE_ID = "507f1f77bcf86cd799439011";
const ZERNIO_ACCOUNT_ID = "507f1f77bcf86cd799439022";

const h = vi.hoisted(() => ({
  intents: [] as IntentRow[],
  connections: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  completeComposioAuth: vi.fn(),
  getComposioConnectedAccount: vi.fn(),
  getConnectedSocialIdentity: vi.fn(),
  zernioRequest: vi.fn(),
  scheduleSocialAccountRefresh: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => {
  const tx = {
    $queryRaw: async () => [{ id: PROJECT_ID }],
    projectSocialConnectionIntent: {
      findFirst: async () => null,
      findUnique: async ({
        where,
      }: {
        where: { connectionId?: string; id?: string };
      }) => {
        const intent =
          h.intents.find(
            (row) =>
              (where.connectionId && row.connectionId === where.connectionId) ||
              (where.id && row.id === where.id),
          ) ?? null;
        if (!intent) return null;
        return {
          ...intent,
          project: {
            id: PROJECT_ID,
            closingAt: null,
            closedAt: null,
            workspace: {
              id: WORKSPACE_ID,
              organizationId: ORG_ID,
              organization: { slug: "acme" },
            },
          },
        };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<IntentRow>;
      }) => {
        let count = 0;
        for (const row of h.intents) {
          if (where.id && row.id !== where.id) continue;
          if (where.connectionId && row.connectionId !== where.connectionId)
            continue;
          if (
            where.initiatingUserId &&
            row.initiatingUserId !== where.initiatingUserId
          )
            continue;
          if (where.provider && row.provider !== where.provider) continue;
          if (where.authConfigId && row.authConfigId !== where.authConfigId)
            continue;
          if (
            where.callbackRedeemedAt === null &&
            row.callbackRedeemedAt !== null
          )
            continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
      delete: async ({ where }: { where: { connectionId: string } }) => {
        const idx = h.intents.findIndex(
          (row) => row.connectionId === where.connectionId,
        );
        if (idx === -1) throw new Error("Intent not found");
        const [removed] = h.intents.splice(idx, 1);
        return removed;
      },
    },
    projectSocialConnection: {
      findFirst: async () => null,
      findMany: async () => [],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const created = {
          id: `conn-${h.connections.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          disconnectedAt: null,
          ...data,
        };
        h.connections.push(created);
        return created;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const existing = h.connections.find((row) => row.id === where.id);
        if (existing) Object.assign(existing, data);
        return existing;
      },
    },
    projectSocialConnectionAudit: {
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const audit = { id: `audit-${h.audits.length + 1}`, ...data };
        h.audits.push(audit);
        return audit;
      },
    },
    socialPost: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
    },
    project: {
      findFirst: async () => ({
        id: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        closingAt: null,
        closedAt: null,
        workspace: {
          id: WORKSPACE_ID,
          organizationId: ORG_ID,
          organization: { slug: "acme" },
        },
      }),
      // A connect ends posting by hand; this Project never posted by hand.
      updateMany: async () => ({ count: 0 }),
    },
    member: {
      findFirst: async () => ({ id: "member-1", role: "owner" }),
    },
    sokoBot: {
      findFirst: async () => null,
    },
  };
  return {
    default: {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    },
  };
});

vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => new Date(),
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  requireCuso: async () => ({
    projectId: PROJECT_ID,
    workspaceId: WORKSPACE_ID,
    businessName: "acme.io",
    sokoBotId: "33333333-3333-4333-8333-333333333333",
  }),
  startCmoProductionForProject: vi.fn(),
}));
vi.mock("@/helpers/calendar-locks", () => ({
  lockCalendarScope: async () => true,
}));
vi.mock("@/clients/composio.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/composio.client")>();
  return {
    ...actual,
    completeComposioAuth: h.completeComposioAuth,
    getComposioConnectedAccount: h.getComposioConnectedAccount,
    getConnectedSocialIdentity: h.getConnectedSocialIdentity,
    revokeComposioConnectedAccount: vi.fn(),
  };
});
vi.mock("@/clients/zernio.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/zernio.client")>();
  return {
    ...actual,
    zernioRequest: h.zernioRequest,
  };
});
vi.mock("@/services/social-account-sync", () => ({
  scheduleSocialAccountRefresh: h.scheduleSocialAccountRefresh,
}));
vi.mock("@/services/social-posts.service", () => ({
  syncSocialPostConnectionsAfterConnect: vi.fn(),
}));

import { createZernioIntent } from "@/services/zernio-tiktok-connection.service";

import {
  createCmoMcpCallbacksRouter,
  signCmoSocialCallbackState,
} from "./callbacks";

describe("Real Composio and Zernio social OAuth handoffs via CMO MCP callbacks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.intents.length = 0;
    h.connections.length = 0;
    h.audits.length = 0;
    h.scheduleSocialAccountRefresh.mockResolvedValue(undefined);
  });

  it.each(["x", "instagram", "facebook", "youtube"] as const)(
    "redeems and finalizes the Composio %s callback",
    async (provider) => {
      const { name, toolkitSlug } = PROJECT_SOCIAL_PROVIDERS[provider];
      const accountId = `ca_${provider}_live_1`;
      const authConfigId = `ac_${toolkitSlug}_1`;
      h.intents.push({
        id: `intent-${provider}-1`,
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        initiatingUserId: USER_ID,
        provider,
        action: "connect",
        socialConnectionId: null,
        connectionId: accountId,
        authConfigId,
        expiresAt: new Date(Date.now() + 10 * 60_000),
        callbackRedeemedAt: null,
      });
      h.completeComposioAuth.mockResolvedValue({
        connectedAccountId: accountId,
        toolkitSlug,
      });
      h.getComposioConnectedAccount.mockResolvedValue({
        id: accountId,
        toolkitSlug,
        authConfigId,
        connectorUserId: `sokosumi:user:${USER_ID}`,
        status: "ACTIVE",
      });
      h.getConnectedSocialIdentity.mockResolvedValue({
        id: `${provider}-12345`,
        handle: "acmehq",
        displayName: "Acme HQ",
        avatarUrl: null,
        subscriptionType: null,
      });

      const state = signCmoSocialCallbackState({
        userId: USER_ID,
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        provider,
      });
      const app = createCmoMcpCallbacksRouter();

      const response = await app.request(
        `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connectedAccountId=${accountId}&session_uri=one-use-session-uri`,
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain(`${name} connected`);
      expect(html).not.toMatch(/sokosumi/i);
      // Real completeComposioCallback redeemed the intent, then real
      // finalizeProjectSocialConnection verified callbackRedeemedAt, deleted the intent,
      // and persisted the active connection + audit row!
      expect(h.intents).toHaveLength(0);
      expect(h.connections).toHaveLength(1);
      expect(h.connections[0]).toMatchObject({
        projectId: PROJECT_ID,
        provider,
        composioConnectedAccountId: accountId,
        externalHandle: "acmehq",
        status: "active",
      });
      expect(h.zernioRequest).not.toHaveBeenCalled();
      expect(h.audits).toHaveLength(1);
    },
  );

  it.each([
    "&connectionId=conn_live_1&connection_status=awaiting_selection",
    "&connection_status=awaiting_selection",
    "",
  ])(
    "completes LinkedIn Page choice through the signed callback with %s",
    async (query) => {
      h.zernioRequest.mockImplementation(
        async (path: string, init?: { method?: string }) => {
          if (path === "/profiles" && init?.method === "POST") {
            return { id: ZERNIO_PROFILE_ID };
          }
          const pending = {
            id: "conn_live_1",
            platform: "linkedin",
            profileId: ZERNIO_PROFILE_ID,
            status: "awaiting_selection",
            accountIds: [],
            options: [
              {
                id: "founder",
                name: "Founder",
                kind: "member",
                detail: null,
              },
              {
                id: "101",
                name: "Acme Corp",
                kind: "organization",
                detail: "acme-corp",
              },
              {
                id: "202",
                name: "Acme Labs",
                kind: "organization",
                detail: "acme-labs",
              },
            ],
          };
          if (path === "/connections/conn_live_1") return pending;
          if (path === "/connections/conn_live_1/complete") {
            return {
              ...pending,
              status: "connected",
              accountIds: [ZERNIO_ACCOUNT_ID],
              options: null,
            };
          }
          if (path === `/accounts/${ZERNIO_ACCOUNT_ID}`) {
            return {
              id: ZERNIO_ACCOUNT_ID,
              platform: "linkedin",
              profileId: ZERNIO_PROFILE_ID,
              status: "connected",
              platformUserId: "101",
              username: "acme-corp",
              displayName: "Acme Corp",
              profilePicture: null,
            };
          }
          throw new Error(`Unexpected Zernio request: ${path}`);
        },
      );

      const state = signCmoSocialCallbackState({
        userId: USER_ID,
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        provider: "linkedin",
      });
      const mcpReturnTo = `https://mcp.cmo.xyz/callbacks/social?state=${encodeURIComponent(state)}`;
      const intentData = await createZernioIntent(mcpReturnTo, "LinkedIn");

      // Verify real createZernioIntent preserved `/callbacks/social` + `state`!
      expect(intentData.callback.origin).toBe("https://mcp.cmo.xyz");
      expect(intentData.callback.pathname).toBe("/callbacks/social");
      expect(intentData.callback.searchParams.get("state")).toBe(state);
      expect(intentData.callback.searchParams.get("connection")).toBe(
        `zernio:${ZERNIO_PROFILE_ID}`,
      );
      const proof = intentData.callback.searchParams.get("proof") ?? "";
      expect(proof.length).toBeGreaterThan(10);

      // Also verify existing app.cmo.xyz callback path stays unchanged at `/zernio/callback`
      const webIntent = await createZernioIntent(
        `https://app.cmo.xyz/setup?project=${PROJECT_ID}&from=onboarding`,
        "TikTok",
      );
      expect(webIntent.callback.pathname).toBe("/zernio/callback");
      expect(webIntent.callback.searchParams.get("project")).toBe(PROJECT_ID);
      expect(webIntent.callback.searchParams.get("from")).toBe("onboarding");

      // Persist intent row matching real initiateProjectSocialConnection
      h.intents.push({
        id: "intent-li-1",
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        initiatingUserId: USER_ID,
        provider: "linkedin",
        action: "connect",
        socialConnectionId: null,
        connectionId: intentData.connectionId,
        authConfigId: intentData.authConfigId,
        zernioConnectionId: "conn_live_1",
        expiresAt: new Date(Date.now() + 10 * 60_000),
        callbackRedeemedAt: null,
      });

      // Simulate Zernio returning to the exact callback URL it built (mounted at `/social` on callbacks router)
      const app = createCmoMcpCallbacksRouter();
      const callbackPathWithQuery = `/social${intentData.callback.search}${query}`;
      const pickerRes = await app.request(
        `https://mcp.cmo.xyz${callbackPathWithQuery}`,
      );
      const pickerHtml = await pickerRes.text();
      expect(pickerRes.status).toBe(200);
      expect(pickerHtml).toContain("Acme Corp");
      expect(pickerHtml).toContain("Acme Labs");
      expect(h.intents).toHaveLength(1);

      const tokenMatch = /name="choiceToken" value="([^"]+)"/.exec(pickerHtml);
      const choiceMatch = /name="accountChoiceId" value="([^"]+)"/.exec(
        pickerHtml,
      );
      expect(tokenMatch?.[1]).toBeTruthy();
      expect(choiceMatch?.[1]).toBeTruthy();

      const submitRes = await app.request("https://mcp.cmo.xyz/social/choose", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          choiceToken: tokenMatch?.[1] ?? "",
          accountChoiceId: choiceMatch?.[1] ?? "",
        }).toString(),
      });
      expect(submitRes.status).toBe(200);
      expect(await submitRes.text()).toContain("LinkedIn connected");
      expect(h.intents).toHaveLength(0);
      expect(h.connections).toHaveLength(1);
      expect(h.connections[0]).toMatchObject({
        projectId: PROJECT_ID,
        provider: "linkedin",
        externalHandle: "acme-corp",
        status: "active",
      });
      expect(h.audits).toHaveLength(1);
    },
  );
});
