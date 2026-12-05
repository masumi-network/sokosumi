import {
  onlineManager,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { listPushDevices } from "@/lib/services/push-devices.service";
import {
  getPushDevicesQueryKey,
  getPushDevicesQueryOptions,
  refreshPushDevices,
} from "./push-devices";

vi.mock("@/lib/services/push-devices.service", () => ({
  listPushDevices: vi.fn(),
}));

it("fails an offline read so Refresh shows the error, then reloads the list on reconnect", async () => {
  vi.mocked(listPushDevices).mockRejectedValue(
    new TypeError("Failed to fetch"),
  );
  const client = new QueryClient();
  // As QueryClientProvider does; reconnect refetches need the subscription.
  client.mount();
  onlineManager.setOnline(false);
  const observer = new QueryObserver(
    client,
    getPushDevicesQueryOptions("offline"),
  );
  const unsubscribe = observer.subscribe(() => {});
  try {
    // A paused read would sit in "pending" without an error.
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().error).toBeInstanceOf(TypeError),
    );

    vi.mocked(listPushDevices).mockResolvedValue([]);
    onlineManager.setOnline(true);

    await vi.waitFor(() =>
      expect(observer.getCurrentResult()).toMatchObject({
        status: "success",
        data: { devices: [] },
      }),
    );
  } finally {
    unsubscribe();
    onlineManager.setOnline(true);
    client.unmount();
    client.clear();
  }
});

it("cancels a pre-registration read so its late empty result cannot replace the new device", async () => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  const key = getPushDevicesQueryKey("reader");
  let finishOld!: (devices: string[]) => void;
  const queryFn = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string[]>((resolve) => {
          finishOld = resolve;
        }),
    )
    .mockResolvedValue(["device"]);
  const observer = new QueryObserver(client, { queryKey: key, queryFn });
  const unsubscribe = observer.subscribe(() => {});
  await refreshPushDevices(client, "reader");
  expect(client.getQueryData(key)).toEqual(["device"]);
  finishOld([]);
  await Promise.resolve();
  expect(client.getQueryData(key)).toEqual(["device"]);
  unsubscribe();
  client.clear();
});
