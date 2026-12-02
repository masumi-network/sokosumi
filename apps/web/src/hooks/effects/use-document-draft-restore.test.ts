import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/documents/document-drafts", () => ({ loadDraft: load }));

import { useDocumentDraftRestore } from "./use-document-draft-restore";

describe("useDocumentDraftRestore", () => {
  beforeEach(() => load.mockReset());

  it("restores a draft that differs from the saved text", async () => {
    load.mockResolvedValue("typed offline");
    const onRestore = vi.fn();
    renderHook(() => useDocumentDraftRestore("id:1", "saved", onRestore));
    await waitFor(() =>
      expect(onRestore).toHaveBeenCalledWith("typed offline"),
    );
  });

  it("ignores a missing or identical draft", async () => {
    load.mockResolvedValue("saved");
    const onRestore = vi.fn();
    renderHook(() => useDocumentDraftRestore("id:1", "saved", onRestore));
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(onRestore).not.toHaveBeenCalled();
  });
});
