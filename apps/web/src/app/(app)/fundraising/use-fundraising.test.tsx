import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { testPipeline, testProspect } from "./fundraising-fixtures";
import { FUNDRAISING_KEY, useFundraisingPipeline } from "./use-fundraising";

const service = vi.hoisted(() => ({ pipeline: vi.fn() }));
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
});
