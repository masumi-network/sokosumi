import { expectConsole } from "@sokosumi/utils/test-console";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

const connectionMock = vi.fn(async () => undefined);
const listCoworkersMock = vi.fn();
const getAllCoreAgentsMock = vi.fn();
const getRequestNetworkMock = vi.fn();
const loadSokoBotsManagementMock = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("next/server", () => ({ connection: () => connectionMock() }));
vi.mock("@/lib/services/coworker.service", () => ({
  coworkerService: { listCoworkers: listCoworkersMock },
}));
vi.mock("@/lib/agents/core-loaders", () => ({
  getAllCoreAgents: getAllCoreAgentsMock,
}));
vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
}));
vi.mock("@/app/soko-bots/managed-bots", () => ({
  loadSokoBotsManagement: () => loadSokoBotsManagementMock(),
}));

const { loadAgentsBotManagement, loadAgentsCatalog, loadAgentsCoworkers } =
  await import("./agents-page-data");

describe("agents page data", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listCoworkersMock.mockReset();
    getAllCoreAgentsMock.mockReset();
    loadSokoBotsManagementMock.mockReset();
    getRequestNetworkMock.mockResolvedValue({ network: "mainnet" });
  });

  // connection() would drop the gallery from every link prefetch.
  it("reads both tiers without deferring to the request", async () => {
    listCoworkersMock.mockResolvedValue([{ id: "coworker-1" }]);
    getAllCoreAgentsMock.mockResolvedValue([{ id: "agent-1" }]);

    await expect(loadAgentsCoworkers()).resolves.toEqual([
      { id: "coworker-1" },
    ]);
    await expect(loadAgentsCatalog()).resolves.toEqual([{ id: "agent-1" }]);
    expect(connectionMock).not.toHaveBeenCalled();
  });

  // A failed read must not be kept in the prefetch, and a second failure on
  // the click must still render the page instead of its error boundary.
  it("renders a failed catalog read fresh, and empty when it fails again", async () => {
    expectConsole("warn", "[agents] agent catalog fetch failed");
    getAllCoreAgentsMock.mockRejectedValue(new Error("Core answered 503"));

    await expect(loadAgentsCatalog()).resolves.toEqual([]);
    expect(connectionMock).toHaveBeenCalledOnce();
  });

  it("renders an empty gallery when the coworkers fail twice", async () => {
    listCoworkersMock.mockRejectedValue(new Error("Core answered 503"));

    await expect(loadAgentsCoworkers()).resolves.toEqual([]);
    expect(connectionMock).toHaveBeenCalledOnce();
  });

  it("keeps the admitted Preprod identity through a fresh catalog fallback", async () => {
    getRequestNetworkMock.mockResolvedValue({ network: "preprod" });
    getAllCoreAgentsMock
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce([{ id: "same", name: "Preprod" }]);

    await expect(loadAgentsCatalog()).resolves.toEqual([
      { id: "same", name: "Preprod" },
    ]);
    expect(getAllCoreAgentsMock.mock.calls).toEqual([["preprod"], ["preprod"]]);
    expect(connectionMock).toHaveBeenCalledOnce();
  });

  it("keeps a failed Preprod fallback as an error", async () => {
    getRequestNetworkMock.mockResolvedValue({ network: "preprod" });
    expectConsole("warn", "[agents] agent catalog fetch failed");
    getAllCoreAgentsMock.mockRejectedValue(new Error("unavailable"));

    await expect(loadAgentsCatalog()).rejects.toThrow("unavailable");
    expect(getAllCoreAgentsMock.mock.calls).toEqual([["preprod"], ["preprod"]]);
  });

  // A Core 401 redirects to sign-in; the prefetch must carry it.
  // A redirect on the click's own read must reach the page as well, instead
  // of turning into an empty gallery.
  it("keeps a sign-in redirect from the fresh read", async () => {
    listCoworkersMock
      .mockRejectedValueOnce(new Error("Core answered 503"))
      .mockImplementation(async () => redirect("/signin"));

    await expect(loadAgentsCoworkers()).rejects.toThrow("NEXT_REDIRECT");
    expect(connectionMock).toHaveBeenCalledOnce();
  });

  it("keeps a sign-in redirect from the cached read", async () => {
    listCoworkersMock.mockImplementation(async () => redirect("/signin"));

    await expect(loadAgentsCoworkers()).rejects.toThrow("NEXT_REDIRECT");
    expect(connectionMock).not.toHaveBeenCalled();
  });

  it("loads Soko Bots management through private cache without deferring to connection", async () => {
    const management = { team: null, bots: [{ id: "bot-1" }], projects: [] };
    loadSokoBotsManagementMock.mockResolvedValue(management);

    await expect(loadAgentsBotManagement()).resolves.toEqual(management);
    expect(connectionMock).not.toHaveBeenCalled();
  });

  it("falls back to a fresh Soko Bots management read after a cached failure", async () => {
    loadSokoBotsManagementMock.mockRejectedValue(
      new Error("Core answered 503"),
    );

    await expect(loadAgentsBotManagement()).resolves.toEqual({
      team: null,
      bots: [],
      projects: null,
    });
    expect(connectionMock).toHaveBeenCalledOnce();
  });
});
