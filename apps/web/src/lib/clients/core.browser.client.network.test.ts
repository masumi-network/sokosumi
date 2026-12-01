import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";

export {};

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";
const NETWORK_HEADER = "x-sokosumi-network";

vi.mock("@/lib/clients/utils/core-api-base-url.browser", () => ({
  getBrowserCoreApiBaseUrl: () => "http://core.test/v1",
}));

const requests: Headers[] = [];
const page = { cookie: "" };

function stubBrowser() {
  vi.stubGlobal("document", page);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      requests.push(new Headers(init?.headers));
      return new Response(
        JSON.stringify({
          data: { workspaces: [], pendingInvitationCount: 0 },
          meta: { timestamp: "2026-12-01T00:00:00.000Z" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
}

/** A fresh browser client and its hydration seam, as a new page load gets. */
async function loadPage() {
  vi.resetModules();
  const { setHydratedPreprodWorkspaceId } = await import("./browser-network");
  const { coreClient } = await import("./core.browser.client");
  return {
    setHydratedPreprodWorkspaceId,
    read: () => coreClient.getMyWorkspaces(),
  };
}

describe("core.browser.client Network header", () => {
  beforeEach(() => {
    requests.length = 0;
    page.cookie = "";
    stubBrowser();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends no Network header before the server's decision is hydrated, cookie or not", async () => {
    page.cookie = `theme=dark; sokosumi_network=preprod:${WORKSPACE_A}`;
    const { read } = await loadPage();

    await read();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.has(NETWORK_HEADER)).toBe(false);
    expect([...(requests[0]?.keys() ?? [])].sort()).toEqual([
      "x-request-id",
      "x-sokosumi-web-build-version",
    ]);
  });

  it("sends preprod when hydrated for A and the cookie still names A", async () => {
    page.cookie = `theme=dark; sokosumi_network=preprod:${WORKSPACE_A}`;
    const { read, setHydratedPreprodWorkspaceId } = await loadPage();
    setHydratedPreprodWorkspaceId(WORKSPACE_A);

    await read();

    expect(requests[0]?.get(NETWORK_HEADER)).toBe("preprod");
  });

  it("reads the cookie exactly as the framework's serializer writes it", async () => {
    page.cookie = `theme=dark; ${serializedNetworkCookie(WORKSPACE_A)}`;
    const { read, setHydratedPreprodWorkspaceId } = await loadPage();
    setHydratedPreprodWorkspaceId(WORKSPACE_A);

    await read();

    expect(requests[0]?.get(NETWORK_HEADER)).toBe("preprod");
  });

  it.each([
    "sokosumi_network=preprod%3",
    `sokosumi_network=preprod%253A${WORKSPACE_A}`,
  ])("treats %s as no choice and does not throw", async (cookie) => {
    page.cookie = cookie;
    const { read, setHydratedPreprodWorkspaceId } = await loadPage();
    setHydratedPreprodWorkspaceId(WORKSPACE_A);

    await read();

    expect(requests[0]?.has(NETWORK_HEADER)).toBe(false);
  });

  it("sends no header once the cookie is cleared after hydration", async () => {
    page.cookie = `sokosumi_network=preprod:${WORKSPACE_A}`;
    const { read, setHydratedPreprodWorkspaceId } = await loadPage();
    setHydratedPreprodWorkspaceId(WORKSPACE_A);

    await read();
    page.cookie = "theme=dark";
    await read();

    expect(requests[0]?.get(NETWORK_HEADER)).toBe("preprod");
    expect(requests[1]?.has(NETWORK_HEADER)).toBe(false);
  });

  it("sends no header when the cookie names another Workspace than the hydrated one", async () => {
    page.cookie = `sokosumi_network=preprod:${WORKSPACE_B}`;
    const { read, setHydratedPreprodWorkspaceId } = await loadPage();
    setHydratedPreprodWorkspaceId(WORKSPACE_A);

    await read();

    expect(requests[0]?.has(NETWORK_HEADER)).toBe(false);
  });

  it("sends no header when the hydrated decision is Mainnet", async () => {
    page.cookie = `sokosumi_network=preprod:${WORKSPACE_A}`;
    const { read, setHydratedPreprodWorkspaceId } = await loadPage();
    setHydratedPreprodWorkspaceId(WORKSPACE_A);
    setHydratedPreprodWorkspaceId(null);

    await read();

    expect(requests[0]?.has(NETWORK_HEADER)).toBe(false);
  });

  it("sends no header for a malformed cookie even when hydrated", async () => {
    page.cookie = "sokosumi_network=preprod";
    const { read, setHydratedPreprodWorkspaceId } = await loadPage();
    setHydratedPreprodWorkspaceId(WORKSPACE_A);

    await read();

    expect(requests[0]?.has(NETWORK_HEADER)).toBe(false);
  });
});
