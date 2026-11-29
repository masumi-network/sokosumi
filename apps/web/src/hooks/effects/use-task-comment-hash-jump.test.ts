import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  taskCommentIdFromHash,
  useTaskCommentHashJump,
} from "./use-task-comment-hash-jump";

describe("taskCommentIdFromHash", () => {
  it("reads the comment id from a #comment-<id> hash", () => {
    expect(taskCommentIdFromHash("#comment-ev_1")).toBe("ev_1");
  });

  it("ignores other hashes and an empty id", () => {
    expect(taskCommentIdFromHash("")).toBeNull();
    expect(taskCommentIdFromHash("#comment-")).toBeNull();
    expect(taskCommentIdFromHash("#files")).toBeNull();
  });
});

describe("useTaskCommentHashJump", () => {
  it("jumps to the comment named in the hash on mount", () => {
    window.history.replaceState(null, "", "/tasks/SOK-1#comment-ev_7");
    const onJump = vi.fn();

    renderHook(() => useTaskCommentHashJump(onJump));

    expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_7");
  });

  it("does nothing without a comment hash", () => {
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();

    renderHook(() => useTaskCommentHashJump(onJump));

    expect(onJump).not.toHaveBeenCalled();
  });

  it("jumps again when the hash changes on the same page", async () => {
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    window.history.replaceState(null, "", "/tasks/SOK-1#comment-ev_9");
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    await waitFor(() => expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_9"));
  });

  it("stops listening after unmount", async () => {
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    const { unmount } = renderHook(() => useTaskCommentHashJump(onJump));
    unmount();

    window.history.replaceState(null, "", "/tasks/SOK-1#comment-ev_9");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

    expect(onJump).not.toHaveBeenCalled();
  });

  it("jumps after, never inside, the router's pushState", async () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    // Next pushes inside an insertion effect; the event fires synchronously.
    window.history.pushState(null, "", "/tasks/SOK-1#comment-ev_3");
    navigation.dispatchEvent(new Event("currententrychange"));
    expect(onJump).not.toHaveBeenCalled();

    await waitFor(() => expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_3"));
  });

  it("does not jump again when a rewrite keeps the hash", async () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    window.history.replaceState(null, "", "/tasks/0b1d#comment-ev_4");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    window.history.replaceState(null, "", "/tasks/SOK-1-launch#comment-ev_4");
    navigation.dispatchEvent(new Event("currententrychange"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

    expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_4");
  });

  it("without the Navigation API, catches a router push after a link click", async () => {
    vi.stubGlobal("navigation", undefined);
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    // The router writes the URL a little later, with no event.
    await act(() => new Promise((resolve) => setTimeout(resolve, 80)));
    window.history.pushState(null, "", "/tasks/SOK-1#comment-ev_5");

    await waitFor(() => expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_5"));
  });

  it("without the Navigation API, jumps on back and forward", async () => {
    vi.stubGlobal("navigation", undefined);
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    window.history.replaceState(null, "", "/tasks/SOK-1#comment-ev_6");
    window.dispatchEvent(new PopStateEvent("popstate"));

    await waitFor(() => expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_6"));
  });
});
