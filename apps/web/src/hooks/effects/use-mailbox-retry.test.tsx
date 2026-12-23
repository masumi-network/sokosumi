import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  MAILBOX_RETRY_DELAYS_MS,
  MAILBOX_RETRY_FORGET_MS,
  useMailboxRetry,
} from "./use-mailbox-retry";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("tries a few times with growing pauses, even when each failure mounts it anew", () => {
  const retry = vi.fn();
  const fail = () =>
    renderHook(() => useMailboxRetry(new Error(), retry, true));
  for (const [index, delay] of MAILBOX_RETRY_DELAYS_MS.entries()) {
    const error = new Error();
    const { result, unmount } = renderHook(() =>
      useMailboxRetry(error, retry, true),
    );
    expect(result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(delay - 1));
    expect(retry).toHaveBeenCalledTimes(index);
    act(() => void vi.advanceTimersByTime(1));
    expect(retry).toHaveBeenCalledTimes(index + 1);
    unmount();
  }
  const last = fail();
  expect(last.result.current).toBe(false);
  last.unmount();

  // Another page has its own tries.
  window.history.pushState(null, "", "/mailboxes/other?cursor=1");
  const other = fail();
  expect(other.result.current).toBe(true);
  other.unmount();

  vi.advanceTimersByTime(MAILBOX_RETRY_FORGET_MS + 1);
  const later = fail();
  expect(later.result.current).toBe(true);
  later.unmount();
});

it("never tries when told not to", () => {
  const retry = vi.fn();
  const error = new Error();
  vi.advanceTimersByTime(MAILBOX_RETRY_FORGET_MS * 2);
  const { result } = renderHook(() => useMailboxRetry(error, retry, false));
  act(() => void vi.advanceTimersByTime(MAILBOX_RETRY_FORGET_MS));
  expect(result.current).toBe(false);
  expect(retry).not.toHaveBeenCalled();
});
