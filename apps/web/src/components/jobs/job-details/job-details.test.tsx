import type { Job } from "@sokosumi/core-client";
import { SokosumiJobStatus } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import JobDetails from "@/components/jobs/job-details/job-details";

const useSessionMock = vi.fn();
const useQueryMock = vi.fn();
const invalidateQueriesMock = vi.fn();
const getJobQueryOptionsMock = vi.fn();
const getJobQueryKeyMock = vi.fn();
const jobDetailsViewMock = vi.fn();

let useChannelHandler:
  | ((message: { name: string; data: unknown }) => void)
  | null = null;
let attachedChannelName: string | null = null;

vi.mock("@/lib/ably/realtime-channel-environment", () => ({
  getRealtimeChannelEnvironment: () => ({
    network: "Mainnet",
    vercelEnv: "production",
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: (...args: unknown[]) => useSessionMock(...args),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useQueryClient: () => ({
    invalidateQueries: (...args: unknown[]) => invalidateQueriesMock(...args),
  }),
}));

vi.mock("ably/react", () => ({
  ChannelProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="channel-provider">{children}</div>
  ),
  useChannel: (
    channelName: string,
    _eventName: string,
    handler: (message: { name: string; data: unknown }) => void,
  ) => {
    attachedChannelName = channelName;
    useChannelHandler = handler;
  },
}));

const lazyAblyProviderMock = vi.fn(
  ({ children }: { children: React.ReactNode }): React.ReactNode => (
    <>{children}</>
  ),
);

vi.mock("@/contexts/lazy-ably-provider", () => ({
  default: (props: { children: React.ReactNode }) =>
    lazyAblyProviderMock(props),
}));

vi.mock("@/queries/jobs", () => ({
  getJobQueryKey: (...args: unknown[]) => getJobQueryKeyMock(...args),
  getJobQueryOptions: (...args: unknown[]) => getJobQueryOptionsMock(...args),
}));

vi.mock("@/components/jobs/job-details/job-details-view", () => ({
  default: (props: unknown) => {
    jobDetailsViewMock(props);
    return <div data-testid="job-details-presenter" />;
  },
}));

function createJob(overrides?: Partial<Job>): Job {
  const owner = {
    id: "user-1",
    name: "Ada Lovelace",
    image: null as string | null,
  };

  return {
    id: "job-1",
    creator: null,
    createdAt: new Date("2026-03-26T10:00:00.000Z"),
    updatedAt: new Date("2026-03-26T10:05:00.000Z"),
    completedAt: null,
    agentId: "agent-1",
    ownerId: owner.id,
    owner,
    userId: owner.id,
    organizationId: null,
    organization: null,
    projectId: null,
    taskId: null,
    name: "Initial Job",
    jobType: "FREE",
    status: SokosumiJobStatus.PROCESSING,
    credits: 0,
    onChainStatus: null,
    onChainTransactionHash: null,
    result: null,
    resultHash: null,
    input: null,
    inputHash: null,
    inputSchema: null,
    agentJobId: "agent-job-1",
    identifierFromPurchaser: null,
    share: null,
    events: [],
    user: owner,
    workspace: {
      id: "workspace-1",
      organizationId: null,
      organization: null,
    },
    agent: {
      id: "agent-1",
      name: "Research Agent",
      overrideName: null,
      icon: null,
      image: null,
      overrideImage: null,
      legalPrivacyPolicy: null,
      overrideLegalPrivacyPolicy: null,
      legalTerms: null,
      overrideLegalTerms: null,
      legalDpa: null,
      overrideLegalDpa: null,
      legalOther: null,
      overrideLegalOther: null,
    },
    ...overrides,
    jobStatusSettled: overrides?.jobStatusSettled ?? false,
  };
}

describe("JobDetails", () => {
  beforeEach(() => {
    lazyAblyProviderMock.mockReset();
    invalidateQueriesMock.mockReset();
    attachedChannelName = null;
    lazyAblyProviderMock.mockImplementation(
      ({ children }: { children: React.ReactNode }): React.ReactNode => (
        <>{children}</>
      ),
    );
  });

  it("keeps job details visible while LazyAblyProvider is still loading", () => {
    lazyAblyProviderMock.mockImplementation((): React.ReactNode => null);

    const session = {
      user: { id: "user-1" },
    };
    const initialJob = createJob();

    useSessionMock.mockReturnValue({ data: session });
    getJobQueryOptionsMock.mockReturnValue({});
    useQueryMock.mockReturnValue({ data: initialJob });

    render(<JobDetails job={initialJob} />);

    expect(screen.getByTestId("job-details-presenter")).toBeInTheDocument();
    expect(screen.queryByTestId("channel-provider")).not.toBeInTheDocument();
  });

  it("privately refetches and passes the latest job into the presenter", () => {
    const session = {
      user: { id: "user-1" },
    };
    const initialJob = createJob();
    const refreshedJob = createJob({ name: "Refetched Job" });

    useSessionMock.mockReturnValue({ data: session });
    getJobQueryOptionsMock.mockReturnValue({ staleTime: 1000 });
    useQueryMock.mockReturnValue({ data: refreshedJob });

    render(
      <JobDetails
        job={initialJob}
        readOnly
        className="w-full"
        showAgentHeader={false}
        hasPersonalWorkspace
      />,
    );

    expect(getJobQueryOptionsMock).toHaveBeenCalledWith(
      "job-1",
      session,
      "mainnet",
    );
    expect(useQueryMock).toHaveBeenCalledWith({
      staleTime: 1000,
      enabled: true,
      initialData: initialJob,
    });
    expect(jobDetailsViewMock).toHaveBeenCalledWith({
      job: refreshedJob,
      readOnly: true,
      className: "w-full",
      showAgentHeader: false,
      hasPersonalWorkspace: true,
    });
    expect(screen.getByTestId("channel-provider")).toBeInTheDocument();
  });

  it("invalidates the private job query when a matching realtime update arrives", () => {
    const session = {
      user: { id: "user-1" },
    };
    const initialJob = createJob();

    useSessionMock.mockReturnValue({ data: session });
    getJobQueryOptionsMock.mockReturnValue({});
    getJobQueryKeyMock.mockReturnValue(["jobs", "job-1"]);
    useQueryMock.mockReturnValue({ data: initialJob });

    render(<JobDetails job={initialJob} />);

    act(() => {
      useChannelHandler?.({
        name: "job_status_data",
        data: {
          jobId: "job-1",
          jobStatus: "completed",
          jobStatusSettled: true,
        },
      });
    });

    expect(invalidateQueriesMock).toHaveBeenCalledWith({
      queryKey: ["jobs", "job-1"],
    });
  });

  it("attaches the Job's Workspace channel on Mainnet and ignores another Job's event", () => {
    const initialJob = createJob();

    useSessionMock.mockReturnValue({ data: { user: { id: "user-1" } } });
    getJobQueryOptionsMock.mockReturnValue({});
    useQueryMock.mockReturnValue({ data: initialJob });

    render(<JobDetails job={initialJob} />);

    expect(attachedChannelName).toBe(
      "agent_jobs:mainnet:workspace_workspace-1:user_user-1",
    );

    act(() => {
      useChannelHandler?.({
        name: "job_status_data",
        data: {
          jobId: "job-of-another-agent",
          jobStatus: "completed",
          jobStatusSettled: true,
        },
      });
    });

    expect(invalidateQueriesMock).not.toHaveBeenCalled();
  });
});
