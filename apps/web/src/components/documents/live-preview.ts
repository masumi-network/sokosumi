import { markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";

import { TaskChipWidget, taskChipFor } from "./task-chips";

export { markdownLanguage };

const hidden = Decoration.replace({});
const line = (cls: string) => Decoration.line({ class: cls });
const mark = (cls: string) => Decoration.mark({ class: cls });

class Checkbox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly from: number,
  ) {
    super();
  }
  eq(other: Checkbox) {
    return other.checked === this.checked && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "cm-task";
    box.onmousedown = (e) => e.preventDefault();
    box.onclick = () =>
      view.dispatch({
        changes: {
          from: this.from + 1,
          to: this.from + 2,
          insert: this.checked ? " " : "x",
        },
      });
    return box;
  }
  ignoreEvent() {
    return false;
  }
}

class Bullet extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-bullet";
    el.textContent = "•";
    return el;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(o: ImageWidget) {
    return o.src === this.src && o.alt === this.alt;
  }
  toDOM() {
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.className = "cm-image";
    img.loading = "lazy";
    return img;
  }
}

/** Cells of one pipe-table row. */
function cellsOf(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());
}

class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly from: number,
  ) {
    super();
  }
  eq(o: TableWidget) {
    return o.source === this.source && o.from === this.from;
  }
  toDOM(view: EditorView) {
    const [head, rule, ...body] = this.source.split("\n");
    const align = cellsOf(rule ?? "").map((c) =>
      /^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : "left",
    );
    const table = document.createElement("table");
    table.className = "cm-rendered-table";
    Object.assign(table.style, {
      width: "100%",
      borderCollapse: "collapse",
      margin: "12px 0",
      fontSize: "14px",
      lineHeight: "22px",
      cursor: "text",
    });
    const row = (cells: string[], tag: "th" | "td") => {
      const tr = document.createElement("tr");
      cells.forEach((text, i) => {
        const cell = document.createElement(tag);
        cell.textContent = text;
        cell.style.textAlign = align[i] ?? "left";
        cell.style.padding = "8px 16px 8px 0";
        cell.style.borderBottom = "1px solid var(--border)";
        if (tag === "th") {
          cell.style.fontWeight = "600";
          cell.style.color = "var(--muted-foreground)";
        }
        tr.appendChild(cell);
      });
      return tr;
    };
    table.appendChild(row(cellsOf(head ?? ""), "th"));
    for (const r of body)
      if (r.trim()) table.appendChild(row(cellsOf(r), "td"));
    // Clicking puts the caret in the table, which swaps this back for its source.
    table.onmousedown = (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    };
    return table;
  }
  ignoreEvent() {
    return false;
  }
}

const HEADING = /^(?:ATX|Setext)Heading([1-6])$/;
const INLINE_MARKS = new Set([
  "EmphasisMark",
  "CodeMark",
  "StrikethroughMark",
  "LinkMark",
  "URL",
]);
const INLINE_STYLE: Record<string, string> = {
  StrongEmphasis: "cm-strong",
  Emphasis: "cm-em",
  InlineCode: "cm-code",
  Strikethrough: "cm-strike",
  Link: "cm-link",
};

