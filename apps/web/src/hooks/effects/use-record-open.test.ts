import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { recentOpensStorageKey } from "@/hooks/use-recent-opens";

import { useRecordOpen } from "./use-record-open";

const open = { kind: "document" as const, id: "doc-1" };

function readLog(): Array<{ kind: string; id: string }> | null {
  return JSON.parse(
    localStorage.getItem(
      recentOpensStorageKey({ userId: "user-1", organizationId: "org-1" }),
    ) ?? "null",
  );
}

describe("useRecordOpen", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("records the open once the userId is known", () => {
    const { rerender } = renderHook(
      ({ userId }: { userId: string | undefined }) =>
        useRecordOpen(open, userId, "org-1"),
      { initialProps: { userId: undefined as string | undefined } },
    );

    expect(localStorage.length).toBe(0);

    rerender({ userId: "user-1" });
    expect(readLog()?.map(({ kind, id }) => ({ kind, id }))).toEqual([
      { kind: "document", id: "doc-1" },
    ]);
  });

  it("stores no title, only what was opened and when", () => {
    renderHook(() => useRecordOpen(open, "user-1", "org-1"));

    expect(Object.keys(readLog()?.[0] ?? {}).sort()).toEqual([
      "id",
      "kind",
      "openedAt",
    ]);
  });
});
