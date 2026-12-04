import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  Facet,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { type EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import type { TaskStatus } from "@sokosumi/core-client";
import { getTaskStatusDotColorClass } from "@/app/tasks/components/task-status-badge";
import { taskLinkRef } from "@/lib/tasks/task-link-ref";

/** A Markdown syntax node, as the tree's `iterate` hands it over. */
interface UrlNode {
  from: number;
  to: number;
  node: { parent: { name: string } | null };
}

/** More would turn a plan into a board, and each one is a read. */
const MAX_TASK_CHIPS = 20;
/** Typing settles before the links are read again. */
const RESCAN_MS = 400;

/** What a reader who can open the Task sees beside its link. */
export interface TaskChip {
  ref: string;
  href: string;
  name: string;
  status: TaskStatus;
  statusLabel: string;
  /** The assignee's name; none when unassigned. */
  owner?: string;
  /** Already worded, e.g. "Due 12 Dec". */
  due?: string;
}

/**
 * Where chips come from. `watch` reports the chips the reader may see for
 * `refs`, again whenever that changes; a ref without a chip keeps its plain
 * link. It returns a stop function.
 */
export interface TaskChipSource {
  watch(
    refs: string[],
    emit: (chips: ReadonlyMap<string, TaskChip>) => void,
  ): () => void;
  open(chip: TaskChip): void;
}

function pageHost(): string | undefined {
  return typeof location === "undefined" ? undefined : location.host;
}

/** The link a Markdown `URL` node names: `<…>` destinations lose their brackets. */
export function urlNodeHref(text: string): string {
  return text.replace(/^<(.*)>$/, "$1");
}

/** The Task a `URL` node links to, unless it sits in an image. */
function urlNodeRef(state: EditorState, node: UrlNode): string | null {
  if (node.node.parent?.name === "Image") return null;
  return taskLinkRef(
    urlNodeHref(state.sliceDoc(node.from, node.to)),
    pageHost(),
  );
}

/**
 * The Tasks a Document links to, in order, each once. Read from the same
 * Markdown tree the live preview draws, so code and images never count.
 */
export function documentTaskRefs(state: EditorState): string[] {
  const refs = new Set<string>();
  // What is parsed so far; the watcher scans again as parsing goes on.
  syntaxTree(state).iterate({
    enter(node) {
      if (refs.size === MAX_TASK_CHIPS) return false;
      if (node.name !== "URL") return;
      const ref = urlNodeRef(state, node);
      if (ref) refs.add(ref);
    },
  });
  return [...refs];
}

const setTaskChips = StateEffect.define<ReadonlyMap<string, TaskChip>>();

const taskChipField = StateField.define<ReadonlyMap<string, TaskChip>>({
  create: () => new Map(),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTaskChips)) value = e.value;
    return value;
  },
});

const taskChipOpen = Facet.define<
  (chip: TaskChip) => void,
  (chip: TaskChip) => void
>({
  combine: (all) => all[0] ?? (() => {}),
});

/** The chip for a `URL` node, if the reader may see one. */
export function taskChipFor(
  view: EditorView,
  node: UrlNode,
): TaskChip | undefined {
  const chips = view.state.field(taskChipField, false);
  const ref = chips?.size ? urlNodeRef(view.state, node) : null;
  return ref ? chips?.get(ref) : undefined;
}

export class TaskChipWidget extends WidgetType {
  constructor(
    readonly chip: TaskChip,
    /** A bare link has no words of its own, so the chip names the Task. */
    readonly named: boolean,
  ) {
    super();
  }
  eq(o: TaskChipWidget) {
    return (
      o.named === this.named &&
      o.chip.href === this.chip.href &&
      o.chip.name === this.chip.name &&
      o.chip.status === this.chip.status &&
      o.chip.statusLabel === this.chip.statusLabel &&
      o.chip.owner === this.chip.owner &&
      o.chip.due === this.chip.due
    );
  }
  toDOM(view: EditorView) {
    const { chip } = this;
    const state = [chip.statusLabel, chip.owner, chip.due]
      .filter(Boolean)
      .join(" · ");
    const a = document.createElement("a");
    a.href = chip.href;
    a.className =
      "cm-task-chip mx-1 inline-flex max-w-[min(100%,20rem)] items-center gap-1.5 rounded-md border border-border bg-background px-2 align-baseline text-sm leading-6 text-foreground no-underline hover:bg-quinary";
    a.contentEditable = "false";
    a.setAttribute("aria-label", `${chip.name}: ${state}`);
    a.title = chip.name;
    const dot = document.createElement("span");
    dot.setAttribute("aria-hidden", "true");
    dot.className = `size-2 shrink-0 rounded-full ${getTaskStatusDotColorClass(chip.status)}`;
    a.append(dot);
    // Names give way; status and due date, the point of the chip, never do.
    const parts: [string | undefined, boolean][] = [
      [this.named ? `${chip.name} ·` : undefined, true],
      [chip.statusLabel, false],
      [chip.owner && `· ${chip.owner}`, true],
      [chip.due && `· ${chip.due}`, false],
    ];
    for (const [text, shrinks] of parts) {
      if (!text) continue;
      const part = document.createElement("span");
      part.className = shrinks
        ? "min-w-0 truncate"
        : "shrink-0 whitespace-nowrap";
      part.textContent = text;
      a.append(part);
    }
    a.onmousedown = (e) => e.preventDefault();
    a.onclick = (e) => {
      // Cmd, Ctrl, Shift or middle click keep the browser's own tab handling.
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return;
      e.preventDefault();
      view.state.facet(taskChipOpen)(chip);
    };
    return a;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * Task links in a Document show the Task's live status, read through
 * `source` with the reader's own access. The decorations are drawn by the
 * live preview (`live-preview.ts`), so Source mode shows plain text.
 */
export function taskChips(source: TaskChipSource): Extension {
  const watcher = ViewPlugin.define((view) => {
    let key: string | null = null;
    let stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const scan = () => {
      const refs = documentTaskRefs(view.state);
      const next = refs.join(" ");
      if (next === key) return;
      key = next;
      stop();
      stop = source.watch(refs, (chips) =>
        // A source may answer while the editor is still updating.
        queueMicrotask(() => {
          if (live) view.dispatch({ effects: setTaskChips.of(chips) });
        }),
      );
    };
    scan();
    return {
      update(u) {
        if (!u.docChanged && syntaxTree(u.startState) === syntaxTree(u.state))
          return;
        clearTimeout(timer);
        timer = setTimeout(scan, RESCAN_MS);
      },
      destroy() {
        live = false;
        clearTimeout(timer);
        stop();
      },
    };
  });
  return [taskChipField, taskChipOpen.of((chip) => source.open(chip)), watcher];
}
