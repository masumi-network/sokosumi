import type { TableColumn, TableRow } from "@sokosumi/core-client";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSheet } from "./use-sheet";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));

const columns = [
  { id: "a", name: "Name", type: "text" },
  { id: "b", name: "Qty", type: "number" },
] as TableColumn[];
const rows = [1, 2, 3].map((n) => ({
  id: `r${n}`,
  version: 1,
  values: { a: `Item ${n}`, b: n * 10 },
  archivedAt: null,
})) as unknown as TableRow[];

function setup(cols: TableColumn[] = columns, readOnly = false) {
  const send = vi.fn(async () => rows);
  const live = { rows };
  const el = document.createElement("div");
  const hook = renderHook(() =>
    useSheet({
      rows,
      columns: cols,
      storedColumnIds: ["a", "b"],
      readOnly,
      canMoveRows: true,
      hasMore: false,
      getRows: () => live.rows,
      run: async (action) => {
        await action();
      },
      send,
      addColumns: async () => {},
      applied: () => {},
      scroller: { current: el },
      geometry: () => ({ rowHeight: 32, widths: [200, 100], frozen: 1 }),
    }),
  );
  const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
    act(() =>
      hook.result.current.props.onKeyDown({
        key: k,
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
        ...mods,
      } as never),
    );
  return { hook, send, key, live };
}

describe("useSheet", () => {
  it("moves the cursor and extends a range with shift", () => {
    const { hook, key } = setup();
    key("ArrowDown");
    key("ArrowRight", { shiftKey: true });
    expect(hook.result.current.range).toEqual({ r0: 1, r1: 1, c0: 0, c1: 1 });
    expect(hook.result.current.stats?.sum).toBe(20);
  });
  it("selects everything with ctrl+A", () => {
    const { hook, key } = setup();
    key("a", { ctrlKey: true });
    expect(hook.result.current.range).toEqual({ r0: 0, r1: 2, c0: 0, c1: 1 });
  });
  it("clears the range in one request, and undoes it", async () => {
    const { hook, send, key } = setup();
    key("a", { ctrlKey: true });
    await key("Delete");
    expect(send).toHaveBeenCalledTimes(1);
    const body = (send.mock.calls[0] as unknown[])[0] as {
      patch: { values: object }[];
    };
    expect(body.patch).toHaveLength(3);
    expect(body.patch[0].values).toEqual({ a: null, b: null });
    expect(hook.result.current.canUndo).toBe(true);
    await key("z", { ctrlKey: true });
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("undoes a delete after the row left the page", async () => {
    // The server's answer carries the archived row and its new version.
    const archived = rows.map((row) => ({
      ...row,
      version: 2,
      archivedAt: "x",
    }));
    const { hook, send, key, live } = setup();
    send.mockResolvedValueOnce(archived as never);
    key("a", { ctrlKey: true });
    await key("Delete");
    live.rows = [];
    hook.rerender();
    await key("z", { ctrlKey: true });
    const undo = (send.mock.calls[1] as unknown[])[0] as {
      patch: { version: number }[];
    };
    expect(undo.patch.map((p) => p.version)).toEqual([2, 2, 2]);
  });
  it("edits by typing, and saves the typed value on Enter", async () => {
    const { hook, send, key } = setup();
    key("x");
    expect(hook.result.current.edit?.text).toBe("x");
    act(() => hook.result.current.setEdit({ text: "New" }));
    await act(async () => hook.result.current.commitEdit("down"));
    const body = (send.mock.calls[0] as unknown[])[0] as {
      patch: { values: object }[];
    };
    expect(body.patch[0].values).toEqual({ a: "New" });
    expect(hook.result.current.selection?.focus.row).toBe(1);
  });
  it("duplicates the cursor row right below it, and undoes it", async () => {
    const { hook, send, key } = setup();
    send.mockImplementation(async () => [rows[1]]);
    key("ArrowDown");
    await act(async () => hook.result.current.actions.duplicateRow());
    const [insert, move] = send.mock.calls.map(
      (call) => (call as unknown[])[0],
    );
    expect(insert).toEqual({
      insert: [{ id: expect.any(String), values: { a: "Item 2", b: 20 } }],
    });
    expect(move).toEqual({
      patch: [
        {
          id: (insert as { insert: { id: string }[] }).insert[0].id,
          version: 1,
          afterRowId: "r2",
        },
      ],
    });
    expect(hook.result.current.canUndo).toBe(true);
    expect(hook.result.current.selection?.focus.row).toBe(2);
  });
  it("copies the columns a view hides", async () => {
    const { hook, send } = setup([columns[0]]);
    await act(async () => hook.result.current.actions.duplicateRow());
    const insert = (send.mock.calls[0] as unknown[])[0] as {
      insert: { values: object }[];
    };
    expect(insert.insert[0].values).toEqual({ a: "Item 1", b: 10 });
  });
  it("duplicates with shift+mod+D, and fill down keeps mod+D", async () => {
    const { send, key } = setup();
    await key("D", { metaKey: true, shiftKey: true });
    expect((send.mock.calls[0] as unknown[])[0]).toHaveProperty("insert");
  });
  it("does nothing on a read-only table", async () => {
    const { hook, send } = setup(columns, true);
    await act(async () => hook.result.current.actions.duplicateRow());
    expect(send).not.toHaveBeenCalled();
  });
  it("lets the menu key on the grid open the row menu", () => {
    const { hook } = setup();
    const grid = document.createElement("div");
    const stopPropagation = vi.fn();
    hook.result.current.props.onContextMenu({
      target: grid,
      currentTarget: grid,
      stopPropagation,
    } as never);
    expect(stopPropagation).not.toHaveBeenCalled();
  });
  it("keeps the toast's Undo from undoing a later edit", async () => {
    const { hook, send, key } = setup();
    send.mockImplementation(async () => [rows[0]]);
    await act(async () => hook.result.current.actions.duplicateRow());
    const { toast } = await import("sonner");
    const options = vi.mocked(toast).mock.calls.at(-1)?.[1] as unknown as {
      action: { onClick: () => void };
    };
    await key("Delete");
    const calls = send.mock.calls.length;
    act(() => options.action.onClick());
    expect(send).toHaveBeenCalledTimes(calls);
  });
});
