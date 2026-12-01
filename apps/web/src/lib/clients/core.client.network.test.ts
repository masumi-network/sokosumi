import type { UserWorkspace } from "@sokosumi/core-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializedNetworkCookie } from "@/test-fixtures/network-cookie";

export {};

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";
const WORKSPACE_B = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c02";
const NETWORK_HEADER = "x-sokosumi-network";

const headersMock = vi.fn();
const readRouteSessionMock = vi.fn();

vi.mock("next/headers", () => ({
  headers: () => headersMock(),
}));

vi.mock("@/lib/auth/route-session", () => ({
  readRouteSession: () => readRouteSessionMock(),
}));

vi.mock("@/lib/clients/utils/core-api-base-url", () => ({
  getServerCoreApiBaseUrl: () => "http://core.test/v1",
  getCoreApiBaseUrl: () => "http://core.test/v1",
}));

interface RecordedRequest {
  url: string;
  headers: Headers;
}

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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const requests: RecordedRequest[] = [];

/** Answers the Workspaces read with `workspacesAnswer`, everything else with no badge campaigns. */
function stubCore(workspacesAnswer: () => Response | Error) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === "string" ? url : String(url);
      requests.push({ url: target, headers: new Headers(init?.headers) });
      if (target.includes("/workspaces")) {
        const answer = workspacesAnswer();
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return json(envelope({ badgeCampaigns: [] }));
    }),
  );
}

function envelope(data: unknown) {
  return { data, meta: { timestamp: "2026-12-01T00:00:00.000Z" } };
}

function workspacesBody(workspaces: UserWorkspace[]) {
  return envelope({ workspaces, pendingInvitationCount: 0 });
}

function signInAs(activeOrganizationId: string | null) {
  readRouteSessionMock.mockResolvedValue({
    status: "authenticated",
    session: { session: { activeOrganizationId } },
  });
}

function withCookie(cookie: string | null) {
  headersMock.mockResolvedValue(new Headers(cookie === null ? {} : { cookie }));
}

const workspaceReads = () =>
  requests.filter((request) => request.url.includes("/workspaces"));
const otherReads = () =>
  requests.filter((request) => !request.url.includes("/workspaces"));

/** One ordinary Core read through the redirecting server client. */
async function readThroughCoreClient() {
  const { coreClient } = await import("./core.client");
  await coreClient.getMyBadgeCampaigns();
}

