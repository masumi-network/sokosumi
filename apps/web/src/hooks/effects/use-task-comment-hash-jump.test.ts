import { act, renderHook } from "@testing-library/react";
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

  it("jumps again when the hash changes on the same page", () => {
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    act(() => {
      window.history.replaceState(null, "", "/tasks/SOK-1#comment-ev_9");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_9");
  });

  it("stops listening after unmount", () => {
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    const { unmount } = renderHook(() => useTaskCommentHashJump(onJump));
    unmount();

    window.history.replaceState(null, "", "/tasks/SOK-1#comment-ev_9");
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(onJump).not.toHaveBeenCalled();
  });

  it("jumps when the router commits a same-page link with pushState", () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    window.history.replaceState(null, "", "/tasks/SOK-1");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    act(() => {
      window.history.pushState(null, "", "/tasks/SOK-1#comment-ev_3");
      navigation.dispatchEvent(new Event("currententrychange"));
    });

    expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_3");
  });

  it("does not jump again when a rewrite keeps the hash", () => {
    const navigation = new EventTarget();
    vi.stubGlobal("navigation", navigation);
    window.history.replaceState(null, "", "/tasks/0b1d#comment-ev_4");
    const onJump = vi.fn();
    renderHook(() => useTaskCommentHashJump(onJump));

    act(() => {
      window.history.replaceState(null, "", "/tasks/SOK-1-launch#comment-ev_4");
      navigation.dispatchEvent(new Event("currententrychange"));
    });

    expect(onJump).toHaveBeenCalledExactlyOnceWith("ev_4");
  });
});
