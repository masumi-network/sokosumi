import type { UserWorkspace } from "@sokosumi/core-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";

const headersMock = vi.fn();
const readRouteSessionMock = vi.fn();
const getRenderWorkspacesMock = vi.fn();

vi.mock("next/headers", () => ({ headers: () => headersMock() }));
vi.mock("@/lib/auth/route-session", () => ({
  readRouteSession: () => readRouteSessionMock(),
}));
vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getRenderWorkspaces: () => getRenderWorkspacesMock(),
  },
}));
vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreApiBaseUrl: () => "http://core.test/v1",
  getCoreApiBaseUrl: () => "http://core.test/v1",
}));

function workspace(overrides: Partial<UserWorkspace>): UserWorkspace {
  return {
    id: WORKSPACE_A,
    kind: "organization",
    name: "Workspace",
    organizationId: "org-a",
    slug: "org-a",
    logo: null,
    websiteUrl: null,
    role: null,
    memberCount: 2,
    enabledSocialProviders: [],
    preferred: false,
    canUsePreprod: true,
    ...overrides,
  };
}

function stubWorkspaces(answer: () => Response | Error) {
  const fetchSpy = vi.fn(async () => {
    const res = answer();
    if (res instanceof Error) throw res;
    return res;
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

function workspacesResponse(workspaces: UserWorkspace[]) {
  return new Response(
    JSON.stringify({
      data: { workspaces, pendingInvitationCount: 0 },
      meta: { timestamp: "2026-12-01T00:00:00.000Z" },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("getRequestNetwork status", () => {
  beforeEach(() => {
    vi.resetModules();
    headersMock.mockReset();
    readRouteSessionMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns mainnet without calling Core when no cookie is present", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([workspace({})]));
    headersMock.mockResolvedValue(new Headers());

    const { getRequestNetwork } = await import("./request-network.server");
    await expect(getRequestNetwork()).resolves.toEqual({
      network: "mainnet",
      workspaceId: null,
      status: "mainnet",
    });
    expect(readRouteSessionMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns preprod when cookie workspace matches active permitted workspace", async () => {
    stubWorkspaces(() => workspacesResponse([workspace({})]));
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: { session: { activeOrganizationId: "org-a" } },
    });

    const { getRequestNetwork } = await import("./request-network.server");
    await expect(getRequestNetwork()).resolves.toEqual({
      network: "preprod",
      workspaceId: WORKSPACE_A,
      status: "preprod",
    });
  });

  it("returns stale when active workspace has canUsePreprod false", async () => {
    stubWorkspaces(() =>
      workspacesResponse([workspace({ canUsePreprod: false })]),
    );
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: { session: { activeOrganizationId: "org-a" } },
    });

    const { getRequestNetwork } = await import("./request-network.server");
    await expect(getRequestNetwork()).resolves.toEqual({
      network: "mainnet",
      workspaceId: null,
      status: "stale",
    });
  });

  it("returns stale when cookie names another workspace than the active one", async () => {
    stubWorkspaces(() =>
      workspacesResponse([
        workspace({ id: WORKSPACE_A, organizationId: "org-a" }),
        workspace({
          id: WORKSPACE_B,
          organizationId: "org-b",
          canUsePreprod: true,
        }),
      ]),
    );
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: { session: { activeOrganizationId: "org-b" } },
    });

    const { getRequestNetwork } = await import("./request-network.server");
    await expect(getRequestNetwork()).resolves.toEqual({
      network: "mainnet",
      workspaceId: null,
      status: "stale",
    });
  });

  it.each([
    [
      "503 response",
      () => new Response(JSON.stringify({ error: "down" }), { status: 503 }),
    ],
    ["network failure", () => new Error("ECONNREFUSED")],
  ])(
    "returns unavailable (not stale) when workspaces read fails with %s",
    async (_label, answer) => {
      stubWorkspaces(answer);
      headersMock.mockResolvedValue(
        new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
      );
      readRouteSessionMock.mockResolvedValue({
        status: "authenticated",
        session: { session: { activeOrganizationId: "org-a" } },
      });

      const { getRequestNetwork } = await import("./request-network.server");
      await expect(getRequestNetwork()).resolves.toEqual({
        network: "mainnet",
        workspaceId: null,
        status: "unavailable",
      });
    },
  );

  it("returns unavailable when session read is unavailable", async () => {
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({
      status: "unavailable",
      reason: "network",
    });

    const { getRequestNetwork } = await import("./request-network.server");
    await expect(getRequestNetwork()).resolves.toEqual({
      network: "mainnet",
      workspaceId: null,
      status: "unavailable",
    });
  });

  it("returns mainnet without stale reset when signed out", async () => {
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({ status: "signedOut" });

    const { getRequestNetwork } = await import("./request-network.server");
    await expect(getRequestNetwork()).resolves.toEqual({
      network: "mainnet",
      workspaceId: null,
      status: "mainnet",
    });
  });

  it("returns mainnet without outage notice when the workspaces read responds 401", async () => {
    stubWorkspaces(
      () =>
        new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
        }),
    );
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: { session: { activeOrganizationId: "org-a" } },
    });

    const { getRequestNetwork } = await import("./request-network.server");
    await expect(getRequestNetwork()).resolves.toEqual({
      network: "mainnet",
      workspaceId: null,
      status: "mainnet",
    });
  });
});

describe("getNotFoundOfferNetwork", () => {
  beforeEach(() => {
    vi.resetModules();
    headersMock.mockReset();
    readRouteSessionMock.mockReset();
    getRenderWorkspacesMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null without reading render workspaces when signed out", async () => {
    const { getNotFoundOfferNetwork } = await import(
      "./request-network.server"
    );

    await expect(getNotFoundOfferNetwork(null)).resolves.toBeNull();
    expect(getRenderWorkspacesMock).not.toHaveBeenCalled();
    expect(headersMock).not.toHaveBeenCalled();
  });

  it("returns null without reading the other Network when active workspace lacks canUsePreprod", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([]));
    getRenderWorkspacesMock.mockResolvedValue({
      workspaces: [
        workspace({ organizationId: "org-a", canUsePreprod: false }),
      ],
    });
    const { getNotFoundOfferNetwork } = await import(
      "./request-network.server"
    );

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: "org-a" } }),
    ).resolves.toBeNull();
    expect(getRenderWorkspacesMock).toHaveBeenCalled();
    expect(headersMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns mainnet on Mainnet when active workspace has canUsePreprod without probing Preprod", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([]));
    headersMock.mockResolvedValue(new Headers());
    getRenderWorkspacesMock.mockResolvedValue({
      workspaces: [workspace({ organizationId: null, canUsePreprod: true })],
    });
    const { getNotFoundOfferNetwork } = await import(
      "./request-network.server"
    );

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: null } }),
    ).resolves.toBe("mainnet");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns preprod on Preprod when active workspace has canUsePreprod", async () => {
    stubWorkspaces(() =>
      workspacesResponse([workspace({ canUsePreprod: true })]),
    );
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: { session: { activeOrganizationId: "org-a" } },
    });
    getRenderWorkspacesMock.mockResolvedValue({
      workspaces: [workspace({ organizationId: "org-a", canUsePreprod: true })],
    });
    const { getNotFoundOfferNetwork } = await import(
      "./request-network.server"
    );

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: "org-a" } }),
    ).resolves.toBe("preprod");
  });
});
