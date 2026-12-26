import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import { testPipeline, testProspect } from "./fundraising-fixtures";
import {
  FUNDRAISING_KEY,
  useFundraisingPipeline,
  useProspectUpdate,
} from "./use-fundraising";

const service = vi.hoisted(() => ({
  pipeline: vi.fn(),
  updateProspect: vi.fn(),
}));
vi.mock("@/lib/services/fundraising.client", () => ({
  fundraisingService: service,
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({ data: { session: { activeOrganizationId: "org-1" } } }),
}));

describe("useFundraisingPipeline", () => {
  it("reads the raise again on return, even when the cache is still fresh", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60_000, retry: false } },
    });
    // A visit a few seconds ago left an empty board in the cache.
    client.setQueryData(
      ["org-1", ...FUNDRAISING_KEY],
      testPipeline({ prospects: [] }),
    );
    const now = testPipeline({ prospects: [testProspect()] });
    service.pipeline.mockResolvedValue(now);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useFundraisingPipeline(now), {
      wrapper,
    });

    await waitFor(() => expect(result.current.data?.prospects).toHaveLength(1));
    expect(service.pipeline).toHaveBeenCalledOnce();
  });

  it("keeps a saved stage when an older read of the raise lands after it", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const key = ["org-1", ...FUNDRAISING_KEY];
    const before = testProspect();
    client.setQueryData(key, testPipeline({ prospects: [before] }));
    let finishRead: (value: unknown) => void = () => {};
    service.pipeline.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRead = resolve;
      }),
    );
    // The read started before the save, so it still has the old stage.
    void client.fetchQuery({
      queryKey: key,
      queryFn: () => service.pipeline(),
    });
    const saved = { ...before, stage: "MEETING" as const };
    service.updateProspect.mockResolvedValue(saved);
    service.pipeline.mockResolvedValue(testPipeline({ prospects: [saved] }));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en}>
          {children}
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useProspectUpdate(), { wrapper });

    await act(() =>
      result.current.updateProspect(before, { stage: "MEETING" }),
    );
    await act(async () => finishRead(testPipeline({ prospects: [before] })));

    const stage = () =>
      client.getQueryData<ReturnType<typeof testPipeline>>(key)?.prospects[0]
        ?.stage;
    await waitFor(() => expect(stage()).toBe("MEETING"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stage()).toBe("MEETING");
  });
});
