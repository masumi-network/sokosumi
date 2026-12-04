import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_HEALTHY_REFRESH_MS } from "@/components/chat/chat-refresh-scheduler";
import { resetChatReadThrottleForTests } from "@/lib/chat/chat-read-throttle";
import { chatQueryKeys } from "@/queries/chat";

import { useTaskLinkCardRecheck } from "./use-task-link-card-recheck";

let client: QueryClient;
let hasFocus: ReturnType<typeof vi.spyOn>;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const shown = chatQueryKeys.taskLinkCard({ userId: "u" }, "SOK-1");
const none = chatQueryKeys.taskLinkCard({ userId: "u" }, "SOK-2");

beforeEach(() => {
  vi.useFakeTimers();
  resetChatReadThrottleForTests();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  client = new QueryClient();
  client.setQueryData(shown, { name: "Card" });
  client.setQueryData(none, null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetChatReadThrottleForTests();
});

function invalidatedKeys(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.map(([filters]) => {
    const { predicate } = filters as {
      predicate: (query: unknown) => boolean;
    };
    return [shown, none].filter((key) =>
      predicate(client.getQueryCache().find({ queryKey: key })),
    );
  });
}

describe("useTaskLinkCardRecheck", () => {
  it("re-checks every shown card once a minute from one scheduler", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const first = renderHook(() => useTaskLinkCardRecheck(), { wrapper });
    const second = renderHook(() => useTaskLinkCardRecheck(), { wrapper });

    await act(() => vi.advanceTimersByTimeAsync(CHAT_HEALTHY_REFRESH_MS));
    // Two messages with cards, one read: and only the card that shows.
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidatedKeys(invalidate)).toEqual([[shown]]);

    first.unmount();
    second.unmount();
    await act(() => vi.advanceTimersByTimeAsync(CHAT_HEALTHY_REFRESH_MS * 2));
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("waits for the window to come back instead of reading in the background", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const view = renderHook(() => useTaskLinkCardRecheck(), { wrapper });
    hasFocus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));

    await act(() => vi.advanceTimersByTimeAsync(CHAT_HEALTHY_REFRESH_MS * 3));
    expect(invalidate).not.toHaveBeenCalled();

    hasFocus.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("also asks a watched no-card link again when a Document wants it", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries");
    // A Document watches both links; the one without a card is observed.
    const observer = new QueryObserver(client, {
      queryKey: none,
      queryFn: () => null,
      staleTime: Number.POSITIVE_INFINITY,
    });
    const stop = observer.subscribe(() => {});
    const doc = renderHook(() => useTaskLinkCardRecheck(true), { wrapper });

    await act(() => vi.advanceTimersByTimeAsync(CHAT_HEALTHY_REFRESH_MS));
    expect(invalidatedKeys(invalidate).at(-1)).toEqual([shown, none]);

    // Chat alone keeps its old rule: only shown cards.
    doc.unmount();
    const chat = renderHook(() => useTaskLinkCardRecheck(), { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(CHAT_HEALTHY_REFRESH_MS));
    expect(invalidatedKeys(invalidate).at(-1)).toEqual([shown]);
    chat.unmount();
    stop();
  });
});
