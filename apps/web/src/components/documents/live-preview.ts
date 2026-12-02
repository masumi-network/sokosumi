import { markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { type Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";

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
  const onActive = (from: number, to: number) =>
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
        if (name === "Blockquote" || name === "FencedCode") {
          const cls = name === "Blockquote" ? "cm-quote" : "cm-codeblock";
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
          return;
        }
        if (name === "Table") {
          for (let p = node.from; p <= node.to; ) {
            const l = state.doc.lineAt(p);
            out.push(line("cm-table").range(l.from));
            p = l.to + 1;
          }
          return;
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
          const touched = parent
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
    borderRadius: "4px",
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
  },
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
