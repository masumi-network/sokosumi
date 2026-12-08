import type { DiscoverableChatRoom } from "@sokosumi/core-client";
import { notifyManager } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { Activity, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestQueryProvider } from "@/test/query-provider";

const mocks = vi.hoisted(() => ({
  listDiscoverableChannelsAction: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/app/chat/actions", () => ({
  listDiscoverableChannelsAction: mocks.listDiscoverableChannelsAction,
}));

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError },
}));

import { useBrowseChannelsSearch } from "./use-browse-channels-search";

const ROOM = { id: "room-1", name: "General" } as DiscoverableChatRoom;

const defaultT = (key: "loadError") =>
  key === "loadError" ? "Failed to load" : key;

function BrowseProbe({
  open,
  query,
  t = defaultT,
}: {
  open: boolean;
  query: string;
  t?: (key: "loadError") => string;
}) {
  const { rooms, isLoading, clearRooms } = useBrowseChannelsSearch(
    open,
    query,
    t,
  );
  return (
    <div>
      <button type="button" onClick={clearRooms}>
        clear
      </button>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="rooms">{rooms.map((r) => r.name).join(",")}</span>
    </div>
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    // Let the action's answer and React Query's batched notify land.
    for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
  });
}

describe("useBrowseChannelsSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // React Query batches observer notifies on a zero timeout; run them at
    // once so the fake clock only drives the debounce.
    notifyManager.setScheduler((callback) => callback());
    mocks.listDiscoverableChannelsAction.mockReset();
    mocks.toastError.mockReset();
  });

  afterEach(() => {
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    vi.useRealTimers();
  });

  it("debounces discoverable channel reads while open and toasts on failure", async () => {
    mocks.listDiscoverableChannelsAction
      .mockResolvedValueOnce({ ok: true, value: [ROOM] })
      .mockResolvedValueOnce({ ok: false, error: { message: "boom" } });

    const { rerender, unmount } = render(
      <BrowseProbe open={false} query="" />,
      { wrapper: TestQueryProvider },
    );
    await advance(250);
    expect(mocks.listDiscoverableChannelsAction).not.toHaveBeenCalled();

    rerender(<BrowseProbe open={true} query="gen" />);
    await advance(200);
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenCalledWith({
      q: "gen",
    });
    expect(screen.getByTestId("rooms")).toHaveTextContent("General");

    rerender(<BrowseProbe open={true} query="err" />);
    await advance(200);
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("boom");
    expect(screen.getByTestId("rooms")).toHaveTextContent("");

    unmount();
  });

  it("cancels debounce on StrictMode replay and Activity hide, and ignores late results after unmount", async () => {
    const pending = Promise.withResolvers<{
      ok: false;
      error: { message: string };
    }>();
    mocks.listDiscoverableChannelsAction.mockReturnValueOnce(pending.promise);

    const { rerender, unmount } = render(
      <StrictMode>
        <Activity mode="visible">
          <BrowseProbe open={true} query="abc" />
        </Activity>
      </StrictMode>,
      { wrapper: TestQueryProvider },
    );

    // Hide before debounce fires: cancels timer so action does not run.
    rerender(
      <StrictMode>
        <Activity mode="hidden">
          <BrowseProbe open={true} query="abc" />
        </Activity>
      </StrictMode>,
    );
    await advance(250);
    expect(mocks.listDiscoverableChannelsAction).not.toHaveBeenCalled();

    // Reveal, let debounce fire once, then unmount while request is pending.
    rerender(
      <StrictMode>
        <Activity mode="visible">
          <BrowseProbe open={true} query="abc" />
        </Activity>
      </StrictMode>,
    );
    await advance(200);
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      pending.resolve({ ok: false, error: { message: "late error" } });
      await pending.promise;
    });
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("waits 200 ms on open, does not read while typing, and reads again from empty after close and reopen", async () => {
    mocks.listDiscoverableChannelsAction.mockResolvedValue({
      ok: true,
      value: [ROOM],
    });
    const { rerender } = render(<BrowseProbe open={true} query="" />, {
      wrapper: TestQueryProvider,
    });
    await advance(150);
    expect(mocks.listDiscoverableChannelsAction).not.toHaveBeenCalled();
    await advance(50);
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("rooms")).toHaveTextContent("General");

    // Typing keeps the shown rows and reads once the query settles.
    rerender(<BrowseProbe open={true} query="g" />);
    await advance(100);
    rerender(<BrowseProbe open={true} query="ge" />);
    await advance(100);
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    await advance(100);
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenLastCalledWith({
      q: "ge",
    });
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenCalledTimes(2);

    // Close (the dialog clears) and reopen: empty, then one read after 200 ms.
    rerender(<BrowseProbe open={false} query="" />);
    act(() => screen.getByRole("button", { name: "clear" }).click());
    expect(screen.getByTestId("rooms")).toHaveTextContent("");
    rerender(<BrowseProbe open={true} query="" />);
    await advance(150);
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenCalledTimes(2);
    await advance(50);
    expect(mocks.listDiscoverableChannelsAction).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("rooms")).toHaveTextContent("General");
  });
});
