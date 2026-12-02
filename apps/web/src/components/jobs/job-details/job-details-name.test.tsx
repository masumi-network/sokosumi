import type { Job, SokosumiNetwork } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";
import JobDetailsName, {
  useJobDetailsNameController,
} from "@/components/jobs/job-details/job-details-name";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { updateJobName } from "@/lib/actions/job/action";
import { getJobQueryKey } from "@/queries/jobs";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/actions/errors/error-codes/common", () => ({
  CommonErrorCode: {
    UNAUTHENTICATED: "UNAUTHENTICATED",
    UNAUTHORIZED: "UNAUTHORIZED",
  },
}));
vi.mock("@/lib/actions/errors/error-codes/job", () => ({
  JobErrorCode: {
    JOB_NOT_FOUND: "JOB_NOT_FOUND",
  },
}));
vi.mock("@/lib/actions/job/action", () => ({
  updateJobName: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/actions/job/get-job.action", () => ({ getJob: vi.fn() }));

function TestHarness({ editing = false }: { editing?: boolean }) {
  const form = useForm({
    defaultValues: {
      name: "Shared Job",
    },
  });

  return (
    <JobDetailsName
      editing={editing}
      name="Shared Job"
      form={form}
      handleSubmit={vi.fn()}
      handleCancel={vi.fn()}
    />
  );
}

describe("JobDetailsName", () => {
  it("renders only the job name in view mode", () => {
    render(<TestHarness />);

    expect(screen.getByText("Shared Job")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders the inline form only while editing", () => {
    render(<TestHarness editing />);

    expect(
      screen.getByPlaceholderText("Form.Name.placeholder"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "save",
      }),
    ).toBeInTheDocument();
  });
});

describe("useJobDetailsNameController", () => {
  it("writes the new name to the job query, which the page reads", async () => {
    vi.mocked(updateJobName).mockResolvedValue({ ok: true, value: undefined });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Number.POSITIVE_INFINITY },
        mutations: { gcTime: Number.POSITIVE_INFINITY },
      },
    });
    const job = { id: "job-1", name: "Old name" } as Job;
    queryClient.setQueryData(getJobQueryKey(job.id), job);

    const { result } = renderHook(() => useJobDetailsNameController(job), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });

    await act(async () => result.current.submit({ name: "New name" }));

    expect(queryClient.getQueryData<Job>(getJobQueryKey(job.id))?.name).toBe(
      "New name",
    );
  });

  it("renders on a page with no query provider (the public share page)", () => {
    const job = { id: "job-1", name: "Shared Job" } as Job;

    const { result } = renderHook(() => useJobDetailsNameController(job));

    expect(result.current.editing).toBe(false);
  });
});

it("patches the captured Job twin when a rename finishes after switching Network", async () => {
  let network: SokosumiNetwork = "mainnet";
  const held = Promise.withResolvers<{ ok: true; value: undefined }>();
  vi.mocked(updateJobName).mockReturnValueOnce(held.promise);
  const client = new QueryClient();
  const job = { id: "same", name: "Mainnet" } as Job;
  client.setQueryData(getJobQueryKey(job.id, "mainnet"), job);
  client.setQueryData(getJobQueryKey(job.id, "preprod"), {
    ...job,
    name: "Preprod",
  });
  const hook = renderHook(() => useJobDetailsNameController(job), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <CoreNetworkProvider network={network}>{children}</CoreNetworkProvider>
      </QueryClientProvider>
    ),
  });
  let writing!: Promise<void>;
  act(() => {
    writing = hook.result.current.submit({ name: "Renamed Mainnet" });
  });
  network = "preprod";
  hook.rerender();
  await act(async () => {
    held.resolve({ ok: true, value: undefined });
    await writing;
  });
  expect(
    client.getQueryData<Job>(getJobQueryKey(job.id, "mainnet"))?.name,
  ).toBe("Renamed Mainnet");
  expect(
    client.getQueryData<Job>(getJobQueryKey(job.id, "preprod"))?.name,
  ).toBe("Preprod");
  hook.unmount();
  client.clear();
});

it.each(["preprod", "mainnet"] as const)(
  "keeps the %s rename error-state contract",
  async (network) => {
    vi.mocked(updateJobName).mockResolvedValueOnce({
      ok: true,
      value: undefined,
    });
    const client = new QueryClient();
    const job = { id: "same", name: "Old name" } as Job;
    const key = getJobQueryKey(job.id, network);
    client.setQueryData(key, job);
    client
      .getQueryCache()
      .find({ queryKey: key })
      ?.setState({ status: "error", error: new Error("unavailable") });
    const hook = renderHook(() => useJobDetailsNameController(job), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <CoreNetworkProvider network={network}>
            {children}
          </CoreNetworkProvider>
        </QueryClientProvider>
      ),
    });
    await act(async () => hook.result.current.submit({ name: "Changed" }));
    expect(client.getQueryState(key)?.status).toBe(
      network === "preprod" ? "error" : "success",
    );
    expect(client.getQueryData<Job>(key)?.name).toBe(
      network === "preprod" ? "Old name" : "Changed",
    );
    hook.unmount();
    client.clear();
  },
);
