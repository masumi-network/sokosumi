import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionMock = vi.fn();
const getRequestNetworkMock = vi.fn();
const getNotFoundOfferNetworkMock = vi.fn();
vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
  getNotFoundOfferNetwork: (...args: unknown[]) =>
    getNotFoundOfferNetworkMock(...args),
}));
const getAgentByIdMock = vi.fn();
const getJobByIdMock = vi.fn();
const setQueryDataMock = vi.fn();
const notFoundMock = vi.fn(() => {
  throw new Error("notFound");
});

class MockCoreApiRequestError extends Error {
  status?: number;

  constructor(message: string, options?: { status?: number }) {
    super(message);
    this.name = "CoreApiRequestError";
    this.status = options?.status;
  }
}

const getWorkspaceAccessMock = vi.fn();

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: getSessionMock,
}));

vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getWorkspaceAccess: (...args: unknown[]) => getWorkspaceAccessMock(...args),
  },
}));

vi.mock("@/lib/clients/core.client", () => ({
  CoreApiRequestError: MockCoreApiRequestError,
  coreClient: {
    getAgentById: (...args: unknown[]) => getAgentByIdMock(...args),
    getJobById: (...args: unknown[]) => getJobByIdMock(...args),
  },
}));

vi.mock("next/navigation", () => ({
  notFound: notFoundMock,
}));

vi.mock("@tanstack/react-query", () => ({
  dehydrate: vi.fn(() => "dehydrated-state"),
}));

