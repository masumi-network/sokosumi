import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  recentOpenHref,
  recentOpensStorageKey,
  recordOpen,
  useRecentOpens,
} from "./use-recent-opens";

const userA = { userId: "user-a", organizationId: "org-1" };
const userB = { userId: "user-b", organizationId: "org-1" };
const userAPersonal = { userId: "user-a", organizationId: null };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 6, 9, minute));

beforeEach(() => {
  localStorage.clear();
});

describe("recordOpen", () => {
  it("lists the newest open first with its name and time", () => {
    recordOpen({ kind: "document", id: "d1", name: "Plan" }, userA, at(0));
    recordOpen({ kind: "table", id: "t1", name: "Leads" }, userA, at(5));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current).toEqual([
      {
        kind: "table",
        id: "t1",
        name: "Leads",
        openedAt: at(5).toISOString(),
      },
      {
        kind: "document",
        id: "d1",
        name: "Plan",
        openedAt: at(0).toISOString(),
      },
    ]);
  });

  it("moves a reopened item to the front with its new name", () => {
    recordOpen({ kind: "document", id: "d1", name: "Plan" }, userA, at(0));
    recordOpen({ kind: "file", id: "f1", name: "logo.png" }, userA, at(1));
    recordOpen({ kind: "document", id: "d1", name: "Plan v2" }, userA, at(2));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current.map((open) => open.name)).toEqual([
      "Plan v2",
      "logo.png",
    ]);
  });

  it("keeps the same id of another kind apart", () => {
    recordOpen({ kind: "document", id: "x", name: "Doc" }, userA, at(0));
    recordOpen({ kind: "table", id: "x", name: "Table" }, userA, at(1));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current).toHaveLength(2);
  });

  it("keeps only the last five", () => {
    for (let i = 0; i < 7; i++) {
      recordOpen({ kind: "file", id: `f${i}`, name: `f${i}` }, userA, at(i));
    }

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current.map((open) => open.id)).toEqual([
      "f6",
      "f5",
      "f4",
      "f3",
      "f2",
    ]);
  });
});

describe("useRecentOpens", () => {
  it("reads only this user's log in this workspace", () => {
    recordOpen({ kind: "document", id: "theirs", name: "B" }, userB, at(0));
    recordOpen({ kind: "document", id: "personal", name: "P" }, userAPersonal);
    recordOpen({ kind: "document", id: "ours", name: "A" }, userA, at(1));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current.map((open) => open.id)).toEqual(["ours"]);
  });

  it("drops stored items of an unknown shape", () => {
    localStorage.setItem(
      recentOpensStorageKey(userA),
      JSON.stringify([
        "old-id",
        { kind: "chat", id: "c", name: "C", openedAt: "x" },
        { kind: "table", id: "t", name: "T", openedAt: at(0).toISOString() },
      ]),
    );

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current.map((open) => open.id)).toEqual(["t"]);
  });

  it("follows an open recorded in this tab", () => {
    const { result } = renderHook(() => useRecentOpens(userA));

    act(() => {
      recordOpen({ kind: "table", id: "t1", name: "Leads" }, userA);
    });

    expect(result.current.map((open) => open.id)).toEqual(["t1"]);
  });
});

describe("recentOpenHref", () => {
  it("links each kind to its own page", () => {
    const open = { name: "n", openedAt: at(0).toISOString() };
    expect(recentOpenHref({ ...open, kind: "document", id: "a b" })).toBe(
      "/documents/a%20b",
    );
    expect(recentOpenHref({ ...open, kind: "table", id: "t" })).toBe(
      "/tables/t",
    );
    expect(recentOpenHref({ ...open, kind: "file", id: "f" })).toBe(
      "/drive/files/f",
    );
  });
});
