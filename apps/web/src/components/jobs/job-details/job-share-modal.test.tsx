import type { Job } from "@sokosumi/core-client";
import { SokosumiJobStatus } from "@sokosumi/core-client";
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import JobShareModal from "@/components/jobs/job-details/job-share-modal";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { networkQueryKey } from "@/lib/network/network-query-key";

const { MockCoreApiRequestError } = vi.hoisted(() => {
  class MockCoreApiRequestError extends Error {
    status?: number;

    constructor(message: string, options?: { status?: number }) {
      super(message);
      this.name = "CoreApiRequestError";
      this.status = options?.status;
    }
  }

  return { MockCoreApiRequestError };
});

const routerPushMock = vi.fn();
const setQueryDataMock = vi.fn();
const liveCache = vi.hoisted(() => ({ current: null as QueryClient | null }));
const toastSuccessMock = vi.fn();
const toastErrorMock = vi.fn();
const putJobShareMock = vi.fn();
const deleteJobShareMock = vi.fn();

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: routerPushMock,
  }),
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () =>
    liveCache.current ?? {
      setQueryData: (...args: unknown[]) => setQueryDataMock(...args),
    },
}));

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

vi.mock("@/lib/clients/core.browser.client", () => ({
  CoreApiRequestError: MockCoreApiRequestError,
  coreClient: {
    putJobShare: (...args: unknown[]) => putJobShareMock(...args),
    deleteJobShare: (...args: unknown[]) => deleteJobShareMock(...args),
  },
}));

// The real @/queries barrel reaches the `getJob` server action and its
// server-only auth/env imports; the modal only needs the query key.
vi.mock("@/queries/jobs", () => ({
  getJobQueryKey: (jobId: string, network: "mainnet" | "preprod" = "mainnet") =>
    networkQueryKey(network, ["jobs", jobId]),
}));

function createJob(overrides: Partial<Job>): Job {
  const owner = {
    id: "user-1",
    name: "User",
    image: null as string | null,
  };

  return {
    id: "job-1",
    creator: null,
    name: "Job name",
    createdAt: new Date("2026-02-13T10:00:00.000Z"),
    updatedAt: new Date("2026-02-13T10:00:00.000Z"),
    completedAt: null,
    status: SokosumiJobStatus.PROCESSING,
    jobType: "FREE",
    agentId: "agent-1",
    ownerId: owner.id,
    owner,
    userId: owner.id,
    organizationId: null,
    organization: null,
    projectId: null,
    agentJobId: "agent-job-1",
    identifierFromPurchaser: null,
    share: null,
    taskId: null,
    events: [],
    credits: 0,
    input: null,
    inputHash: null,
    inputSchema: null,
    result: null,
    resultHash: null,
    user: owner,
    workspace: {
      id: "workspace-1",
      organizationId: null,
      organization: null,
    },
    agent: {
      id: "agent-1",
      name: "Agent",
    },
    ...overrides,
    jobStatusSettled: overrides?.jobStatusSettled ?? false,
  };
}