function build(view: EditorView): DecorationSet {
  const out: Range<Decoration>[] = [];
  const { state } = view;
  const sel = state.selection.main;
  const activeFrom = state.doc.lineAt(sel.from).number;
  const activeTo = state.doc.lineAt(sel.to).number;
  // Markers show on the caret's line only while the editor has focus: a page
  // opened to read shows no `#` and `**` at all.
  const focused = view.hasFocus;
  const onActive = (from: number, to: number) =>
    focused &&
    state.doc.lineAt(to).number >= activeFrom &&
    state.doc.lineAt(from).number <= activeTo;
  // Only what is on screen is decorated, so a 40,000-line file costs the same
  // as a short one.
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        const name = node.name;
        const h = HEADING.exec(name);
        if (h) {
          for (let p = node.from; p <= node.to; ) {
            const l = state.doc.lineAt(p);
            out.push(line(`cm-h${h[1]}`).range(l.from));
            p = l.to + 1;
          }
          return;
        }
        if (name === "HeaderMark") {
          if (!onActive(node.from, node.to)) {
            const end =
              state.doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
            out.push(hidden.range(node.from, node.to + end));
          }
          return;
        }
        if (name === "FencedCode") {
          const first = state.doc.lineAt(node.from);
          const last = state.doc.lineAt(node.to);
          const showFences = onActive(node.from, node.to);
          for (let p = node.from; p <= node.to; ) {
            const l = state.doc.lineAt(p);
            const isFence =
              l.number === first.number || l.number === last.number;
            out.push(
              line(
                isFence && !showFences
                  ? "cm-codeblock cm-fence"
                  : "cm-codeblock",
              ).range(l.from),
            );
            if (isFence && !showFences && l.to > l.from) {
              out.push(hidden.range(l.from, l.to));
            }
            p = l.to + 1;
          }
          return false;
        }
        if (name === "Blockquote") {
          const cls = "cm-quote";
          for (let p = node.from; p <= node.to; ) {
            const l = state.doc.lineAt(p);
            out.push(line(cls).range(l.from));
            p = l.to + 1;
          }
          return;
        }
        if (name === "QuoteMark") {
          if (!onActive(node.from, node.to)) {
            const end =
              state.doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
            out.push(hidden.range(node.from, node.to + end));
          }
          return;
        }
        if (name === "TaskMarker") {
          const checked = /x/i.test(state.doc.sliceString(node.from, node.to));
          out.push(
            Decoration.replace({
              widget: new Checkbox(checked, node.from),
            }).range(node.from, node.to),
          );
          return;
        }
        if (name === "HorizontalRule") {
          out.push(line("cm-hr").range(state.doc.lineAt(node.from).from));
          if (!onActive(node.from, node.to) && node.to > node.from) {
            out.push(hidden.range(node.from, node.to));
          }
          return;
        }
        if (name === "ListMark") {
          const mark = state.doc.sliceString(node.from, node.to);
          const task = /^\s\[[ xX]\]/.test(
            state.doc.sliceString(node.to, node.to + 5),
          );
          if (/^[-*+]$/.test(mark) && task && !onActive(node.from, node.to)) {
            // The box stands for the marker.
            out.push(hidden.range(node.from, node.to + 1));
          }
          if (/^[-*+]$/.test(mark) && !task && !onActive(node.from, node.to)) {
            out.push(
              Decoration.replace({ widget: new Bullet() }).range(
                node.from,
                node.to,
              ),
            );
          }
          return;
        }
        if (name === "Image") {
          const m = /^!\[([^\]]*)\]\(([^)\s]+)[^)]*\)$/.exec(
            state.doc.sliceString(node.from, node.to),
          );
          if (m && !onActive(node.from, node.to)) {
            out.push(
              Decoration.replace({
                widget: new ImageWidget(m[2] ?? "", m[1] ?? ""),
              }).range(node.from, node.to),
            );
          }
          return false;
        }
        if (name === "Table") return false; // drawn by `tableBlocks`
        if (name === "URL") {
          const chip = taskChipFor(view, state.sliceDoc(node.from, node.to));
          const parent = node.node.parent;
          if (chip && parent?.name === "Link") {
            // The link keeps its words; the status follows them.
            out.push(
              Decoration.widget({
                widget: new TaskChipWidget(chip, false),
                side: 1,
              }).range(parent.to),
            );
          } else if (chip) {
            const whole = parent?.name === "Autolink" ? parent : node;
            if (!onActive(whole.from, whole.to)) {
              out.push(
                Decoration.replace({
                  widget: new TaskChipWidget(chip, true),
                }).range(whole.from, whole.to),
              );
              return false;
            }
          }
        }
        const style = INLINE_STYLE[name];
        if (style && node.to > node.from) {
          out.push(mark(style).range(node.from, node.to));
          return;
        }
        if (INLINE_MARKS.has(name)) {
          const parent = node.node.parent;
          // Fences stay visible, as a quiet marker of where code starts.
          if (parent?.name === "FencedCode") return;
          const touched =
            focused && parent
              ? sel.from <= parent.to && sel.to >= parent.from
              : false;
          // A link keeps its text and hides `](url)` until the caret is in it.
          if (!touched && node.to > node.from) {
            out.push(hidden.range(node.from, node.to));
          }
        }
      },
    });
  }
  return Decoration.set(out, true);
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.selectionSet ||
        u.viewportChanged ||
        u.transactions.length
      ) {
        this.decorations = build(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

function buildTables(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  const sel = state.selection.main;
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "Table") return;
      // Rendered until the caret is inside it, then its source is shown.
      const inside = sel.to >= node.from && sel.from <= node.to;
      if (!inside && node.to > node.from) {
        out.push(
          Decoration.replace({
            widget: new TableWidget(
              state.sliceDoc(node.from, node.to),
              node.from,
            ),
            block: true,
          }).range(node.from, node.to),
        );
      }
      return false;
    },
  });
  return Decoration.set(out, true);
}

