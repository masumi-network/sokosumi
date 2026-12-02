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

it("fails an offline read so Refresh shows the error instead of the stale list", async () => {
  vi.mocked(listPushDevices).mockRejectedValue(
    new TypeError("Failed to fetch"),
  );
  const client = new QueryClient();
  onlineManager.setOnline(false);
  try {
    // A paused read would never settle; the race turns that into a failure.
    const read = client.fetchQuery(getPushDevicesQueryOptions("offline"));
    const paused = new Promise((resolve) => setTimeout(resolve, 50, "paused"));
    await expect(Promise.race([read, paused])).rejects.toThrow(
      "Failed to fetch",
    );
  } finally {
    onlineManager.setOnline(true);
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
