import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { TaskStatus } from "@sokosumi/core-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { livePreview, markdownLanguage } from "./live-preview";
import {
  documentTaskRefs,
  type TaskChip,
  type TaskChipSource,
  taskChips,
} from "./task-chips";

const HOST = "app.sokosumi.com";

describe("documentTaskRefs", () => {
  it("finds Task links in links, autolinks and bare URLs, each once", () => {
    const text = [
      "Plan: [launch page](/tasks/SOK-1) and https://app.sokosumi.com/tasks/SOK-2.",
      "- [ ] <https://app.sokosumi.com/tasks/SOK-3>",
      "Again [here](/tasks/SOK-1)",
      "[elsewhere](https://evil.example/tasks/SOK-4) [page](/projects/p1)",
    ].join("\n");
    expect(documentTaskRefs(text, HOST)).toEqual(["SOK-1", "SOK-2", "SOK-3"]);
  });

  it("skips code and stops at twenty", () => {
    const many = Array.from({ length: 25 }, (_, i) => `/tasks/T-${i}`)
      .map((h) => `[t](${h})`)
      .join(" ");
    expect(
      documentTaskRefs("```\n[x](/tasks/SOK-9)\n```\n`/tasks/SOK-8`", HOST),
    ).toEqual([]);
    expect(documentTaskRefs(many, HOST)).toHaveLength(20);
  });
});

const chip: TaskChip = {
  ref: "SOK-1",
  href: "/tasks/SOK-1",
  name: "Write the launch page",
  status: TaskStatus.RUNNING,
  statusLabel: "Running",
  due: "Due 12 Dec",
};

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function mount(doc: string, source: TaskChipSource) {
  const parent = document.createElement("div");
  document.body.append(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage }),
        livePreview,
        taskChips(source),
      ],
    }),
  });
  return view;
}

describe("taskChips", () => {
  it("shows the live status after a Task link and opens the Task", async () => {
    const open = vi.fn();
    const source: TaskChipSource = {
      watch: (refs, emit) => {
        expect(refs).toEqual(["SOK-1"]);
        emit(new Map([["SOK-1", chip]]));
        return () => {};
      },
      open,
    };
    const v = mount("See [launch page](/tasks/SOK-1) today", source);
    await vi.waitFor(() =>
      expect(v.dom.querySelector(".cm-task-chip")?.textContent).toBe(
        "Running · Due 12 Dec",
      ),
    );
    const el = v.dom.querySelector<HTMLAnchorElement>(".cm-task-chip")!;
    expect(el.getAttribute("href")).toBe("/tasks/SOK-1");
    expect(el.getAttribute("aria-label")).toBe(
      "Write the launch page: Running · Due 12 Dec",
    );
    el.click();
    expect(open).toHaveBeenCalledWith("/tasks/SOK-1");
  });

  it("shows the Task's name in place of a bare link", async () => {
    const v = mount(`x\n\nhttps://${HOST}/tasks/SOK-1`, {
      watch: (_refs, emit) => {
        emit(new Map([["SOK-1", chip]]));
        return () => {};
      },
      open: () => {},
    });
    await vi.waitFor(() =>
      expect(v.dom.querySelector(".cm-task-chip")).not.toBeNull(),
    );
    // The name may truncate; the status sits in its own span that never does.
    const parts = [
      ...v.dom.querySelectorAll(".cm-task-chip > span:not([aria-hidden])"),
    ].map((s) => [s.textContent, s.className]);
    expect(parts).toEqual([
      ["Write the launch page ·", "min-w-0 truncate"],
      ["Running · Due 12 Dec", "shrink-0 whitespace-nowrap"],
    ]);
    expect(v.dom.textContent).not.toContain("/tasks/SOK-1");
  });

  it("keeps the plain link when the reader gets no chip", async () => {
    const v = mount("See [launch page](/tasks/SOK-1)", {
      watch: (_refs, emit) => {
        emit(new Map());
        return () => {};
      },
      open: () => {},
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(v.dom.querySelector(".cm-task-chip")).toBeNull();
    expect(v.dom.textContent).toContain("launch page");
  });

  it("withdraws a chip when access is no longer confirmed", async () => {
    let emit: (m: Map<string, TaskChip>) => void = () => {};
    const v = mount("See [launch page](/tasks/SOK-1)", {
      watch: (_refs, e) => {
        emit = e;
        e(new Map([["SOK-1", chip]]));
        return () => {};
      },
      open: () => {},
    });
    await vi.waitFor(() =>
      expect(v.dom.querySelector(".cm-task-chip")).not.toBeNull(),
    );
    emit(new Map());
    await vi.waitFor(() =>
      expect(v.dom.querySelector(".cm-task-chip")).toBeNull(),
    );
  });

  it("watches the new links after an edit and stops on destroy", async () => {
    const stop = vi.fn();
    const watch = vi.fn((_refs: string[]) => stop);
    const v = mount("nothing yet", { watch, open: () => {} });
    expect(watch).toHaveBeenLastCalledWith([], expect.any(Function));
    v.dispatch({ changes: { from: 0, insert: "[t](/tasks/SOK-7) " } });
    await vi.waitFor(() =>
      expect(watch).toHaveBeenLastCalledWith(["SOK-7"], expect.any(Function)),
    );
    expect(stop).toHaveBeenCalledTimes(1);
    v.destroy();
    view = null;
    expect(stop).toHaveBeenCalledTimes(2);
  });
});
