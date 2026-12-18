import type { Job } from "@sokosumi/core-client";
import { SokosumiJobStatus } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { JobMetaDetails } from "@/components/jobs/job-details/job-meta-details";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
  useFormatter: () => ({
    dateTime: () => "Mar 27, 10:00 AM",
    number: (value: number) => value.toLocaleString("en-US"),
  }),
}));

const deployment = vi.hoisted(() => ({ network: "Preprod" }));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({
    NEXT_PUBLIC_NETWORK: deployment.network,
  }),
}));

vi.mock("@/components/copyable-value", () => ({
  CopyableValue: ({ value }: { value: string }) => <span>{value}</span>,
}));

vi.mock("@/components/jobs/job-status-badge", () => ({
  JobStatusBadge: () => <span>status</span>,
}));

vi.mock("@/components/middle-truncate", () => ({
  MiddleTruncate: ({ text }: { text: string }) => <span>{text}</span>,
}));

function createJob(overrides: Partial<Job> = {}): Job {
  const owner = {
    id: "user-1",
    name: "User",
    image: null as string | null,
  };

  return {
    id: "job-1",
    creator: null,
    name: "Job name",
    createdAt: new Date("2026-03-27T10:00:00.000Z"),
    updatedAt: new Date("2026-03-27T10:00:00.000Z"),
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
    taskId: null,
    agentJobId: "agent-job-1",
    identifierFromPurchaser: null,
    share: null,
    events: [],
    credits: 0,
    onChainStatus: null,
    onChainTransactionHash: null,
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

describe("JobMetaDetails", () => {
  it.each([
    ["mainnet", "Preprod", "https://cardanoscan.io/transaction/tx-123"],
    ["preprod", "Mainnet", "https://preprod.cardanoscan.io/transaction/tx-123"],
    [undefined, "Preprod", "https://cardanoscan.io/transaction/tx-123"],
  ] as const)(
    "links Network %s independently of deployment %s",
    (network, configured, href) => {
      deployment.network = configured;
      render(
        <JobMetaDetails
          job={createJob({ network, onChainTransactionHash: "tx-123" })}
        />,
      );
      const link = screen.getByRole("link", { name: "tx-123" });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noreferrer");
    },
  );

  it.each(["mainnet", "preprod", undefined] as const)(
    "renders no explorer link without a hash on %s",
    (network) => {
      render(<JobMetaDetails job={createJob({ network })} />);
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(screen.getAllByText("—")).toHaveLength(2);
    },
  );

  it("shows credits from the job payload without requiring transaction data", () => {
    render(<JobMetaDetails job={createJob({ credits: 5 })} />);

    expect(screen.getByText("credits")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
  });

  it("groups credit counts through the locale number formatter", () => {
    render(<JobMetaDetails job={createJob({ credits: 1500 })} />);

    expect(screen.getByText("1,500")).toBeInTheDocument();
  });

  it("hides the credits row when the job cost is zero", () => {
    render(<JobMetaDetails job={createJob({ credits: 0 })} />);

    expect(screen.queryByText("credits")).not.toBeInTheDocument();
  });

  it("appends Preprod not-charged copy on Preprod jobs with credits and keeps Mainnet bare", () => {
    const { rerender } = render(
      <JobMetaDetails job={createJob({ network: "preprod", credits: 1500 })} />,
    );

    expect(screen.getByText("preprodCredits 1,500")).toBeInTheDocument();

    rerender(
      <JobMetaDetails job={createJob({ network: "preprod", credits: 0 })} />,
    );
    expect(screen.getByText("preprodNotCharged")).toBeInTheDocument();

    rerender(
      <JobMetaDetails job={createJob({ network: "mainnet", credits: 1500 })} />,
    );
    expect(screen.getByText("1,500")).toBeInTheDocument();
    expect(screen.queryByText(/preprod/)).not.toBeInTheDocument();
  });

  it("omits the project link when projectId is missing", () => {
    render(
      <JobMetaDetails
        job={createJob({ projectId: null })}
        projectName="Orphan Project"
      />,
    );

    expect(screen.queryByText("Orphan Project")).not.toBeInTheDocument();
  });
});
