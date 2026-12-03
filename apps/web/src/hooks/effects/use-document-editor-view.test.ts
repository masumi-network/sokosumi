import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useDocumentEditorView } from "./use-document-editor-view";

describe("useDocumentEditorView", () => {
  it("creates once, reconfigures on mode change, destroys on unmount", () => {
    const host = { current: document.createElement("div") };
    const view = { destroy: vi.fn() };
    const create = vi.fn(() => view);
    const reconfigure = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ mode }) => useDocumentEditorView(host, create, reconfigure, mode),
      { initialProps: { mode: "document" } },
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(result.current.current).toBe(view);

    rerender({ mode: "source" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(reconfigure).toHaveBeenLastCalledWith(view, "source");

    unmount();
    expect(view.destroy).toHaveBeenCalledTimes(1);
  });
});