describe("JobShareModal", () => {
  beforeEach(() => {
    liveCache.current = null;
    vi.clearAllMocks();
  });

  it("shows only public and private sharing options", () => {
    render(<JobShareModal open onOpenChange={vi.fn()} job={createJob({})} />);

    expect(screen.getByText("publicAccessTitle")).toBeInTheDocument();
    expect(screen.getByText("privateAccessTitle")).toBeInTheDocument();
    expect(
      screen.queryByText("organizationAccessTitle"),
    ).not.toBeInTheDocument();
  });

  it("enables public sharing and then shows search indexing controls", async () => {
    putJobShareMock.mockResolvedValue({
      id: "share-1",
      jobId: "job-1",
      token: "public-token",
      allowSearchIndexing: true,
      createdAt: new Date("2026-02-13T10:00:00.000Z"),
      updatedAt: new Date("2026-02-13T10:00:00.000Z"),
    });

    render(<JobShareModal open onOpenChange={vi.fn()} job={createJob({})} />);

    fireEvent.click(screen.getByText("publicAccessTitle"));

    await waitFor(() => {
      expect(putJobShareMock).toHaveBeenCalledWith("job-1", {
        allowSearchIndexing: true,
      });
    });

    expect(setQueryDataMock).toHaveBeenCalledWith(
      ["jobs", "job-1"],
      expect.any(Function),
    );

    expect(screen.getByText("allowSearchIndexing")).toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "http://localhost:3000/share/public-token",
      }),
    ).toBeInTheDocument();
  });

  it("updates search indexing for public shares", async () => {
    putJobShareMock.mockResolvedValue({
      id: "share-1",
      jobId: "job-1",
      token: "public-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-02-13T10:00:00.000Z"),
      updatedAt: new Date("2026-02-13T10:00:00.000Z"),
    });

    render(
      <JobShareModal
        open
        onOpenChange={vi.fn()}
        job={createJob({
          share: {
            id: "share-1",
            jobId: "job-1",
            token: "public-token",
            allowSearchIndexing: true,
            createdAt: new Date("2026-02-13T10:00:00.000Z"),
            updatedAt: new Date("2026-02-13T10:00:00.000Z"),
          },
        })}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox"));

    await waitFor(() => {
      expect(putJobShareMock).toHaveBeenCalledWith("job-1", {
        allowSearchIndexing: false,
      });
    });

    expect(setQueryDataMock).toHaveBeenCalledWith(
      ["jobs", "job-1"],
      expect.any(Function),
    );
  });

  it("shows the indexing choice at once and takes it back when the save fails", async () => {
    let fail = (_: unknown) => {};
    putJobShareMock.mockReturnValueOnce(
      new Promise((_, reject) => void (fail = reject)),
    );
    render(
      <JobShareModal
        open
        onOpenChange={vi.fn()}
        job={createJob({
          share: {
            id: "share-1",
            jobId: "job-1",
            token: "public-token",
            allowSearchIndexing: true,
            createdAt: new Date("2026-02-13T10:00:00.000Z"),
            updatedAt: new Date("2026-02-13T10:00:00.000Z"),
          },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByRole("checkbox").parentElement).toHaveAttribute(
      "aria-busy",
      "true",
    );
    fail(new Error("offline"));
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    expect(toastErrorMock).toHaveBeenCalledWith("Error.searchIndexing");
    expect(screen.getByRole("checkbox").parentElement).not.toHaveAttribute(
      "aria-busy",
    );
    expect(setQueryDataMock).not.toHaveBeenCalled();
  });

  it("keeps what Core saved when a step after the save throws", async () => {
    putJobShareMock.mockResolvedValueOnce({
      id: "share-1",
      jobId: "job-1",
      token: "public-token",
      allowSearchIndexing: false,
      createdAt: new Date("2026-02-13T10:00:00.000Z"),
      updatedAt: new Date("2026-02-13T10:00:00.000Z"),
    });
    setQueryDataMock.mockImplementationOnce(() => {
      throw new Error("cache failed");
    });
    render(
      <JobShareModal
        open
        onOpenChange={vi.fn()}
        job={createJob({
          share: {
            id: "share-1",
            jobId: "job-1",
            token: "public-token",
            allowSearchIndexing: true,
            createdAt: new Date("2026-02-13T10:00:00.000Z"),
            updatedAt: new Date("2026-02-13T10:00:00.000Z"),
          },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(toastErrorMock).toHaveBeenCalledWith("Error.share");
  });

  it("removes public sharing without refreshing the page", async () => {
    deleteJobShareMock.mockResolvedValue(undefined);

    render(
      <JobShareModal
        open
        onOpenChange={vi.fn()}
        job={createJob({
          share: {
            id: "share-1",
            jobId: "job-1",
            token: "public-token",
            allowSearchIndexing: true,
            createdAt: new Date("2026-02-13T10:00:00.000Z"),
            updatedAt: new Date("2026-02-13T10:00:00.000Z"),
          },
        })}
      />,
    );

    fireEvent.click(screen.getByText("privateAccessTitle"));

    await waitFor(() => {
      expect(deleteJobShareMock).toHaveBeenCalledWith("job-1");
    });

    expect(setQueryDataMock).toHaveBeenCalledWith(
      ["jobs", "job-1"],
      expect.any(Function),
    );
  });

  it("keeps public access selected when it is already public", async () => {
    render(
      <JobShareModal
        open
        onOpenChange={vi.fn()}
        job={createJob({
          share: {
            id: "share-1",
            jobId: "job-1",
            token: "public-token",
            allowSearchIndexing: true,
            createdAt: new Date("2026-02-13T10:00:00.000Z"),
            updatedAt: new Date("2026-02-13T10:00:00.000Z"),
          },
        })}
      />,
    );

    fireEvent.click(screen.getByText("publicAccessTitle"));

    await waitFor(() => {
      expect(putJobShareMock).not.toHaveBeenCalled();
    });
  });

  it("routes unauthenticated share errors to the login toast action", async () => {
    putJobShareMock.mockRejectedValue(
      new MockCoreApiRequestError("Unauthorized", { status: 401 }),
    );

    render(<JobShareModal open onOpenChange={vi.fn()} job={createJob({})} />);

    fireEvent.click(screen.getByText("publicAccessTitle"));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("Errors.unauthenticated", {
        action: {
          label: "Errors.unauthenticatedAction",
          onClick: expect.any(Function),
        },
      });
    });
  });
});

it("patches only the original Preprod share when its write settles after a Network change", async () => {
  const share = {
    id: "share",
    jobId: "job-1",
    token: "token",
    allowSearchIndexing: true,
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
  };
  const job = createJob({ share });
  const client = new QueryClient();
  liveCache.current = client;
  const main = ["jobs", job.id];
  const preprod = ["network", "preprod", ...main];
  client.setQueryData(main, job);
  client.setQueryData(preprod, job);
  const held = Promise.withResolvers<typeof share>();
  putJobShareMock.mockReturnValueOnce(held.promise);
  const view = render(
    <CoreNetworkProvider network="preprod">
      <JobShareModal open onOpenChange={vi.fn()} job={job} />
    </CoreNetworkProvider>,
  );
  fireEvent.click(screen.getByRole("checkbox"));
  view.rerender(
    <CoreNetworkProvider network="mainnet">
      <JobShareModal open onOpenChange={vi.fn()} job={job} />
    </CoreNetworkProvider>,
  );
  await act(async () => held.resolve({ ...share, allowSearchIndexing: false }));
  expect(client.getQueryData<Job>(preprod)?.share?.allowSearchIndexing).toBe(
    false,
  );
  expect(client.getQueryData<Job>(main)?.share?.allowSearchIndexing).toBe(true);
  view.unmount();
  client.clear();
  liveCache.current = null;
});
