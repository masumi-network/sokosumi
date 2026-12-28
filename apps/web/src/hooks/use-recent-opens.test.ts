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
  it("lists the newest open first with its time, and no title", () => {
    recordOpen({ kind: "document", id: "d1" }, userA, at(0));
    recordOpen({ kind: "table", id: "t1" }, userA, at(5));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current).toEqual([
      { kind: "table", id: "t1", openedAt: at(5).toISOString() },
      { kind: "document", id: "d1", openedAt: at(0).toISOString() },
    ]);
  });

  it("moves a reopened item to the front", () => {
    recordOpen({ kind: "document", id: "d1" }, userA, at(0));
    recordOpen({ kind: "file", id: "f1" }, userA, at(1));
    recordOpen({ kind: "document", id: "d1" }, userA, at(2));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current.map((open) => open.id)).toEqual(["d1", "f1"]);
  });

  it("keeps the same id of another kind apart", () => {
    recordOpen({ kind: "document", id: "x" }, userA, at(0));
    recordOpen({ kind: "table", id: "x" }, userA, at(1));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current).toHaveLength(2);
  });

  it("keeps the last eight, so Home can fill five after dropping lost ones", () => {
    for (let i = 0; i < 10; i++) {
      recordOpen({ kind: "file", id: `f${i}` }, userA, at(i));
    }

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current.map((open) => open.id)).toEqual([
      "f9",
      "f8",
      "f7",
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
    recordOpen({ kind: "document", id: "theirs" }, userB, at(0));
    recordOpen({ kind: "document", id: "personal" }, userAPersonal);
    recordOpen({ kind: "document", id: "ours" }, userA, at(1));

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current.map((open) => open.id)).toEqual(["ours"]);
  });

  it("drops stored items of an unknown shape or an unreadable time", () => {
    localStorage.setItem(
      recentOpensStorageKey(userA),
      JSON.stringify([
        "old-id",
        { kind: "chat", id: "c", openedAt: at(0).toISOString() },
        { kind: "document", id: "bad-time", openedAt: "not a date" },
        {
          kind: "table",
          id: "t",
          name: "Old title",
          openedAt: at(0).toISOString(),
        },
      ]),
    );

    const { result } = renderHook(() => useRecentOpens(userA));

    expect(result.current).toEqual([
      { kind: "table", id: "t", openedAt: at(0).toISOString() },
    ]);
  });

  it("follows an open recorded in this tab", () => {
    const { result } = renderHook(() => useRecentOpens(userA));

    act(() => {
      recordOpen({ kind: "table", id: "t1" }, userA);
    });

    expect(result.current.map((open) => open.id)).toEqual(["t1"]);
  });
});

describe("recentOpenHref", () => {
  it("links each kind to its own page", () => {
    const openedAt = at(0).toISOString();
    expect(recentOpenHref({ kind: "document", id: "a b", openedAt })).toBe(
      "/documents/a%20b",
    );
    expect(recentOpenHref({ kind: "table", id: "t", openedAt })).toBe(
      "/tables/t",
    );
    expect(recentOpenHref({ kind: "file", id: "f", openedAt })).toBe(
      "/drive/files/f",
    );
  });
});
