import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NEW_TASK_HASH, useNewTaskFromHash } from "./use-new-task-from-hash";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("useNewTaskFromHash", () => {
  it("opens New task with the prompt and drops it from the address", () => {
    const prompt =
      "Pricing | Acme\nhttps://acme.test/p?a=1#top\n\n> 50% off 🎉";
    window.history.replaceState(
      null,
      "",
      `/tasks?view=board${NEW_TASK_HASH}${encodeURIComponent(prompt)}`,
    );
    const open = vi.fn();

    renderHook(() => useNewTaskFromHash(true, open));

    expect(open).toHaveBeenCalledExactlyOnceWith(prompt);
    expect(window.location.pathname + window.location.search).toBe(
      "/tasks?view=board",
    );
    expect(window.location.hash).toBe("");
  });

  it("leaves other fragments and a reader who cannot create alone", () => {
    const open = vi.fn();
    window.history.replaceState(null, "", "/tasks#comment-3");
    renderHook(() => useNewTaskFromHash(true, open));
    expect(window.location.hash).toBe("#comment-3");

    window.history.replaceState(null, "", `/tasks${NEW_TASK_HASH}hello`);
    renderHook(() => useNewTaskFromHash(false, open));
    expect(window.location.hash).toBe(`${NEW_TASK_HASH}hello`);

    expect(open).not.toHaveBeenCalled();
  });

  it("drops a fragment that does not decode without opening anything", () => {
    window.history.replaceState(null, "", `/tasks${NEW_TASK_HASH}%E0%A4%A`);
    const open = vi.fn();

    renderHook(() => useNewTaskFromHash(true, open));

    expect(open).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("");
  });
});
