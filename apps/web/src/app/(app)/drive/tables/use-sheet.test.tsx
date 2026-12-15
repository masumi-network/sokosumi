import type { TableColumn, TableRow } from "@sokosumi/core-client";
import { act, renderHook } from "@testing-library/react";
import { toast } from "sonner";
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
  const send = vi.fn(async (_body: unknown) => rows);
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
  return { hook, send, key, live, el };
}

function pasteText(hook: ReturnType<typeof setup>["hook"], text: string) {
  const el = document.createElement("div");
  return act(async () =>
    hook.result.current.props.onPaste({
      target: el,
      currentTarget: el,
      preventDefault() {},
      clipboardData: { getData: () => text },
    } as never),
  );
}

describe("useSheet", () => {
  it("gives the grid focus back after New row, so Ctrl+V pastes into it", async () => {
    const { hook, el, send } = setup();
    const focus = vi.spyOn(el, "focus");
    const button = document.body.appendChild(document.createElement("button"));
    button.focus();
    let answer = (_rows: TableRow[]) => {};
    send.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    act(() => hook.result.current.actions.insertRow("end"));
    expect(focus).not.toHaveBeenCalled();
    await act(async () => answer(rows));
    await vi.waitFor(() => expect(focus).toHaveBeenCalled());
    button.remove();
  });
  it("leaves focus alone when the person moved on before the row landed", async () => {
    const { hook, el, send } = setup();
    const focus = vi.spyOn(el, "focus");
    const button = document.body.appendChild(document.createElement("button"));
    const other = document.body.appendChild(document.createElement("input"));
    button.focus();
    let answer = (_rows: TableRow[]) => {};
    send.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    act(() => hook.result.current.actions.insertRow("end"));
    other.focus();
    await act(async () => answer(rows));
    await vi.waitFor(() => expect(hook.result.current.canUndo).toBe(true));
    expect(focus).not.toHaveBeenCalled();
    button.remove();
    other.remove();
  });
  it("pastes rows below like Sheets and leaves out values that don't fit", async () => {
    const { hook, send, key } = setup();
    key("ArrowDown");
    key("ArrowDown");
    const el = document.createElement("div");
    await act(async () =>
      hook.result.current.props.onPaste({
        target: el,
        currentTarget: el,
        preventDefault() {},
        clipboardData: { getData: () => "Pens\tmany\nInk\t7\n" },
      } as never),
    );
    expect(send).toHaveBeenCalledTimes(1);
    const body = (send.mock.calls[0] as unknown[])[0] as {
      patch: { id: string; values: object }[];
      insert: { values: object }[];
    };
    // "many" is not a number: the cell keeps its value, nothing is guessed.
    expect(body.patch).toEqual([
      expect.objectContaining({ id: "r3", values: { a: "Pens" } }),
    ]);
    expect(body.insert.map((row) => row.values)).toEqual([{ a: "Ink", b: 7 }]);
    // One toast, so the warning isn't stacked behind the one with Undo.
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(
      "added. pasteSkipped",
      expect.anything(),
    );
    expect(hook.result.current.canUndo).toBe(true);
  });
  it("leaves out a value Core would refuse, so the rest still saves", async () => {
    const { hook, send, key } = setup();
    key("ArrowDown");
    key("ArrowDown");
    await pasteText(hook, `${"x".repeat(2001)}\t5`);
    const body = (send.mock.calls[0] as unknown[])[0] as {
      patch: { values: object }[];
    };
    expect(body.patch[0].values).toEqual({ b: 5 });
    expect(toast).toHaveBeenCalledWith(
      "updated. pasteSkipped",
      expect.anything(),
    );
  });
  it("still says what was left out when nothing else fits", async () => {
    const { hook, send, key } = setup();
    key("ArrowRight");
    await pasteText(hook, "many");
    expect(send).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("pasteSkipped");
  });
  it("still says what was left out when the rest is unchanged", async () => {
    const { hook, send } = setup();
    // Row 1 already holds "Item 1"; "lots" is not a number.
    await pasteText(hook, "Item 1\tlots");
    expect(send).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("pasteSkipped");
  });
  it("refuses a paste over 100 rows, so it saves and undoes in one step", async () => {
    const { hook, send } = setup();
    await pasteText(
      hook,
      Array.from({ length: 101 }, (_, i) => `Row ${i}`).join("\n"),
    );
    expect(send).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("pasteTooBig");
  });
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
  /** Core's answer to an insert: the new row, as saved. */
  const saved = async (body: unknown) => {
    const insert = (body as { insert?: { id: string }[] }).insert;
    return insert
      ? [{ ...rows[0], id: insert[0].id, version: 3 } as TableRow]
      : [];
  };
  const toastUndo = async () => {
    const { toast } = await import("sonner");
    return (
      vi.mocked(toast).mock.calls.at(-1)?.[1] as unknown as {
        action: { onClick: () => void };
      }
    ).action.onClick;
  };
  it("appends a copy of the cursor row in one write", async () => {
    const { hook, send, key } = setup();
    send.mockImplementation(saved);
    key("ArrowDown");
    await act(async () => hook.result.current.actions.duplicateRow());
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as unknown[])[0]).toEqual({
      insert: [{ id: expect.any(String), values: { a: "Item 2", b: 20 } }],
    });
  });
  it("undoes the copy from the toast before the rows are read again", async () => {
    // getRows still lists the three old rows: only the saved answer knows the copy.
    const { hook, send } = setup();
    send.mockImplementation(saved);
    await act(async () => hook.result.current.actions.duplicateRow());
    const id = (
      (send.mock.calls[0] as unknown[])[0] as {
        insert: { id: string }[];
      }
    ).insert[0].id;
    const undo = await toastUndo();
    await act(async () => undo());
    expect((send.mock.calls[1] as unknown[])[0]).toEqual({
      patch: [{ id, version: 3, archived: true }],
    });
  });
  it("copies the columns a view hides", async () => {
    const { hook, send } = setup([columns[0]]);
    await act(async () => hook.result.current.actions.duplicateRow());
    const insert = (send.mock.calls[0] as unknown[])[0] as {
      insert: { values: object }[];
    };
    expect(insert.insert[0].values).toEqual({ a: "Item 1", b: 10 });
  });
  it("duplicates with Alt+Shift+D, whatever character the layout types", async () => {
    const { hook, send } = setup();
    send.mockImplementation(saved);
    const el = document.createElement("div");
    await act(async () =>
      hook.result.current.props.onKeyDown({
        key: "Î",
        code: "KeyD",
        altKey: true,
        shiftKey: true,
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
      } as never),
    );
    expect((send.mock.calls[0] as unknown[])[0]).toHaveProperty("insert");
  });
  it("leaves mod+D to fill down", async () => {
    const { send, key } = setup();
    key("ArrowDown", { shiftKey: true });
    await key("d", { metaKey: true });
    expect((send.mock.calls[0] as unknown[])[0]).toEqual({
      patch: [expect.objectContaining({ id: "r2", values: { a: "Item 1" } })],
    });
  });
  it("does nothing on a read-only table", async () => {
    const { hook, send } = setup(columns, true);
    await act(async () => hook.result.current.actions.duplicateRow());
    expect(send).not.toHaveBeenCalled();
  });
  it("does not stop a context menu event aimed at the grid itself", () => {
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
  it("ignores the toast's Undo once a later edit is on the stack", async () => {
    const { hook, send, key } = setup();
    send.mockImplementation(saved);
    await act(async () => hook.result.current.actions.duplicateRow());
    const undo = await toastUndo();
    key("ArrowUp", { metaKey: true });
    await key("Delete");
    const afterDelete = send.mock.calls.length;
    expect(afterDelete).toBe(2);
    expect(hook.result.current.canUndo).toBe(true);
    await act(async () => undo());
    expect(send).toHaveBeenCalledTimes(afterDelete);
  });
  it("ignores a cleared toast's Undo once a later edit is on the stack", async () => {
    const { hook, send, key } = setup();
    key("ArrowDown", { shiftKey: true });
    await key("Delete");
    const undo = await toastUndo();
    key("ArrowDown");
    await key("Delete");
    expect(send).toHaveBeenCalledTimes(2);
    expect(hook.result.current.canUndo).toBe(true);
    await act(async () => undo());
    expect(send).toHaveBeenCalledTimes(2);
  });
});
