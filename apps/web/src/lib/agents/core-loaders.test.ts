import { beforeEach, describe, expect, it, vi } from "vitest";

export {};

const getAgentsMock = vi.fn();
const getAgentByIdMock = vi.fn();
const getPreprodAgentsMock = vi.fn();
const getRequestNetworkMock = vi.fn();
const capturedClient = {
  getConfig: () => ({
    headers: new Headers({ "x-sokosumi-network": "preprod" }),
  }),
};
const createCoreGeneratedClientMock = vi.fn(async () => capturedClient);
vi.mock("@/lib/clients/core.shared", () => ({
  createCoreClient: (getClient: () => unknown) => ({
    getAgents: async (...args: unknown[]) => {
      expect(await getClient()).toBe(capturedClient);
      return getPreprodAgentsMock(...args);
    },
  }),
}));
const requestCache = vi.hoisted(() => ({
  entries: new Map<(...args: never[]) => unknown, Map<string, unknown>>(),
}));

vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
}));

vi.mock("next/cache", () => ({
  cacheLife: () => undefined,
  cacheTag: () => undefined,
}));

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

vi.mock("@/lib/clients/core.catalog.client", () => ({
  coreCatalogClient: {
    getAgents: (...args: unknown[]) => getAgentsMock(...args),
  },
}));

vi.mock("@/lib/clients/core.client", () => ({
  CoreApiRequestError: class CoreApiRequestError extends Error {
    status?: number;
  },
  createCoreGeneratedClient: () => createCoreGeneratedClientMock(),
  coreClient: {
    getAgents: (...args: unknown[]) => getPreprodAgentsMock(...args),
    getAgentById: (...args: unknown[]) => getAgentByIdMock(...args),
  },
}));

describe("getAllCoreAgents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    requestCache.entries.clear();
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
  });

  it("requests Cardano and x402 so the catalog covers both rails (SOK-922)", async () => {
    getAgentsMock.mockResolvedValue({
      data: [
        { id: "agent-cardano", kind: "cardano" },
        { id: "agent-x402", kind: "x402" },
      ],
      meta: { pagination: { nextCursor: null } },
    });

    const { getAllCoreAgents } = await import("./core-loaders");
    const agents = await getAllCoreAgents();

    expect(getAgentsMock).toHaveBeenCalledWith({
      cursor: undefined,
      kind: ["cardano", "x402"],
      limit: 100,
    });
    expect(agents).toEqual([
      { id: "agent-cardano", kind: "cardano" },
      { id: "agent-x402", kind: "x402" },
    ]);
    expect(createCoreGeneratedClientMock).not.toHaveBeenCalled();
  });

  it("keeps both kinds when a mixed page arrives", async () => {
    getAgentsMock.mockResolvedValue({
      data: [
        { id: "agent-cardano", kind: "cardano" },
        { id: "agent-x402", kind: "x402" },
      ],
      meta: { pagination: { nextCursor: null } },
    });

    const { getAllCoreAgents } = await import("./core-loaders");
    const agents = await getAllCoreAgents();

    expect(agents.map((agent) => agent.kind)).toEqual(["cardano", "x402"]);
  });
});

describe("catalog Network admission and request memoization", () => {
  beforeEach(() => {
    vi.resetModules();
    requestCache.entries.clear();
    getAgentsMock.mockReset();
    getAgentsMock.mockResolvedValue({
      data: [{ id: "same", name: "Mainnet" }],
      meta: { pagination: { nextCursor: null } },
    });
    getPreprodAgentsMock.mockReset();
    createCoreGeneratedClientMock.mockReset().mockResolvedValue(capturedClient);
  });

  it("keeps every Preprod page authenticated and refuses a later denied request despite warm data", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "workspace",
    });
    getPreprodAgentsMock
      .mockResolvedValueOnce({
        data: [{ id: "same", name: "Preprod page one" }],
        meta: { pagination: { nextCursor: "cursor" } },
      })
      .mockResolvedValueOnce({
        data: [{ id: "second", name: "Preprod page two" }],
        meta: { pagination: { nextCursor: null } },
      });
    const { getAllCoreAgents } = await import("./core-loaders");
    const first = await getAllCoreAgents("preprod");
    expect(first).toEqual([
      { id: "same", name: "Preprod page one" },
      { id: "second", name: "Preprod page two" },
    ]);
    expect(await getAllCoreAgents("preprod")).toBe(first);
    expect(getPreprodAgentsMock.mock.calls).toEqual([
      [{ cursor: undefined, kind: ["cardano", "x402"], limit: 100 }],
      [{ cursor: "cursor", kind: ["cardano", "x402"], limit: 100 }],
    ]);
    expect(getAgentsMock).not.toHaveBeenCalled();
    requestCache.entries.clear();
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    await expect(getAllCoreAgents("preprod")).rejects.toThrow(
      "Catalog Network changed",
    );
    expect(getAgentsMock).not.toHaveBeenCalled();
    expect(getPreprodAgentsMock).toHaveBeenCalledTimes(2);
    expect(createCoreGeneratedClientMock).toHaveBeenCalledTimes(1);
  });

  it("throws on a failed middle page and retries only the captured authenticated catalog in a fresh request", async () => {
    getRequestNetworkMock.mockResolvedValue({
      network: "preprod",
      workspaceId: "workspace",
    });
    getPreprodAgentsMock
      .mockResolvedValueOnce({
        data: [{ id: "same" }],
        meta: { pagination: { nextCursor: "cursor" } },
      })
      .mockRejectedValueOnce(new Error("unavailable"));
    const { getAllCoreAgents } = await import("./core-loaders");
    await expect(getAllCoreAgents("preprod")).rejects.toThrow("unavailable");
    requestCache.entries.clear();
    getPreprodAgentsMock.mockResolvedValueOnce({
      data: [{ id: "same", name: "Preprod" }],
      meta: { pagination: { nextCursor: null } },
    });
    expect(await getAllCoreAgents("preprod")).toEqual([
      { id: "same", name: "Preprod" },
    ]);
    expect(getAgentsMock).not.toHaveBeenCalled();
  });
});

it("refuses a captured catalog client whose admitted Network changed before capture", async () => {
  requestCache.entries.clear();
  getRequestNetworkMock.mockResolvedValue({
    network: "preprod",
    workspaceId: "workspace",
  });
  createCoreGeneratedClientMock.mockResolvedValueOnce({
    getConfig: () => ({ headers: new Headers() }),
  });
  getPreprodAgentsMock.mockClear();
  getAgentsMock.mockClear();
  const { getAllCoreAgents } = await import("./core-loaders");
  await expect(getAllCoreAgents("preprod")).rejects.toThrow(
    "Catalog Network changed",
  );
  expect(getPreprodAgentsMock).not.toHaveBeenCalled();
  expect(getAgentsMock).not.toHaveBeenCalled();
});
