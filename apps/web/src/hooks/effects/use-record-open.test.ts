import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { recentOpensStorageKey } from "@/hooks/use-recent-opens";

import { useRecordOpen } from "./use-record-open";

const open = { kind: "document" as const, id: "doc-1", name: "Plan" };

function readLog(): Array<{ id: string; name: string }> | null {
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
    expect(readLog()?.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "doc-1", name: "Plan" },
    ]);
  });

  it("records a rename while the page stays open", () => {
    const { rerender } = renderHook(
      ({ name }: { name: string }) =>
        useRecordOpen({ ...open, name }, "user-1", "org-1"),
      { initialProps: { name: "Plan" } },
    );

    rerender({ name: "Plan v2" });
    expect(readLog()?.map(({ name }) => name)).toEqual(["Plan v2"]);
  });
});
