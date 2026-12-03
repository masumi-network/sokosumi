import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/documents/document-drafts", () => ({
  loadDraft: load,
  SAVED_COPY_MS: 2 * 60 * 1000,
}));

import { useDocumentDraftRestore } from "./use-document-draft-restore";

describe("useDocumentDraftRestore", () => {
  beforeEach(() => load.mockReset());

  it("restores text that never reached Core", async () => {
    load.mockResolvedValue({ text: "typed offline", at: Date.now() - 9e6 });
    const onRestore = vi.fn();
    renderHook(() => useDocumentDraftRestore("id", "saved", onRestore));
    await waitFor(() =>
      expect(onRestore).toHaveBeenCalledWith(
        expect.objectContaining({ text: "typed offline" }),
      ),
    );
  });

  it("restores a copy saved a moment ago, and drops one that is old", async () => {
    const onRestore = vi.fn();
    load.mockResolvedValue({ text: "new", savedEtag: "e2", at: Date.now() });
    renderHook(() => useDocumentDraftRestore("id", "old", onRestore));
    await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1));

    onRestore.mockClear();
    load.mockResolvedValue({
      text: "new",
      savedEtag: "e2",
      at: Date.now() - 10 * 60 * 1000,
    });
    renderHook(() => useDocumentDraftRestore("id2", "old", onRestore));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(onRestore).not.toHaveBeenCalled();
  });

  it("ignores a missing or identical draft", async () => {
    load.mockResolvedValue({ text: "saved", at: Date.now() });
    const onRestore = vi.fn();
    renderHook(() => useDocumentDraftRestore("id", "saved", onRestore));
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(onRestore).not.toHaveBeenCalled();
  });
});
