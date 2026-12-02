import { beforeEach, describe, expect, it, vi } from "vitest";

const getAgentJobsMock = vi.fn();
const getRequestNetworkMock = vi.fn();
vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
}));
const getJobByIdMock = vi.fn();

vi.mock("@/lib/clients/core.client", () => ({
  CoreApiRequestError: class CoreApiRequestError extends Error {
    status?: number;
    constructor(message: string, options?: { status?: number }) {
      super(message);
      this.status = options?.status;
    }
  },
  coreClient: {
    getAgentJobs: (...args: unknown[]) => getAgentJobsMock(...args),
    getJobById: (...args: unknown[]) => getJobByIdMock(...args),
  },
}));

describe("getCachedMyJobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("returns the first page only and does not walk nextCursor", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [
        { id: "job-newest", createdAt: "2024-01-03T00:00:00.000Z" },
        { id: "job-middle", createdAt: "2024-01-02T00:00:00.000Z" },
      ],
      meta: {
        pagination: {
          nextCursor: "cursor-2",
          total: 42,
        },
      },
    });

    const { getCachedMyJobs } = await import("./get-cached-my-jobs");
    const page = await getCachedMyJobs("agent-1");

    expect(getAgentJobsMock).toHaveBeenCalledTimes(1);
    expect(getAgentJobsMock).toHaveBeenCalledWith("agent-1", {
      limit: 20,
      scope: "owned",
    });
    expect(page.jobs.map((job: { id: string }) => job.id)).toEqual([
      "job-newest",
      "job-middle",
    ]);
    expect(page.nextCursor).toBe("cursor-2");
    expect(page.total).toBe(42);
  });

  it("returns an empty list when the first page is empty", async () => {
    getAgentJobsMock.mockResolvedValue({
      data: [],
      meta: {
        pagination: {
          nextCursor: null,
        },
      },
    });

    const { getCachedMyJobs } = await import("./get-cached-my-jobs");
    const page = await getCachedMyJobs("agent-1");

    expect(page.jobs).toEqual([]);
    expect(page.nextCursor).toBeNull();
    expect(getAgentJobsMock).toHaveBeenCalledTimes(1);
  });
});

describe("getOwnedAgentJobsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("passes cursor for load-more", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-older", createdAt: "2024-01-01T00:00:00.000Z" }],
      meta: {
        pagination: {
          nextCursor: null,
        },
      },
    });

    const { getOwnedAgentJobsPage } = await import("./get-cached-my-jobs");
    const page = await getOwnedAgentJobsPage("agent-1", "cursor-2");

    expect(getAgentJobsMock).toHaveBeenCalledWith("agent-1", {
      cursor: "cursor-2",
      limit: 20,
      scope: "owned",
    });
    expect(page.jobs.map((job: { id: string }) => job.id)).toEqual([
      "job-older",
    ]);
    expect(page.nextCursor).toBeNull();
  });
});

describe("getOwnedAgentJobsCount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("asks Core for one owned job and returns the total it counts", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-newest" }],
      meta: { pagination: { nextCursor: "job-newest", total: 3 } },
    });

    const { getOwnedAgentJobsCount } = await import("./get-cached-my-jobs");

    await expect(getOwnedAgentJobsCount("agent-1")).resolves.toBe(3);
    expect(getAgentJobsMock).toHaveBeenCalledWith("agent-1", {
      limit: 1,
      scope: "owned",
    });
  });

  it("returns 0 when the viewer has no jobs with the agent", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [],
      meta: { pagination: { nextCursor: null, total: 0 } },
    });

    const { getOwnedAgentJobsCount } = await import("./get-cached-my-jobs");

    await expect(getOwnedAgentJobsCount("agent-1")).resolves.toBe(0);
  });

  it.each([401, 403, 404])(
    "returns 0 when Core refuses the list with %i",
    async (status) => {
      const { CoreApiRequestError } = await import("@/lib/clients/core.client");
      getAgentJobsMock.mockRejectedValueOnce(
        new CoreApiRequestError("refused", { status }),
      );

      const { getOwnedAgentJobsCount } = await import("./get-cached-my-jobs");

      await expect(getOwnedAgentJobsCount("agent-1")).resolves.toBe(0);
    },
  );

  it("rethrows other Core failures", async () => {
    const { CoreApiRequestError } = await import("@/lib/clients/core.client");
    getAgentJobsMock.mockRejectedValueOnce(
      new CoreApiRequestError("down", { status: 500 }),
    );

    const { getOwnedAgentJobsCount } = await import("./get-cached-my-jobs");

    await expect(getOwnedAgentJobsCount("agent-1")).rejects.toThrow("down");
  });
});