vi.mock("@/lib/services/project.service", () => ({
  projectService: {
    getProjectById: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock("@/queries/jobs", () => ({
  getJobQueryKey: (jobId: string, network = "mainnet") =>
    network === "preprod"
      ? ["network", "preprod", "jobs", jobId]
      : ["jobs", jobId],
}));
vi.mock("@/queries/get-query-client", () => ({
  getQueryClient: () => ({
    setQueryData: setQueryDataMock,
  }),
}));

describe("loadJobDetails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    getRequestNetworkMock.mockResolvedValue({
      network: "mainnet",
      workspaceId: null,
    });
    getNotFoundOfferNetworkMock.mockResolvedValue(null);
    getWorkspaceAccessMock.mockResolvedValue({
      hasPersonalWorkspace: true,
    });
  });

  it.each(["mainnet", "preprod"] as const)(
    "seeds workspace-visible %s jobs in read-only mode",
    async (network) => {
      getRequestNetworkMock.mockResolvedValue({
        network,
        workspaceId: network === "preprod" ? "workspace" : null,
      });
      getSessionMock.mockResolvedValue({
        user: { id: "user-1", name: "Ada Lovelace" },
        session: { activeOrganizationId: "org-1" },
      });
      getAgentByIdMock.mockResolvedValue({ data: { id: "agent-1" } });
      getJobByIdMock.mockResolvedValue({
        data: {
          id: "job-1",
          agent: { id: "agent-1" },
          ownerId: "other-user",
        },
      });

      const { loadJobDetails } = await import("./load-job-details");
      const result = await loadJobDetails({
        agentId: "agent-1",
        jobId: "job-1",
      });

      expect(setQueryDataMock).toHaveBeenCalledWith(
        network === "preprod"
          ? ["network", "preprod", "jobs", "job-1"]
          : ["jobs", "job-1"],
        {
          id: "job-1",
          agent: { id: "agent-1" },
          ownerId: "other-user",
        },
      );
      expect(result).toMatchObject({
        job: {
          id: "job-1",
        },
        readOnly: true,
        activeOrganizationId: "org-1",
        dehydratedState: "dehydrated-state",
        personalWorkspaceLabel: "Ada Lovelace",
        hasPersonalWorkspace: true,
      });
    },
  );

  it("returns owned jobs without read-only mode", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "user-1" },
      session: { activeOrganizationId: "org-1" },
    });
    getAgentByIdMock.mockResolvedValue({ data: { id: "agent-1" } });
    getJobByIdMock.mockResolvedValue({
      data: {
        id: "job-1",
        agent: { id: "agent-1" },
        ownerId: "user-1",
      },
    });

    const { loadJobDetails } = await import("./load-job-details");
    const result = await loadJobDetails({ agentId: "agent-1", jobId: "job-1" });

    expect(setQueryDataMock).toHaveBeenCalledWith(["jobs", "job-1"], {
      id: "job-1",
      agent: { id: "agent-1" },
      ownerId: "user-1",
    });
    expect(result).toMatchObject({
      job: {
        id: "job-1",
      },
      readOnly: false,
      activeOrganizationId: "org-1",
      dehydratedState: "dehydrated-state",
      personalWorkspaceLabel: null,
    });
  });

  it("opens a job without an Owner to the viewer", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "user-1" },
      session: { activeOrganizationId: "org-1" },
    });
    getAgentByIdMock.mockResolvedValue({ data: { id: "agent-1" } });
    getJobByIdMock.mockResolvedValue({
      data: { id: "job-1", agent: { id: "agent-1" }, ownerId: null },
    });

    const { loadJobDetails } = await import("./load-job-details");
    const result = await loadJobDetails({ agentId: "agent-1", jobId: "job-1" });

    expect(result).toMatchObject({ readOnly: false });
  });

  it("calls notFound when core reports a missing job and Preprod is not permitted", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "user-1" },
      session: { activeOrganizationId: "org-1" },
    });
    getAgentByIdMock.mockResolvedValue({ data: { id: "agent-1" } });
    getJobByIdMock.mockRejectedValue(
      new MockCoreApiRequestError("Job not found", { status: 404 }),
    );

    const { loadJobDetails } = await import("./load-job-details");

    await expect(
      loadJobDetails({ agentId: "agent-1", jobId: "job-1" }),
    ).rejects.toThrow("notFound");
    expect(notFoundMock).toHaveBeenCalled();
    expect(setQueryDataMock).not.toHaveBeenCalled();
  });

  it.each(["mainnet", "preprod"] as const)(
    "returns a cross-Network offer marker on %s when a job is missing and Preprod is permitted",
    async (network) => {
      getRequestNetworkMock.mockResolvedValue({
        network,
        workspaceId: network === "preprod" ? "workspace" : null,
      });
      getNotFoundOfferNetworkMock.mockResolvedValue(network);
      getSessionMock.mockResolvedValue({
        user: { id: "user-1" },
        session: { activeOrganizationId: "org-1" },
      });
      getJobByIdMock.mockRejectedValue(
        new MockCoreApiRequestError("Job not found", { status: 404 }),
      );

      const { loadJobDetails } = await import("./load-job-details");
      await expect(
        loadJobDetails({ agentId: "agent-1", jobId: "job-1" }),
      ).resolves.toEqual({ notFoundOnNetwork: true, network });
      expect(notFoundMock).not.toHaveBeenCalled();
      expect(setQueryDataMock).not.toHaveBeenCalled();
    },
  );

  it.each([401, 403, 500])(
    "propagates Core %i errors instead of mapping them to a cross-Network offer",
    async (status) => {
      const error = new MockCoreApiRequestError(`Core error ${status}`, {
        status,
      });
      getNotFoundOfferNetworkMock.mockResolvedValue("mainnet");
      getSessionMock.mockResolvedValue({
        user: { id: "user-1" },
        session: { activeOrganizationId: "org-1" },
      });
      getJobByIdMock.mockRejectedValue(error);

      const { loadJobDetails } = await import("./load-job-details");
      await expect(
        loadJobDetails({ agentId: "agent-1", jobId: "job-1" }),
      ).rejects.toBe(error);
      expect(notFoundMock).not.toHaveBeenCalled();
      expect(getNotFoundOfferNetworkMock).not.toHaveBeenCalled();
      expect(setQueryDataMock).not.toHaveBeenCalled();
    },
  );
});
