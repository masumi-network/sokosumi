import type { SokosumiNetwork } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import {
  historySearchCorpusQueryKey,
  useHistorySearchCorpus,
} from "./use-history-search-corpus";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clients/core.browser.client", () => ({
  getNetworkCoreClient: (network: SokosumiNetwork) => ({
    getHistory: (query: unknown) => read(network, query),
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  read.mockReset();
});

function fixture() {
  let network: SokosumiNetwork = "mainnet";
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const hook = renderHook(
    () =>
      useHistorySearchCorpus({
        open: true,
        activeOrganizationId: "organization",
        errorLabel: "failed",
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
  return {
    ...hook,
    client,
    switchNetwork(next: SokosumiNetwork) {
      network = next;
      hook.rerender();
    },
  };
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}

describe("history corpus Network ownership", () => {
  it.each([true, false])(
    "keeps delayed completions in their captured keys (old first: %s)",
    async (oldFirst) => {
      vi.useFakeTimers();
      const mainRead = Promise.withResolvers<unknown>();
      const preprodRead = Promise.withResolvers<unknown>();
      read.mockImplementation((network) =>
        network === "mainnet" ? mainRead.promise : preprodRead.promise,
      );
      const hook = fixture();
      await flush();
      hook.switchNetwork("preprod");
      await flush();
      const main = { data: [{ id: "same", name: "Mainnet" }] };
      const preprod = { data: [{ id: "same", name: "Preprod" }] };
      if (oldFirst) {
        mainRead.resolve(main);
        await flush();
        expect(hook.result.current.history).toEqual([]);
        preprodRead.resolve(preprod);
      } else {
        preprodRead.resolve(preprod);
        await flush();
        mainRead.resolve(main);
      }
      await flush();
      expect(hook.result.current.history).toEqual(preprod.data);
      hook.switchNetwork("mainnet");
      await flush();
      expect(hook.result.current.history).toEqual(main.data);
      expect(read).toHaveBeenCalledTimes(2);
      expect(
        hook.client.getQueryData(
          historySearchCorpusQueryKey("organization", ""),
        ),
      ).toEqual(main.data);
      hook.unmount();
      hook.client.clear();
    },
  );

  it("drops an old debounce and preserves the 250ms Mainnet debounce", async () => {
    vi.useFakeTimers();
    read.mockResolvedValue({ data: [] });
    const hook = fixture();
    await flush();
    act(() => hook.result.current.setQuery("old Network"));
    hook.switchNetwork("preprod");
    await flush();
    expect(hook.result.current.query).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(
      read.mock.calls.some(
        ([network, query]) =>
          network === "preprod" && query.q === "old Network",
      ),
    ).toBe(false);
    hook.switchNetwork("mainnet");
    await flush();
    act(() => hook.result.current.setQuery("new query"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(read.mock.calls.some(([, query]) => query.q === "new query")).toBe(
      false,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(read).toHaveBeenLastCalledWith("mainnet", {
      q: "new query",
      limit: 50,
      scope: "owned",
      types: ["task", "job", "image"],
    });
    hook.unmount();
    hook.client.clear();
  });
});

it("keeps a completed Mainnet debounce when typing occurs in the same render batch", async () => {
  vi.useFakeTimers();
  read.mockResolvedValue({ data: [] });
  const hook = fixture();
  await flush();
  act(() => hook.result.current.setQuery("old"));
  act(() => {
    vi.advanceTimersByTime(250);
    hook.result.current.setQuery("new");
  });
  await flush();
  expect(hook.result.current.query).toBe("new");
  expect(hook.result.current.debouncedQuery).toBe("old");
  expect(read.mock.calls.some(([, query]) => query.q === "old")).toBe(true);
  hook.unmount();
  hook.client.clear();
});

it("discards an old debounce after returning to the same Network and workspace", async () => {
  vi.useFakeTimers();
  read.mockResolvedValue({ data: [] });
  const hook = fixture();
  await flush();
  act(() => hook.result.current.setQuery("old"));
  hook.switchNetwork("preprod");
  await flush();
  hook.switchNetwork("mainnet");
  await flush();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
  expect(hook.result.current.query).toBe("");
  expect(hook.result.current.debouncedQuery).toBe("");
  expect(read.mock.calls.some(([, query]) => query.q === "old")).toBe(false);
  hook.unmount();
  hook.client.clear();
});