describe("getLastKnownAgentName", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("names the agent through the viewer's newest own job", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-newest" }, { id: "job-older" }],
      meta: { pagination: { nextCursor: null, total: 2 } },
    });
    getJobByIdMock.mockResolvedValueOnce({
      data: {
        agent: {
          id: "agent-1",
          name: "Research",
          overrideName: "Web Research",
        },
      },
    });

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBe(
      "Web Research",
    );
    expect(getJobByIdMock).toHaveBeenCalledWith("job-newest");
  });

  it("knows no name when the viewer has no jobs with the agent", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [],
      meta: { pagination: { nextCursor: null, total: 0 } },
    });

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBeNull();
    expect(getJobByIdMock).not.toHaveBeenCalled();
  });

  it("ignores a job that belongs to another agent", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-newest" }],
      meta: { pagination: { nextCursor: null, total: 1 } },
    });
    getJobByIdMock.mockResolvedValueOnce({
      data: { agent: { id: "agent-2", name: "Other" } },
    });

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBeNull();
  });

  it("knows no name when Core refuses the jobs", async () => {
    const { CoreApiRequestError } = await import("@/lib/clients/core.client");
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-newest" }],
      meta: { pagination: { nextCursor: null, total: 1 } },
    });
    getJobByIdMock.mockRejectedValueOnce(
      new CoreApiRequestError("gone", { status: 404 }),
    );

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBeNull();
  });

  it("treats a blank agent name as no name", async () => {
    // Every job shows the agent's one current record, so all are blank.
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-newest" }, { id: "job-older" }],
      meta: { pagination: { nextCursor: null, total: 2 } },
    });
    getJobByIdMock.mockResolvedValue({
      data: { agent: { id: "agent-1", name: "   ", overrideName: " " } },
    });

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBeNull();
  });

  it("falls back to the base name when the override is blank", async () => {
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-newest" }],
      meta: { pagination: { nextCursor: null, total: 1 } },
    });
    getJobByIdMock.mockResolvedValueOnce({
      data: { agent: { id: "agent-1", name: " Research ", overrideName: " " } },
    });

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBe("Research");
  });

  it("reads an older job when the newer ones cannot be read", async () => {
    const { CoreApiRequestError } = await import("@/lib/clients/core.client");
    getAgentJobsMock.mockResolvedValueOnce({
      data: [{ id: "job-1" }, { id: "job-2" }, { id: "job-3" }],
      meta: { pagination: { nextCursor: null, total: 3 } },
    });
    // The same agent record behind every job; only access differs.
    getJobByIdMock.mockImplementation(async (jobId: string) => {
      if (jobId === "job-1") {
        throw new CoreApiRequestError("gone", { status: 404 });
      }
      if (jobId === "job-2") {
        throw new CoreApiRequestError("refused", { status: 403 });
      }
      return { data: { agent: { id: "agent-1", name: "Web Research" } } };
    });

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBe(
      "Web Research",
    );
    expect(getJobByIdMock.mock.calls.map(([id]) => id)).toEqual([
      "job-1",
      "job-2",
      "job-3",
    ]);
  });

  it("reads at most a few jobs, however many the viewer has", async () => {
    const { LAST_KNOWN_NAME_JOB_READS, getLastKnownAgentName } = await import(
      "./get-cached-my-jobs"
    );
    getAgentJobsMock.mockResolvedValueOnce({
      data: Array.from({ length: 20 }, (_, index) => ({ id: `job-${index}` })),
      meta: { pagination: { nextCursor: "job-19", total: 45 } },
    });
    const { CoreApiRequestError } = await import("@/lib/clients/core.client");
    getJobByIdMock.mockRejectedValue(
      new CoreApiRequestError("refused", { status: 403 }),
    );

    await expect(getLastKnownAgentName("agent-1")).resolves.toBeNull();
    expect(getJobByIdMock).toHaveBeenCalledTimes(LAST_KNOWN_NAME_JOB_READS);
  });

  it("knows no name when the jobs list fails", async () => {
    getAgentJobsMock.mockRejectedValueOnce(new Error("down"));

    const { getLastKnownAgentName } = await import("./get-cached-my-jobs");

    await expect(getLastKnownAgentName("agent-1")).resolves.toBeNull();
    expect(getJobByIdMock).not.toHaveBeenCalled();
  });
});

it.each(["mainnet", "preprod"] as const)(
  "refuses pagination when the expected %s Network is stale",
  async (network) => {
    getAgentJobsMock.mockClear();
    getRequestNetworkMock.mockResolvedValue({
      network: network === "mainnet" ? "preprod" : "mainnet",
      workspaceId: null,
    });
    const { getOwnedAgentJobsPage } = await import("./get-cached-my-jobs");
    await expect(
      getOwnedAgentJobsPage("agent", "cursor", network),
    ).rejects.toMatchObject({ digest: "QUERY_NETWORK_CHANGED" });
    expect(getAgentJobsMock).not.toHaveBeenCalled();
  },
);
