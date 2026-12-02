import { beforeEach, describe, expect, it, vi } from "vitest";

const getJobByIdMock = vi.fn();
const getRequestNetworkMock = vi.fn();
vi.mock("@/lib/network/request-network.server", () => ({
  getRequestNetwork: () => getRequestNetworkMock(),
}));

class MockCoreApiRequestError extends Error {
  status?: number;

  constructor(message: string, options?: { status?: number }) {
    super(message);
    this.name = "CoreApiRequestError";
    this.status = options?.status;
  }
}

vi.mock("@/lib/clients/core.client", () => ({
  CoreApiRequestError: MockCoreApiRequestError,
  coreClient: {
    getJobById: (...args: unknown[]) => getJobByIdMock(...args),
  },
}));

// Pass-through session middleware: the action body runs with an injected
// session, mirroring the production `withSession` behaviour.
vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    <TParams extends Record<string, unknown>, TResult>(
      handler: (params: TParams) => Promise<TResult>,
    ) =>
    async (params: TParams) =>
      await handler({
        ...params,
        session: { user: { id: "user-1" } },
      } as TParams),
}));

describe("getJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the core job as-is with Date fields intact", async () => {
    // The core `Job` DTO carries no bigint (credits is a number); the bigint
    // `cents` field left the payload together with the Prisma-derived
    // `JobSummary` type. Dates are revived by the generated client
    // transformers and must survive the server-action boundary.
    const coreJob = {
      id: "job-1",
      credits: 42,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      events: [],
    };
    getJobByIdMock.mockResolvedValue({ data: coreJob });

    const { getJob } = await import("./get-job.action");
    const result = await getJob({ jobId: "job-1" });

    expect(getJobByIdMock).toHaveBeenCalledWith("job-1");
    expect(result).toBe(coreJob);
    expect(result.createdAt).toBeInstanceOf(Date);
    expect(typeof result.credits).toBe("number");
  });

  it("throws UnAuthenticatedError when core responds 401", async () => {
    getJobByIdMock.mockRejectedValue(
      new MockCoreApiRequestError("unauthorized", { status: 401 }),
    );

    const { getJob } = await import("./get-job.action");
    const { UnAuthenticatedError } = await import("@/lib/auth/errors");

    await expect(getJob({ jobId: "job-1" })).rejects.toBeInstanceOf(
      UnAuthenticatedError,
    );
  });

  it("throws a not-found error when core responds 403", async () => {
    getJobByIdMock.mockRejectedValue(
      new MockCoreApiRequestError("forbidden", { status: 403 }),
    );

    const { getJob } = await import("./get-job.action");

    await expect(getJob({ jobId: "job-1" })).rejects.toThrow("Job not found");
  });

  it("throws a not-found error when core responds 404", async () => {
    getJobByIdMock.mockRejectedValue(
      new MockCoreApiRequestError("not found", { status: 404 }),
    );

    const { getJob } = await import("./get-job.action");

    await expect(getJob({ jobId: "job-1" })).rejects.toThrow("Job not found");
  });

  it("rethrows unexpected errors unchanged", async () => {
    const failure = new Error("boom");
    getJobByIdMock.mockRejectedValue(failure);

    const { getJob } = await import("./get-job.action");

    await expect(getJob({ jobId: "job-1" })).rejects.toBe(failure);
  });
});

it.each(["mainnet", "preprod"] as const)(
  "refuses an outdated expected %s Network before fetching",
  async (network) => {
    getJobByIdMock.mockClear();
    getRequestNetworkMock.mockResolvedValue({
      network: network === "mainnet" ? "preprod" : "mainnet",
      workspaceId: null,
    });
    const { getJob } = await import("./get-job.action");
    await expect(
      getJob({ jobId: "same-job", expectedNetwork: network }),
    ).rejects.toMatchObject({ digest: "QUERY_NETWORK_CHANGED" });
    expect(getJobByIdMock).not.toHaveBeenCalled();
  },
);
