import { TaskStatus } from "@sokosumi/core-client";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTaskChipSource } from "./task-chip-source";
import type { TaskChip } from "./task-chips";

const card = (id: string, extra: object = {}) => ({
  id,
  name: `Task ${id}`,
  status: TaskStatus.RUNNING,
  dueOn: null,
  ...extra,
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  client.clear();
});

function source(userId: string | null = "u1") {
  return createTaskChipSource({
    queryClient: client,
    scope: { userId, workspaceId: "w1" },
    statusLabel: (s) => `label:${s}`,
    dueLabel: (dueOn) => `due:${dueOn}`,
    open: vi.fn(),
  });
}

function stubCards(byRef: Record<string, object | null>) {
  const fetch = vi.fn(async (url: string) => {
    const ref = decodeURIComponent(url.split("?")[0]?.split("/")[3] ?? "");
    return new Response(JSON.stringify(byRef[ref] ?? null), { status: 200 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
}

describe("createTaskChipSource", () => {
  it("emits a chip for each Task the reader can open, none for the rest", async () => {
    const fetch = stubCards({
      "SOK-1": card("a", {
        dueOn: "2026-12-12",
        assignee: { id: "u2", name: "Bo", kind: "user" },
      }),
      "SOK-2": null,
    });
    const seen: ReadonlyMap<string, TaskChip>[] = [];
    source().watch(["SOK-1", "SOK-2"], (m) => seen.push(m));
    await settle();
    expect(fetch).toHaveBeenCalledWith(
      "/api/tasks/SOK-1/card?workspace=w1",
      expect.objectContaining({ credentials: "same-origin" }),
    );
    const last = seen.at(-1)!;
    expect([...last.keys()]).toEqual(["SOK-1"]);
    expect(last.get("SOK-1")).toEqual({
      ref: "SOK-1",
      href: "/tasks/SOK-1",
      name: "Task a",
      status: TaskStatus.RUNNING,
      statusLabel: `label:${TaskStatus.RUNNING}`,
      owner: "Bo",
      due: "due:2026-12-12",
    });
  });

  it("reads a card again after its Task was opened from the chip", async () => {
    stubCards({ "SOK-1": card("a") });
    const open = vi.fn();
    const chips = createTaskChipSource({
      queryClient: client,
      scope: { userId: "u1", workspaceId: "w1" },
      statusLabel: String,
      dueLabel: String,
      open,
    });
    let last: ReadonlyMap<string, TaskChip> = new Map();
    const stop = chips.watch(["SOK-1"], (m) => {
      last = m;
    });
    await settle();
    chips.open(last.get("SOK-1")!);
    expect(open).toHaveBeenCalledWith("/tasks/SOK-1");
    const [query] = client.getQueryCache().findAll();
    expect(query?.state.isInvalidated).toBe(true);
    stop();
  });

  it("withdraws a chip once its access is no longer confirmed", async () => {
    stubCards({ "SOK-1": card("a") });
    const seen: ReadonlyMap<string, TaskChip>[] = [];
    const stop = source().watch(["SOK-1"], (m) => seen.push(m));
    await settle();
    expect(seen.at(-1)!.size).toBe(1);
    await vi.advanceTimersByTimeAsync(90_001);
    expect(seen.at(-1)!.size).toBe(0);
    stop();
  });

  it("withdraws a chip when a re-check fails", async () => {
    const fetch = stubCards({ "SOK-1": card("a") });
    const seen: ReadonlyMap<string, TaskChip>[] = [];
    source().watch(["SOK-1"], (m) => seen.push(m));
    await settle();
    fetch.mockResolvedValueOnce(new Response("", { status: 500 }));
    await client.invalidateQueries();
    await settle();
    expect(seen.at(-1)!.size).toBe(0);
  });

  it("reads nothing signed out or without links", async () => {
    const fetch = stubCards({});
    const seen: ReadonlyMap<string, TaskChip>[] = [];
    source(null).watch(["SOK-1"], (m) => seen.push(m));
    source().watch([], (m) => seen.push(m));
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    expect(seen.every((m) => m.size === 0)).toBe(true);
  });
});
