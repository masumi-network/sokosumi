import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OMI_AUTO_SYNC_STALE_MS, useOmiAutoSync } from "./use-omi-auto-sync";

function AutoSyncHarness({
  enabled,
  lastSyncedAtMs,
  onSyncComplete,
}: {
  enabled: boolean;
  lastSyncedAtMs: number | null;
  onSyncComplete: (changed: boolean) => void;
}) {
  useOmiAutoSync({ enabled, lastSyncedAtMs, onSyncComplete });
  return null;
}

describe("useOmiAutoSync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("triggers background sync once when stale and notifies when new items arrive", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { imported: 2, summarized: 2 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSyncComplete = vi.fn();

    render(
      <AutoSyncHarness
        enabled
        lastSyncedAtMs={Date.now() - OMI_AUTO_SYNC_STALE_MS - 1_000}
        onSyncComplete={onSyncComplete}
      />,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onSyncComplete).toHaveBeenCalledWith(true);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/omi/auto-sync",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
      }),
    );
  });

  it("skips sync when fresh or disabled", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const onSyncComplete = vi.fn();

    const { rerender } = render(
      <AutoSyncHarness
        enabled
        lastSyncedAtMs={Date.now() - 10_000}
        onSyncComplete={onSyncComplete}
      />,
    );
    expect(fetchMock).not.toHaveBeenCalled();

    rerender(
      <AutoSyncHarness
        enabled={false}
        lastSyncedAtMs={null}
        onSyncComplete={onSyncComplete}
      />,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