describe("core.client Network header", () => {
  beforeEach(() => {
    vi.resetModules();
    requests.length = 0;
    headersMock.mockReset();
    readRouteSessionMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("without the choice cookie", () => {
    it.each([
      ["no cookie header", null],
      ["a session cookie only", "session=abc"],
      ["mainnet", "sokosumi_network=mainnet"],
      ["preprod alone", "sokosumi_network=preprod"],
      ["an id that is not a UUID", "sokosumi_network=preprod:workspace-a"],
      ["a second colon", `sokosumi_network=preprod:${WORKSPACE_A}:x`],
      ["an empty value", "sokosumi_network="],
      [
        "a value over 64 characters",
        `sokosumi_network=preprod:${WORKSPACE_A}${"0".repeat(30)}`,
      ],
    ])(
      "sends the headers of main and reads nothing else: %s",
      async (_n, cookie) => {
        stubCore(() => json(workspacesBody([workspace({})])));
        withCookie(cookie);
        signInAs("org-a");

        await readThroughCoreClient();

        expect(requests).toHaveLength(1);
        expect(workspaceReads()).toHaveLength(0);
        expect(readRouteSessionMock).not.toHaveBeenCalled();
        expect(requests[0]?.headers.has(NETWORK_HEADER)).toBe(false);
        expect([...(requests[0]?.headers.keys() ?? [])].sort()).toEqual(
          [
            ...(cookie === null ? [] : ["cookie"]),
            "x-request-id",
            "x-sokosumi-web-build-version",
          ].sort(),
        );
      },
    );
  });

  it("reads the cookie exactly as the framework's serializer writes it", async () => {
    stubCore(() => json(workspacesBody([workspace({})])));
    withCookie(serializedNetworkCookie(WORKSPACE_A));
    signInAs("org-a");

    await readThroughCoreClient();

    expect(otherReads()[0]?.headers.get(NETWORK_HEADER)).toBe("preprod");
  });

  it.each([
    ["a malformed escape", "sokosumi_network=preprod%3"],
    ["a double encoding", `sokosumi_network=preprod%253A${WORKSPACE_A}`],
    [
      "an encoded prefix change",
      `sokosumi_network=%70reprod%3A${WORKSPACE_B}x`,
    ],
  ])("treats %s as no choice and does not throw", async (_n, cookie) => {
    stubCore(() => json(workspacesBody([workspace({})])));
    withCookie(cookie);
    signInAs("org-a");

    await readThroughCoreClient();

    expect(requests).toHaveLength(1);
    expect(otherReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
  });

  describe("with the cookie for Workspace A", () => {
    const cookie = `sokosumi_network=preprod:${WORKSPACE_A}`;

    it("sends preprod when A is active and Core says A may use Preprod", async () => {
      stubCore(() => json(workspacesBody([workspace({})])));
      withCookie(cookie);
      signInAs("org-a");

      await readThroughCoreClient();

      expect(otherReads()).toHaveLength(1);
      expect(otherReads()[0]?.headers.get(NETWORK_HEADER)).toBe("preprod");
      // The read of the Workspaces is a different request without the header.
      expect(workspaceReads()).toHaveLength(1);
      expect(workspaceReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
      expect(workspaceReads()[0]?.headers.get("cookie")).toBe(cookie);
    });

    it("sends preprod for the personal Workspace (no active organization)", async () => {
      stubCore(() =>
        json(
          workspacesBody([
            workspace({}),
            workspace({
              id: WORKSPACE_B,
              kind: "personal",
              organizationId: null,
              slug: null,
            }),
          ]),
        ),
      );
      withCookie(`sokosumi_network=preprod:${WORKSPACE_B}`);
      signInAs(null);

      await readThroughCoreClient();

      expect(otherReads()[0]?.headers.get(NETWORK_HEADER)).toBe("preprod");
    });

    it("sends no header when Core says A may not use Preprod", async () => {
      stubCore(() =>
        json(workspacesBody([workspace({ canUsePreprod: false })])),
      );
      withCookie(cookie);
      signInAs("org-a");

      await readThroughCoreClient();

      expect(otherReads()).toHaveLength(1);
      expect(otherReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
    });

    it("sends no header when another Workspace is active", async () => {
      stubCore(() =>
        json(
          workspacesBody([
            workspace({}),
            workspace({ id: WORKSPACE_B, organizationId: "org-b" }),
          ]),
        ),
      );
      withCookie(cookie);
      signInAs("org-b");

      await readThroughCoreClient();

      expect(otherReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
    });

    it("sends no header when the active Workspace is not listed", async () => {
      stubCore(() => json(workspacesBody([workspace({})])));
      withCookie(cookie);
      signInAs("org-z");

      await readThroughCoreClient();

      expect(otherReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
    });

    it.each([
      ["answers 500", () => json({ success: false }, 500)],
      ["answers 403", () => json({ success: false }, 403)],
      ["answers 401", () => json({ success: false }, 401)],
      ["throws", () => new Error("network down")],
    ])(
      "sends no header and raises nothing when the Workspaces read %s",
      async (_n, answer) => {
        stubCore(answer);
        withCookie(cookie);
        signInAs("org-a");

        await expect(readThroughCoreClient()).resolves.toBeUndefined();

        expect(otherReads()).toHaveLength(1);
        expect(otherReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
      },
    );

    it.each([
      ["signed out", { status: "signedOut" }],
      ["unavailable", { status: "unavailable", reason: "network" }],
    ])("sends no header when the session read is %s", async (_n, read) => {
      stubCore(() => json(workspacesBody([workspace({})])));
      withCookie(cookie);
      readRouteSessionMock.mockResolvedValue(read);

      await readThroughCoreClient();

      expect(workspaceReads()).toHaveLength(0);
      expect(otherReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
    });

    it("sends no header when the session read throws", async () => {
      stubCore(() => json(workspacesBody([workspace({})])));
      withCookie(cookie);
      readRouteSessionMock.mockRejectedValue(new Error("session down"));

      await readThroughCoreClient();

      expect(otherReads()[0]?.headers.has(NETWORK_HEADER)).toBe(false);
    });

    it("also sends it through coreClientNoRedirect", async () => {
      stubCore(() => json(workspacesBody([workspace({})])));
      withCookie(cookie);
      signInAs("org-a");

      const { coreClientNoRedirect } = await import("./core.client");
      await coreClientNoRedirect.getMyBadgeCampaigns();

      expect(otherReads()[0]?.headers.get(NETWORK_HEADER)).toBe("preprod");
    });
  });
});
