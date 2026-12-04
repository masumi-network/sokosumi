import {
  type Extension,
  Facet,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { type EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import type { TaskStatus } from "@sokosumi/core-client";
import { getTaskStatusDotColorClass } from "@/app/tasks/components/task-status-badge";
import { taskLinkRef } from "@/lib/tasks/task-link-ref";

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
  open(href: string): void;
}

const LINK =
  /\]\(\s*<?([^)\s>]+)|<([a-z][\w+.-]*:[^>\s]+)>|(https?:\/\/[^\s)<>\]]+)/gi;

function pageHost(): string | undefined {
  return typeof location === "undefined" ? undefined : location.host;
}

/** The Tasks a Document links to, in order, each once, outside code. */
export function documentTaskRefs(text: string, host = pageHost()): string[] {
  const refs = new Set<string>();
  let inFence = false;
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const m of line.replace(/`[^`]*`/g, "").matchAll(LINK)) {
      const href = (m[1] ?? m[2] ?? m[3] ?? "").replace(/[.,;:!?]+$/, "");
      const ref = taskLinkRef(href, host);
      if (ref) refs.add(ref);
      if (refs.size === MAX_TASK_CHIPS) return [...refs];
    }
  }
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
  (href: string) => void,
  (href: string) => void
>({
  combine: (all) => all[0] ?? (() => {}),
});

/** The chip for a link at `href`, if the reader may see one. */
export function taskChipFor(
  view: EditorView,
  href: string,
): TaskChip | undefined {
  const chips = view.state.field(taskChipField, false);
  const ref = chips?.size ? taskLinkRef(href, pageHost()) : null;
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
      o.chip.due === this.chip.due
    );
  }
  toDOM(view: EditorView) {
    const { chip } = this;
    const state = [chip.statusLabel, chip.due].filter(Boolean).join(" · ");
    const a = document.createElement("a");
    a.href = chip.href;
    a.className =
      "cm-task-chip mx-1 inline-flex max-w-80 items-center gap-1.5 rounded-md border border-border bg-background px-2 align-baseline text-sm leading-6 text-foreground no-underline hover:bg-quinary";
    a.contentEditable = "false";
    a.setAttribute("aria-label", `${chip.name}: ${state}`);
    a.title = chip.name;
    const dot = document.createElement("span");
    dot.setAttribute("aria-hidden", "true");
    dot.className = `size-2 shrink-0 rounded-full ${getTaskStatusDotColorClass(chip.status)}`;
    a.append(dot);
    if (this.named) {
      // A long name gives way; the status, the point of the chip, never does.
      const name = document.createElement("span");
      name.className = "min-w-0 truncate";
      name.textContent = `${chip.name} ·`;
      a.append(name);
    }
    const label = document.createElement("span");
    label.className = "shrink-0 whitespace-nowrap";
    label.textContent = state;
    a.append(label);
    a.onmousedown = (e) => e.preventDefault();
    a.onclick = (e) => {
      e.preventDefault();
      view.state.facet(taskChipOpen)(chip.href);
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
      const refs = documentTaskRefs(view.state.doc.toString());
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
        if (!u.docChanged) return;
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
  return [taskChipField, taskChipOpen.of((href) => source.open(href)), watcher];
}
