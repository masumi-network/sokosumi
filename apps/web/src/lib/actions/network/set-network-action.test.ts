import type { UserWorkspace } from "@sokosumi/core-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

export {};

const WORKSPACE_A = "0198f7a4-2b7e-7c11-8d5a-3f1e9a6b4c01";

const storeSet = vi.fn();
const storeDelete = vi.fn();
const readActiveWorkspacesMock = vi.fn();
const envMock = vi.fn();
let requestHeaders = new Headers();

vi.mock("next/headers", () => ({
  cookies: async () => ({ set: storeSet, delete: storeDelete }),
  headers: async () => requestHeaders,
}));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_SOKOSUMI_URL: "https://app.sokosumi.test",
  }),
}));

vi.mock("@/config/env.secrets", () => ({
  getEnvSecrets: () => envMock(),
}));

vi.mock("@/lib/network/request-network.server", () => ({
  readActiveWorkspaces: () => readActiveWorkspacesMock(),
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

function readsWorkspaces(...rows: UserWorkspace[]) {
  readActiveWorkspacesMock.mockResolvedValue({
    activeOrganizationId: "org-a",
    workspaces: rows,
  });
}

async function run(input: {
  network: string;
  returnTo?: string;
  preserveDetail?: boolean;
}) {
  const { setNetworkAction } = await import("./set-network-action");
  return setNetworkAction(input).then(
    (result) => ({ result, redirectedTo: null as string | null }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      if (!message.startsWith("REDIRECT:")) throw error;
      return {
        result: null,
        redirectedTo: message.slice("REDIRECT:".length),
      };
    },
  );
}

describe("setNetworkAction", () => {
  beforeEach(() => {
    vi.resetModules();
    storeSet.mockReset();
    storeDelete.mockReset();
    readActiveWorkspacesMock.mockReset();
    envMock.mockReturnValue({ NODE_ENV: "development" });
    requestHeaders = new Headers({ host: "app.sokosumi.test" });
  });

  it("deletes the cookie for mainnet and navigates", async () => {
    const { redirectedTo } = await run({ network: "mainnet", returnTo: "/" });

    expect(storeDelete).toHaveBeenCalledWith({
      name: "sokosumi_network",
      path: "/",
    });
    expect(storeSet).not.toHaveBeenCalled();
    expect(readActiveWorkspacesMock).not.toHaveBeenCalled();
    expect(redirectedTo).toBe("/");
  });

  it("writes preprod:<workspace id> when Core says the person may use Preprod", async () => {
    readsWorkspaces(workspace({}));

    const { redirectedTo } = await run({
      network: "preprod",
      returnTo: "/tasks?x=1",
    });

    expect(storeSet).toHaveBeenCalledWith({
      name: "sokosumi_network",
      value: `preprod:${WORKSPACE_A}`,
      httpOnly: false,
      sameSite: "lax",
      path: "/",
      secure: false,
    });
    expect(storeDelete).not.toHaveBeenCalled();
    expect(redirectedTo).toBe("/tasks?x=1");
  });

  it("sets no Max-Age, so the cookie ends with the browser session", async () => {
    readsWorkspaces(workspace({}));

    await run({ network: "preprod" });

    expect(storeSet.mock.calls[0]?.[0]).not.toHaveProperty("maxAge");
    expect(storeSet.mock.calls[0]?.[0]).not.toHaveProperty("expires");
  });

  it.each([
    ["production", { NODE_ENV: "production" }],
    ["a Vercel preview", { NODE_ENV: "development", VERCEL_ENV: "preview" }],
  ])("marks the cookie Secure on %s", async (_n, env) => {
    envMock.mockReturnValue(env);
    readsWorkspaces(workspace({}));

    await run({ network: "preprod" });

    expect(storeSet.mock.calls[0]?.[0]).toMatchObject({ secure: true });
  });

  it("refuses preprod without access and writes nothing", async () => {
    readsWorkspaces(workspace({ canUsePreprod: false }));

    const { result, redirectedTo } = await run({ network: "preprod" });

    expect(result).toEqual({ ok: false, error: { code: "UNAUTHORIZED" } });
    expect(redirectedTo).toBeNull();
    expect(storeSet).not.toHaveBeenCalled();
    expect(storeDelete).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the active Workspace is not listed",
      [workspace({ organizationId: "x" })],
    ],
    ["no Workspace is listed", []],
  ])("refuses preprod when %s", async (_n, rows) => {
    readsWorkspaces(...rows);

    const { result } = await run({ network: "preprod" });

    expect(result).toEqual({ ok: false, error: { code: "UNAUTHORIZED" } });
    expect(storeSet).not.toHaveBeenCalled();
  });

  it("refuses preprod when the Workspaces cannot be read", async () => {
    readActiveWorkspacesMock.mockResolvedValue(null);

    const { result } = await run({ network: "preprod" });

    expect(result).toEqual({ ok: false, error: { code: "UNAUTHORIZED" } });
    expect(storeSet).not.toHaveBeenCalled();
  });

  it.each(["testnet", "Preprod", "", "mainnet "])(
    "refuses an unknown network %j and touches nothing",
    async (network) => {
      readsWorkspaces(workspace({}));

      const { result, redirectedTo } = await run({ network });

      expect(result).toEqual({ ok: false, error: { code: "BAD_INPUT" } });
      expect(redirectedTo).toBeNull();
      expect(storeSet).not.toHaveBeenCalled();
      expect(storeDelete).not.toHaveBeenCalled();
    },
  );

  it.each([
    "https://elsewhere.example/x",
    "//elsewhere.example",
    "/.//elsewhere.example",
  ])("replaces the foreign returnTo %s with /", async (returnTo) => {
    const { redirectedTo } = await run({ network: "mainnet", returnTo });

    expect(redirectedTo).toBe("/");
  });

  it.each([undefined, ""])("goes to / for returnTo %j", async (returnTo) => {
    const { redirectedTo } = await run({
      network: "mainnet",
      ...(returnTo === undefined ? {} : { returnTo }),
    });

    expect(redirectedTo).toBe("/");
  });

  it("keeps a same-origin path on the configured origin", async () => {
    const { redirectedTo } = await run({
      network: "mainnet",
      returnTo: "https://app.sokosumi.test/tasks?x=1#top",
    });

    expect(redirectedTo).toBe("/tasks?x=1#top");
  });

  it("redirects agent and job detail routes to /agents and /billing to /history on Preprod", async () => {
    readsWorkspaces(workspace({}));
    expect(
      (
        await run({
          network: "preprod",
          returnTo: "/agents/agent-1/jobs/job-1",
        })
      ).redirectedTo,
    ).toBe("/agents");
    expect(
      (await run({ network: "preprod", returnTo: "/billing" })).redirectedTo,
    ).toBe("/history");
  });

  it("preserves Preprod detail path and strips network param when preserveDetail is set", async () => {
    readsWorkspaces(workspace({}));
    const { redirectedTo } = await run({
      network: "preprod",
      returnTo: "/agents/a/jobs/b?tab=output&network=preprod",
      preserveDetail: true,
    });
    expect(redirectedTo).toBe("/agents/a/jobs/b?tab=output");
  });

  it("refuses Preprod with preserveDetail when active Workspace lacks Preprod access", async () => {
    readsWorkspaces(workspace({ canUsePreprod: false }));
    const { result, redirectedTo } = await run({
      network: "preprod",
      returnTo: "/agents/a/jobs/b?network=preprod",
      preserveDetail: true,
    });
    expect(result).toEqual({ ok: false, error: { code: "UNAUTHORIZED" } });
    expect(redirectedTo).toBeNull();
    expect(storeSet).not.toHaveBeenCalled();
  });

  it("preserves Mainnet detail paths with query on a stale reset, while still sanitizing foreign targets", async () => {
    expect(
      (
        await run({
          network: "mainnet",
          returnTo: "/agents/agent-1/jobs/job-1?tab=output",
          preserveDetail: true,
        })
      ).redirectedTo,
    ).toBe("/agents/agent-1/jobs/job-1?tab=output");
    expect(
      (
        await run({
          network: "mainnet",
          returnTo: "https://elsewhere.example/agents/1",
          preserveDetail: true,
        })
      ).redirectedTo,
    ).toBe("/");
  });
});

describe("setNetworkAction redirect origin", () => {
  beforeEach(() => {
    vi.resetModules();
    storeSet.mockReset();
    storeDelete.mockReset();
    envMock.mockReturnValue({ NODE_ENV: "development" });
  });

  it.each([
    ["x-forwarded-host", { "x-forwarded-host": "elsewhere.example" }],
    ["host", { host: "elsewhere.example" }],
  ])(
    "keeps the redirect on the configured origin whatever %s says",
    async (_n, forged) => {
      requestHeaders = new Headers({ "x-forwarded-proto": "https", ...forged });

      for (const returnTo of [
        "/.//elsewhere.example/private",
        "https://elsewhere.example/private",
        "//elsewhere.example",
      ]) {
        const { redirectedTo } = await run({ network: "mainnet", returnTo });
        expect(redirectedTo).toBe("/");
      }
      const { redirectedTo } = await run({
        network: "mainnet",
        returnTo: "/tasks?x=1",
      });
      expect(redirectedTo).toBe("/tasks?x=1");
    },
  );
});
