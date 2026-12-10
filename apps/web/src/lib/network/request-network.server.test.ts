import type { UserWorkspace } from "@sokosumi/core-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";

const requestCache = vi.hoisted(() => ({
  entries: new Map<(...args: never[]) => unknown, Map<string, unknown>>(),
}));

const headersMock = vi.fn();
const readRouteSessionMock = vi.fn();

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache:
      (fn: (...args: never[]) => unknown) =>
      (...args: never[]) => {
        let entries = requestCache.entries.get(fn);
        if (!entries) {
          entries = new Map();
          requestCache.entries.set(fn, entries);
        }
        const key = JSON.stringify(args);
        if (!entries.has(key)) entries.set(key, fn(...args));
        return entries.get(key);
      },
  };
});

vi.mock("next/headers", () => ({ headers: () => headersMock() }));
vi.mock("@/lib/auth/route-session", () => ({
  readRouteSession: () => readRouteSessionMock(),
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
    requestCache.entries.clear();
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
    requestCache.entries.clear();
    headersMock.mockReset();
    readRouteSessionMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null without reading headers or Core when signed out", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([]));
    const { getNotFoundOfferNetwork } = await import(
      "./request-network.server"
    );

    await expect(getNotFoundOfferNetwork(null)).resolves.toBeNull();
    expect(headersMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns null with zero Core reads when no Workspaces read ran in this request", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([workspace({})]));
    headersMock.mockResolvedValue(new Headers());
    const { getNotFoundOfferNetwork } = await import(
      "./request-network.server"
    );

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: "org-a" } }),
    ).resolves.toBeNull();
    expect(readRouteSessionMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns null without reading Core when shared active workspace lacks canUsePreprod", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([]));
    headersMock.mockResolvedValue(new Headers());
    const { getNotFoundOfferNetwork, shareRequestWorkspaces } = await import(
      "./request-network.server"
    );
    await shareRequestWorkspaces(
      Promise.resolve({
        workspaces: [
          workspace({ organizationId: "org-a", canUsePreprod: false }),
        ],
      }),
    );

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: "org-a" } }),
    ).resolves.toBeNull();
    expect(readRouteSessionMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns mainnet on Mainnet when shared active workspace permits Preprod with zero extra reads", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([]));
    headersMock.mockResolvedValue(new Headers());
    const { getNotFoundOfferNetwork, shareRequestWorkspaces } = await import(
      "./request-network.server"
    );
    await shareRequestWorkspaces(
      Promise.resolve({
        workspaces: [workspace({ organizationId: null, canUsePreprod: true })],
      }),
    );

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: null } }),
    ).resolves.toBe("mainnet");
    expect(readRouteSessionMock).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns preprod on Preprod after request Network resolution without extra transport work", async () => {
    const fetchSpy = stubWorkspaces(() =>
      workspacesResponse([workspace({ canUsePreprod: true })]),
    );
    headersMock.mockResolvedValue(
      new Headers({ cookie: serializedNetworkCookie(WORKSPACE_A) }),
    );
    readRouteSessionMock.mockResolvedValue({
      status: "authenticated",
      session: { session: { activeOrganizationId: "org-a" } },
    });
    const {
      getNotFoundOfferNetwork,
      getRequestNetwork,
      shareRequestWorkspaces,
    } = await import("./request-network.server");

    await expect(getRequestNetwork()).resolves.toMatchObject({
      network: "preprod",
      status: "preprod",
    });
    await shareRequestWorkspaces(
      Promise.resolve({
        workspaces: [
          workspace({ organizationId: "org-a", canUsePreprod: true }),
        ],
      }),
    );
    fetchSpy.mockClear();
    readRouteSessionMock.mockClear();

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: "org-a" } }),
    ).resolves.toBe("preprod");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(readRouteSessionMock).not.toHaveBeenCalled();
  });

  it("returns null when the shared Workspaces read rejects without issuing a retry", async () => {
    const fetchSpy = stubWorkspaces(() => workspacesResponse([workspace({})]));
    headersMock.mockResolvedValue(new Headers());
    const { getNotFoundOfferNetwork, shareRequestWorkspaces } = await import(
      "./request-network.server"
    );
    const failed = shareRequestWorkspaces(Promise.reject(new Error("down")));
    await expect(failed).rejects.toThrow("down");

    await expect(
      getNotFoundOfferNetwork({ session: { activeOrganizationId: "org-a" } }),
    ).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
