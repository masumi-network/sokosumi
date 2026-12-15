import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { readRouteSessionMock, readActiveWorkspacesMock, fetchMock } =
  vi.hoisted(() => ({
    readRouteSessionMock: vi.fn(),
    readActiveWorkspacesMock: vi.fn(),
    fetchMock: vi.fn(),
  }));

vi.mock("@/lib/auth/route-session", () => ({
  readRouteSession: readRouteSessionMock,
}));
vi.mock("@/lib/network/request-network.server", () => ({
  readActiveWorkspaces: readActiveWorkspacesMock,
}));
vi.mock("@/lib/clients/utils/build-core-chat-proxy-headers", () => ({
  buildCoreChatProxyHeaders: () => new Headers(),
}));
vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreApiBaseUrl: () => "https://core.test/v1",
}));

import { GET } from "./route";

const request = (query: string) =>
  new NextRequest(`https://app.test/api/transactions/export${query}`);

describe("GET /api/transactions/export", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    readActiveWorkspacesMock.mockReset();
    readRouteSessionMock.mockResolvedValue({ status: "authenticated" });
  });

  it("streams Core's CSV as an attachment", async () => {
    fetchMock.mockResolvedValue(
      new Response("date,source,label,credits\r\n", {
        headers: { "content-disposition": 'attachment; filename="t.csv"' },
      }),
    );

    const response = await GET(request("?from=2026-09-01&to=2026-09-30"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/csv; charset=utf-8",
    );
    expect(response.headers.get("content-disposition")).toContain("t.csv");
    expect(await response.text()).toContain("date,source,label,credits");
  });

  it("forwards only the parameters Core declares", async () => {
    fetchMock.mockResolvedValue(new Response(""));

    await GET(request("?from=2026-09-01&evil=1&scope=owned"));

    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/v1/transactions/export");
    expect(url.searchParams.get("from")).toBe("2026-09-01");
    expect(url.searchParams.get("scope")).toBe("owned");
    expect(url.searchParams.has("evil")).toBe(false);
  });

  it("answers 401 without a session", async () => {
    readRouteSessionMock.mockResolvedValue({ status: "signedOut" });

    const response = await GET(request(""));

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["", "&network=mainnet"])(
    "sends no Network header, makes no workspace read, and omits the Network response header on Mainnet (%s)",
    async (suffix) => {
      fetchMock.mockResolvedValue(
        new Response("date,source,label,credits\r\n", {
          headers: {
            "content-disposition": 'attachment; filename="t.csv"',
            "x-sokosumi-network": "mainnet",
          },
        }),
      );

      const response = await GET(
        request(`?from=2026-09-01&to=2026-09-30${suffix}`),
      );

      expect(response.status).toBe(200);
      expect(readActiveWorkspacesMock).not.toHaveBeenCalled();
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(new URL(url).searchParams.has("network")).toBe(false);
      expect(new Headers(init.headers).has("x-sokosumi-network")).toBe(false);
      expect(response.headers.get("x-sokosumi-network")).toBeNull();
    },
  );

  it.each(["", "&network=mainnet"])(
    "maps an upstream 403 to 502 on Mainnet (%s)",
    async (suffix) => {
      fetchMock.mockResolvedValue(new Response("Forbidden", { status: 403 }));

      const response = await GET(
        request(`?from=2026-09-01&to=2026-09-30${suffix}`),
      );

      expect(response.status).toBe(502);
    },
  );

  it("preserves an upstream 403 on Preprod", async () => {
    readActiveWorkspacesMock.mockResolvedValue({
      activeOrganizationId: "org-1",
      workspaces: [
        { id: "ws-1", organizationId: "org-1", canUsePreprod: true },
      ],
    });
    fetchMock.mockResolvedValue(new Response("Forbidden", { status: 403 }));

    const response = await GET(request("?from=2026-09-01&network=preprod"));

    expect(response.status).toBe(403);
  });

  it("checks active Workspace Preprod access before forwarding X-Sokosumi-Network and forwards response header", async () => {
    readActiveWorkspacesMock.mockResolvedValue({
      activeOrganizationId: "org-1",
      workspaces: [
        { id: "ws-1", organizationId: "org-1", canUsePreprod: true },
      ],
    });
    fetchMock.mockResolvedValue(
      new Response("date,source,label,credits\r\n", {
        headers: { "x-sokosumi-network": "preprod" },
      }),
    );

    const response = await GET(request("?from=2026-09-01&network=preprod"));

    expect(response.status).toBe(200);
    expect(readActiveWorkspacesMock).toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("x-sokosumi-network")).toBe("preprod");
    expect(response.headers.get("x-sokosumi-network")).toBe("preprod");
  });

  it("refuses network=preprod with 403 without calling Core when active Workspace lacks Preprod access", async () => {
    readActiveWorkspacesMock.mockResolvedValue({
      activeOrganizationId: "org-1",
      workspaces: [
        { id: "ws-1", organizationId: "org-1", canUsePreprod: false },
        { id: "ws-2", organizationId: null, canUsePreprod: true },
      ],
    });

    const response = await GET(request("?from=2026-09-01&network=preprod"));

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 503 without calling Core when workspace check is unavailable on network=preprod", async () => {
    readActiveWorkspacesMock.mockResolvedValue(null);

    const response = await GET(request("?from=2026-09-01&network=preprod"));

    expect(response.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown network parameter with 400 before reading workspaces or Core", async () => {
    const response = await GET(request("?from=2026-09-01&network=staging"));

    expect(response.status).toBe(400);
    expect(readActiveWorkspacesMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
