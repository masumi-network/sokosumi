import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { mark } = vi.hoisted(() => ({ mark: vi.fn() }));
vi.mock("@/lib/actions/mailbox/action", () => ({
  markMailboxThreadReadAction: mark,
}));

import { useMarkMailboxThreadRead } from "./use-mark-mailbox-thread-read";

const read = {
  mailboxId: "mb-1",
  threadId: "th-1",
  through: "2026-12-21T10:00:00.000Z",
};
const show = (state: DocumentVisibilityState) =>
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);

beforeEach(() => {
  mark.mockReset().mockResolvedValue({ ok: true });
  show("visible");
});
afterEach(() => vi.restoreAllMocks());

it("marks the thread once when it is shown, then reports it", async () => {
  const onRead = vi.fn();
  const { rerender } = renderHook(() =>
    useMarkMailboxThreadRead({ ...read, onRead }),
  );
  await act(async () => {});
  rerender();
  expect(mark).toHaveBeenCalledExactlyOnceWith(read);
  expect(onRead).toHaveBeenCalledOnce();
});

it("waits for a background tab to be looked at", async () => {
  show("hidden");
  renderHook(() => useMarkMailboxThreadRead({ ...read, onRead: vi.fn() }));
  expect(mark).not.toHaveBeenCalled();
  show("visible");
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(mark).toHaveBeenCalledOnce();
});

it("reports nothing when the write fails", async () => {
  const onRead = vi.fn();
  mark.mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce(new Error());
  for (const threadId of ["th-1", "th-2"])
    renderHook(() => useMarkMailboxThreadRead({ ...read, threadId, onRead }));
  await act(async () => {});
  expect(mark).toHaveBeenCalledTimes(2);
  expect(onRead).not.toHaveBeenCalled();
});
