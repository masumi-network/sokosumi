import type { SokosumiNetwork } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { useTagSearchGroup } from "./use-tag-search-group";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/queries/workspace-tags", () => ({
  useWorkspaceTags: () => ({
    data: [{ id: "tag", displayName: "Tag" }],
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  getNetworkCoreClient: (network: SokosumiNetwork) => ({
    getTasks: () => read(network),
  }),
}));

it("keeps equal-id tag Task counts in the originating Network cache", async () => {
  let network: SokosumiNetwork = "mainnet";
  read.mockImplementation((network) =>
    Promise.resolve({
      data: [{ id: "same", jobsCount: network === "mainnet" ? 1 : 9 }],
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const hook = renderHook(
    () =>
      useTagSearchGroup({
        open: true,
        activeOrganizationId: "organization",
        debouncedQuery: "Tag",
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <CoreNetworkProvider network={network}>
            {children}
          </CoreNetworkProvider>
        </QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(hook.result.current.tasks[0]?.jobsCount).toBe(1));
  network = "preprod";
  hook.rerender();
  await waitFor(() => expect(hook.result.current.tasks[0]?.jobsCount).toBe(9));
  network = "mainnet";
  hook.rerender();
  expect(hook.result.current.tasks[0]?.jobsCount).toBe(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(
    client.getQueryData(["tag-search-group-tasks", "organization", "tag"]),
  ).toEqual([{ id: "same", jobsCount: 1 }]);
  hook.unmount();
  client.clear();
});