/** Tables are block widgets, which only a state field may provide. */
export const tableBlocks = StateField.define<DecorationSet>({
  create: buildTables,
  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value;
    if (tr.docChanged) {
      // Typing elsewhere only moves the widgets; a pipe or a change inside a
      // table redraws them.
      let touches = false;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        if (inserted.toString().includes("|")) touches = true;
        value.between(fromA, toA, () => {
          touches = true;
        });
      });
      if (!touches) return value.map(tr.changes);
    }
    return buildTables(tr.state);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Typography in the app's tokens. The same numbers as the read view. */
export const documentTheme = EditorView.theme({
  "&": {
    color: "var(--foreground)",
    backgroundColor: "transparent",
    fontSize: "17px",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "inherit",
    lineHeight: "28px",
    overflow: "visible",
  },
  ".cm-content": {
    caretColor: "var(--primary)",
    padding: "0",
    fontFamily: "inherit",
  },
  ".cm-line": { padding: "0" },
  ".cm-cursor": { borderLeftColor: "var(--primary)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection":
    {
      backgroundColor:
        "color-mix(in srgb, var(--primary) 25%, transparent) !important",
    },
  ".cm-h1": {
    fontSize: "34px",
    lineHeight: "40px",
    fontWeight: "650",
    letterSpacing: "-0.02em",
    paddingTop: "8px",
  },
  ".cm-h2": {
    fontSize: "24px",
    lineHeight: "32px",
    fontWeight: "600",
    paddingTop: "20px",
  },
  ".cm-h3": {
    fontSize: "20px",
    lineHeight: "28px",
    fontWeight: "600",
    paddingTop: "12px",
  },
  ".cm-h4, .cm-h5, .cm-h6": { fontWeight: "600" },
  ".cm-strong": { fontWeight: "650" },
  ".cm-em": { fontStyle: "italic" },
  ".cm-strike": { textDecoration: "line-through" },
  ".cm-code": {
    fontFamily: "ui-monospace, Menlo, monospace",
    fontSize: "14.5px",
    background: "var(--card-background)",
    borderRadius: "var(--radius-sm)",
    padding: "1px 4px",
  },
  ".cm-link": {
    color: "var(--foreground)",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
  },
  ".cm-quote": {
    borderLeft: "2px solid var(--border)",
    paddingLeft: "16px",
    color: "var(--muted-foreground)",
  },
  ".cm-codeblock": {
    fontFamily: "ui-monospace, Menlo, monospace",
    fontSize: "14px",
    lineHeight: "22px",
    background: "var(--card-background)",
    padding: "0 16px",
    borderRadius: "var(--radius-sm)",
  },
  ".cm-fence": { lineHeight: "6px", height: "6px", overflow: "hidden" },
  ".cm-hr": { borderBottom: "1px solid var(--border)" },
  ".cm-table": {
    fontFamily: "ui-monospace, Menlo, monospace",
    fontSize: "14px",
  },
  ".cm-task": {
    marginRight: "8px",
    accentColor: "var(--primary)",
    verticalAlign: "-1px",
  },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in srgb, var(--primary) 30%, transparent)",
  },
  ".cm-searchMatch-selected": {
    backgroundColor: "color-mix(in srgb, var(--primary) 55%, transparent)",
  },
  ".cm-panels": {
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    borderColor: "var(--border)",
  },
  ".cm-panel.cm-search": { fontSize: "13px" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button": { fontSize: "13px" },
});

/** Source mode: the same text, monospace, no hiding. */
export const sourceTheme = EditorView.theme({
  ".cm-content": {
    fontFamily: "ui-monospace, Menlo, monospace",
    fontSize: "14px",
    lineHeight: "22px",
  },
  ".cm-scroller": { lineHeight: "22px" },
});
