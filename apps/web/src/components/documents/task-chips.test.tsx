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

const refsIn = (doc: string) =>
  documentTaskRefs(
    EditorState.create({
      doc,
      extensions: markdown({ base: markdownLanguage }),
    }),
  );

describe("documentTaskRefs", () => {
  it("finds Task links in links, autolinks and bare URLs, each once", () => {
    const text = [
      `Plan: [launch page](/tasks/SOK-1) and https://${HOST}/tasks/SOK-2.`,
      `- [ ] <https://${HOST}/tasks/SOK-3>`,
      "Again [here](/tasks/SOK-1) and [brackets](</tasks/SOK-5>)",
      "[elsewhere](https://evil.example/tasks/SOK-4) [page](/projects/p1)",
    ].join("\n");
    expect(refsIn(text)).toEqual(["SOK-1", "SOK-2", "SOK-3", "SOK-5"]);
  });

  it("skips code of every fence, inline code and images, then stops at twenty", () => {
    const code = [
      "```\n[x](/tasks/SOK-9)\n```",
      "~~~\n[x](/tasks/SOK-7)\n~~~",
      "`[x](/tasks/SOK-8)`",
      "![shot](/tasks/SOK-6)",
    ].join("\n\n");
    expect(refsIn(code)).toEqual([]);
    const many = Array.from({ length: 25 }, (_, i) => `[t](/tasks/T-${i})`);
    // Code examples first can't crowd out the real links after them.
    expect(refsIn(`${code}\n\n${many.join(" ")}`)).toHaveLength(20);
  });
});

const chip: TaskChip = {
  ref: "SOK-1",
  href: "/tasks/SOK-1",
  name: "Write the launch page",
  status: TaskStatus.RUNNING,
  statusLabel: "Running",
  owner: "Bo",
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
  it("keeps a long first word out of the unbreakable part", async () => {
    const long = "Supercalifragilisticexpialidocious".repeat(2);
    const v = mount(`x\n\nhttps://${HOST}/tasks/SOK-1`, {
      watch: (_refs, emit) => {
        emit(new Map([["SOK-1", { ...chip, name: `${long} launch` }]]));
        return () => {};
      },
      open: () => {},
    });
    await vi.waitFor(() =>
      expect(v.dom.querySelector(".cm-task-chip")).not.toBeNull(),
    );
    const nowrap = v.dom.querySelector(".cm-task-chip > .whitespace-nowrap");
    expect(nowrap?.textContent).toBe("S");
    expect(v.dom.querySelector(".cm-task-chip")?.textContent).toBe(
      `${long} launch · Running · Bo · Due 12 Dec`,
    );
  });

  it("shows a chip after a <…> link destination too", async () => {
    const v = mount("See [launch page](</tasks/SOK-1>)", {
      watch: (_refs, emit) => {
        emit(new Map([["SOK-1", chip]]));
        return () => {};
      },
      open: () => {},
    });
    await vi.waitFor(() =>
      expect(v.dom.querySelector(".cm-task-chip")).not.toBeNull(),
    );
  });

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
        "Running · Bo · Due 12 Dec",
      ),
    );
    const el = v.dom.querySelector<HTMLAnchorElement>(".cm-task-chip")!;
    expect(el.getAttribute("href")).toBe("/tasks/SOK-1");
    expect(el.getAttribute("aria-label")).toBe(
      "Write the launch page: Running · Bo · Due 12 Dec",
    );
    // Cmd or Ctrl click keeps the browser's new-tab handling.
    const newTab = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      metaKey: true,
    });
    el.dispatchEvent(newTab);
    expect(newTab.defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
    el.click();
    expect(open).toHaveBeenCalledWith(chip);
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
    expect(v.dom.querySelector(".cm-task-chip")?.textContent).toBe(
      "Write the launch page · Running · Bo · Due 12 Dec",
    );
    // The dot stays with the first character only, so even a long first
    // word ("Write…" or a 60-letter one) wraps on a narrow screen.
    expect(
      v.dom.querySelector(".cm-task-chip > .whitespace-nowrap")?.textContent,
    ).toBe("W");
    // Inline text that wraps with its line: no box that could outgrow it.
    expect(v.dom.querySelector(".cm-task-chip")?.className).not.toMatch(
      /flex|nowrap|truncate|max-w/,
    );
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

  it("finds a link past the first parse once parsing reaches it, without an edit", async () => {
    const watch = vi.fn((_refs: string[]) => () => {});
    // Longer than the first parse slice, inside the parse-ahead window: the
    // tail is parsed in the background.
    mount(`${"Some plan text.\n\n".repeat(5_000)}[t](/tasks/SOK-9)`, {
      watch,
      open: () => {},
    });
    expect(watch.mock.calls[0]?.[0]).toEqual([]);
    await vi.waitFor(
      () =>
        expect(watch).toHaveBeenLastCalledWith(["SOK-9"], expect.any(Function)),
      { timeout: 15_000 },
    );
  }, 20_000);
});
