"use client";

import {
  defaultKeymap,
  history,
  historyKeymap,
  indentMore,
  indentWithTab,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { search, searchKeymap } from "@codemirror/search";
import {
  Compartment,
  EditorSelection,
  type EditorState,
} from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Contact } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { useDocumentEditorView } from "@/hooks/effects/use-document-editor-view";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { createDocumentState } from "@/lib/documents/markdown-roundtrip";
import { contactsService } from "@/lib/services/contacts.client";
import { AccessoryBar } from "./accessory-bar";
import {
  documentTheme,
  livePreview,
  markdownLanguage,
  sourceTheme,
  tableBlocks,
} from "./live-preview";
import { contactMention, mentionMenuPosition, mentionQuery } from "./mention";
import { MentionMenu } from "./mention-menu";
import { SelectionToolbar } from "./selection-toolbar";
import { SLASH_ITEMS, type SlashItem, SlashMenu } from "./slash-menu";

/** Above this the file opens as Source, where nothing is decorated. */
export const LARGE_FILE_CHARS = 400_000;

const sourceColors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading, color: "var(--foreground)", fontWeight: "600" },
    { tag: tags.strong, fontWeight: "650" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: [tags.link, tags.url], color: "var(--primary-hover)" },
    { tag: tags.monospace, color: "var(--muted-foreground)" },
    {
      tag: [tags.processingInstruction, tags.contentSeparator],
      color: "var(--background-muted)",
    },
    { tag: tags.quote, color: "var(--muted-foreground)" },
  ]),
);

export type FormatKind =
  | "bold"
  | "italic"
  | "heading"
  | "list"
  | "task"
  | "link"
  | "quote"
  | "code"
  | "image";

export interface DocumentEditorHandle {
  view: EditorView | null;
  format(kind: FormatKind): void;
  setText(text: string): void;
  focus(): void;
}

/** How many Contacts the @ menu offers at once. */
const MENTION_LIMIT = 6;

interface Props {
  text: string;
  /** The workspace the @ menu reads Contacts from (null: personal). */
  organizationId: string | null;
  source: boolean;
  focusMode: boolean;
  onChange(): void;
  onSave(): void;
  onToggleSource(): void;
  onToggleFocus(): void;
  onToggleOutline(): void;
  onReady(): void;
  /** Uploads next to the document and returns Markdown for it. */
  onUpload(file: File): Promise<string>;
  /** Called with the first caret line so the page can fade its header. */
  onTyping(): void;
  labels: Record<string, string>;
  handle: Ref<DocumentEditorHandle>;
}

function wrap(view: EditorView, mark: string) {
  view.dispatch(
    view.state.changeByRange((r) => {
      const sel = view.state.sliceDoc(r.from, r.to);
      if (
        sel.startsWith(mark) &&
        sel.endsWith(mark) &&
        sel.length >= mark.length * 2
      ) {
        const inner = sel.slice(mark.length, -mark.length);
        return {
          changes: { from: r.from, to: r.to, insert: inner },
          range: EditorSelection.range(r.from, r.from + inner.length),
        };
      }
      return {
        changes: { from: r.from, to: r.to, insert: mark + sel + mark },
        range: r.empty
          ? EditorSelection.cursor(r.from + mark.length)
          : EditorSelection.range(r.from + mark.length, r.to + mark.length),
      };
    }),
  );
  return true;
}

function linePrefix(view: EditorView, prefix: string) {
  const l = view.state.doc.lineAt(view.state.selection.main.head);
  const stripped = l.text.replace(
    /^(#{1,6} |> |[-*] \[[ x]\] |[-*] |\d+\. )/,
    "",
  );
  const has = l.text.startsWith(prefix);
  view.dispatch({
    changes: {
      from: l.from,
      to: l.to,
      insert: has ? stripped : prefix + stripped,
    },
  });
  return true;
}

function link(view: EditorView) {
  const r = view.state.selection.main;
  const sel = view.state.sliceDoc(r.from, r.to) || "link";
  const insert = `[${sel}](url)`;
  const urlFrom = r.from + sel.length + 3;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert },
    selection: EditorSelection.range(urlFrom, urlFrom + 3),
  });
  return true;
}

export default function DocumentEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const mode = useRef(new Compartment());
  const [slash, setSlash] = useState<{
    x: number;
    y: number;
    from: number;
    query: string;
  } | null>(null);
  const slashRef = useRef(slash);
  slashRef.current = slash;
  const [mention, setMention] = useState<{
    position: ReturnType<typeof mentionMenuPosition>;
    from: number;
    query: string;
  } | null>(null);
  const mentionRef = useLatestRef(mention);
  /** Where an @ menu was closed with Escape, so typing on does not reopen it. */
  const dismissedMention = useRef<number | null>(null);
  const contacts = useQuery({
    queryKey: ["document-mention", props.organizationId, mention?.query ?? ""],
    queryFn: async () =>
      (
        await contactsService.list(
          mention?.query
            ? { search: mention.query, limit: MENTION_LIMIT }
            : { limit: MENTION_LIMIT },
        )
      ).contacts,
    enabled: mention !== null,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
  const mentionList = mention ? (contacts.data ?? []) : [];
  const mentionListRef = useLatestRef(mentionList);
  const [index, setIndex] = useState(0);
  const indexRef = useRef(0);
  indexRef.current = index;
  const [bar, setBar] = useState<{ x: number; y: number } | null>(null);

  useImperativeHandle(props.handle, () => ({
    get view() {
      return viewRef.current;
    },
    setText(text) {
      const v = viewRef.current;
      if (v)
        v.dispatch({
          changes: { from: 0, to: v.state.doc.length, insert: text },
        });
    },
    focus: () => viewRef.current?.focus(),
    format(kind) {
      const v = viewRef.current;
      if (!v) return;
      v.focus();
      if (kind === "bold") wrap(v, "**");
      else if (kind === "italic") wrap(v, "*");
      else if (kind === "code") wrap(v, "`");
      else if (kind === "link") link(v);
      else if (kind === "heading") linePrefix(v, "## ");
      else if (kind === "list") linePrefix(v, "- ");
      else if (kind === "task") linePrefix(v, "- [ ] ");
      else if (kind === "quote") linePrefix(v, "> ");
      else if (kind === "image") {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.onchange = async () => {
          const f = input.files?.[0];
          if (f) insertAt(v, await latest.current.onUpload(f));
        };
        input.click();
      }
    },
  }));

  const items = (q: string) =>
    SLASH_ITEMS.filter((i) => i.keywords.includes(q.toLowerCase()) || q === "");

  function apply(item: SlashItem) {
    const v = viewRef.current;
    const s = slashRef.current;
    if (!v || !s) return;
    const head = v.state.selection.main.head;
    if (item.id === "image") {
      v.dispatch({ changes: { from: s.from, to: head, insert: "" } });
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.onchange = async () => {
        const f = input.files?.[0];
        if (f) insertAt(v, await latest.current.onUpload(f));
      };
      input.click();
    } else {
      v.dispatch({
        changes: { from: s.from, to: head, insert: item.insert },
        selection: { anchor: s.from + item.insert.length - (item.back ?? 0) },
      });
    }
    setSlash(null);
    v.focus();
  }

  function pickContact(contact: Contact) {
    const v = viewRef.current;
    const m = mentionRef.current;
    if (!v || !m) return;
    const insert = contactMention(contact);
    v.dispatch({
      changes: { from: m.from, to: v.state.selection.main.head, insert },
      selection: { anchor: m.from + insert.length },
    });
    setMention(null);
    v.focus();
  }

  /** Items in whichever menu is open, or 0 when none is. */
  function menuSize() {
    if (slashRef.current) return items(slashRef.current.query).length;
    if (mentionRef.current) return mentionListRef.current.length;
    return 0;
  }

  const viewHandle = useDocumentEditorView<EditorView>(
    host,
    (parent) => {
      const p = () => latest.current;
      const state: EditorState = createDocumentState(p().text, [
        history(),
        markdown({ base: markdownLanguage, addKeymap: true }),
        search({ top: true }),
        EditorView.lineWrapping,
        placeholder(p().labels.placeholder ?? ""),
        EditorView.contentAttributes.of({
          "aria-label": p().labels.editor ?? "Document",
          spellcheck: "true",
        }),
        mode.current.of(
          p().source ? [sourceTheme, sourceColors] : [livePreview, tableBlocks],
        ),
        documentTheme,
        keymap.of([
          {
            key: "ArrowDown",
            run: () => {
              const n = menuSize();
              if (n === 0) return false;
              setIndex((i) => (i + 1) % n);
              return true;
            },
          },
          {
            key: "ArrowUp",
            run: () => {
              const n = menuSize();
              if (n === 0) return false;
              setIndex((i) => (i + n - 1) % n);
              return true;
            },
          },
          {
            key: "Enter",
            run: () => {
              const s = slashRef.current;
              const hit = s && items(s.query)[indexRef.current];
              if (hit) {
                apply(hit);
                return true;
              }
              const list = mentionListRef.current;
              const contact =
                mentionRef.current &&
                list[Math.min(indexRef.current, list.length - 1)];
              if (!contact) return false;
              pickContact(contact);
              return true;
            },
          },
          {
            key: "Escape",
            run: () => {
              if (mentionRef.current) {
                dismissedMention.current = mentionRef.current.from;
                setMention(null);
                return true;
              }
              if (!slashRef.current) return false;
              setSlash(null);
              return true;
            },
          },
          { key: "Mod-b", run: (v) => wrap(v, "**") },
          { key: "Mod-i", run: (v) => wrap(v, "*") },
          { key: "Mod-e", run: (v) => wrap(v, "`") },
          { key: "Mod-k", run: link },
          { key: "Mod-Alt-1", run: (v) => linePrefix(v, "# ") },
          { key: "Mod-Alt-2", run: (v) => linePrefix(v, "## ") },
          { key: "Mod-Alt-3", run: (v) => linePrefix(v, "### ") },
          { key: "Mod-Shift-7", run: (v) => linePrefix(v, "1. ") },
          { key: "Mod-Shift-8", run: (v) => linePrefix(v, "- ") },
          { key: "Mod-Shift-9", run: (v) => linePrefix(v, "- [ ] ") },
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => (p().onSave(), true),
          },
          {
            key: "Mod-/",
            preventDefault: true,
            run: () => (p().onToggleSource(), true),
          },
          {
            key: "Mod-Shift-f",
            preventDefault: true,
            run: () => (p().onToggleFocus(), true),
          },
          {
            key: "Mod-Shift-o",
            preventDefault: true,
            run: () => (p().onToggleOutline(), true),
          },
          indentWithTab,
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            p().onChange();
            p().onTyping();
          }
          if (!u.docChanged && !u.selectionSet) return;
          const sel = u.state.selection.main;
          const line = u.state.doc.lineAt(sel.head);
          const m = /^\s*\/(\w*)$/.exec(u.state.sliceDoc(line.from, sel.head));
          if (m && sel.empty) {
            const c = u.view.coordsAtPos(sel.head);
            if (c) {
              const from = sel.head - m[0].trimStart().length;
              setSlash({ x: c.left, y: c.bottom, from, query: m[1] ?? "" });
              if (!slashRef.current || slashRef.current.query !== m[1])
                setIndex(0);
            }
          } else setSlash(null);
          const at =
            sel.empty && !m
              ? mentionQuery(u.state.sliceDoc(line.from, sel.head))
              : null;
          const atFrom = at ? line.from + at.offset : null;
          if (atFrom !== null && at && atFrom !== dismissedMention.current) {
            const c = u.view.coordsAtPos(sel.head);
            if (c) {
              const win = u.view.dom.ownerDocument.defaultView;
              setMention({
                position: mentionMenuPosition(c, {
                  width: win?.innerWidth ?? 0,
                  height: win?.innerHeight ?? 0,
                }),
                from: atFrom,
                query: at.query,
              });
              if (mentionRef.current?.query !== at.query) setIndex(0);
            }
          } else {
            setMention(null);
            if (atFrom === null) dismissedMention.current = null;
          }
          if (!sel.empty && sel.to - sel.from < 2000) {
            const c = u.view.coordsAtPos(sel.from);
            setBar(c ? { x: c.left, y: c.top } : null);
          } else setBar(null);
        }),
        EditorView.domEventHandlers({
          paste(e, view) {
            const data = e.clipboardData;
            if (!data) return false;
            const file = [...data.files].find((f) =>
              f.type.startsWith("image/"),
            );
            if (file) {
              e.preventDefault();
              void p()
                .onUpload(file)
                .then((md) => insertAt(view, md));
              return true;
            }
            const plain = data.getData("text/plain");
            const sel = view.state.selection.main;
            if (!sel.empty && /^https?:\/\/\S+$/.test(plain.trim())) {
              e.preventDefault();
              view.dispatch({
                changes: {
                  from: sel.from,
                  to: sel.to,
                  insert: `[${view.state.sliceDoc(sel.from, sel.to)}](${plain.trim()})`,
                },
              });
              return true;
            }
            const html = data.getData("text/html");
            // Web and Google Docs copy arrives as HTML; keep it as Markdown.
            // Plain text that already is Markdown passes through untouched.
            if (html && !/^\s*(#|[-*] |\d+\. |>|```)/.test(plain)) {
              e.preventDefault();
              void import("@/lib/documents/html-to-markdown").then(
                ({ htmlToMarkdownText }) =>
                  insertAt(view, htmlToMarkdownText(html) || plain),
              );
              return true;
            }
            return false;
          },
          drop(e, view) {
            const files = [...(e.dataTransfer?.files ?? [])];
            if (files.length === 0) return false;
            e.preventDefault();
            for (const f of files)
              void p()
                .onUpload(f)
                .then((md) => insertAt(view, md));
            return true;
          },
        }),
      ]);
      const view = new EditorView({ state, parent });
      viewRef.current = view;
      p().onReady();
      return view;
    },
    (view, m) =>
      view.dispatch({
        effects: mode.current.reconfigure(
          m === "source"
            ? [sourceTheme, sourceColors]
            : [livePreview, tableBlocks],
        ),
      }),
    props.source ? "source" : "document",
  );
  viewRef.current = viewHandle.current;

  const list = slash ? items(slash.query) : [];
  return (
    <div ref={host} className={props.focusMode ? "documents-focus" : undefined}>
      {slash && list.length > 0 && (
        <SlashMenu
          x={slash.x}
          y={slash.y}
          items={list}
          index={index}
          labels={props.labels}
          onPick={apply}
        />
      )}
      <AccessoryBar
        label={props.labels.accessory ?? ""}
        names={{
          heading: props.labels.tool_heading ?? "",
          list: props.labels.slash_bullet ?? "",
          task: props.labels.slash_task ?? "",
          link: props.labels.tool_link ?? "",
          indent: props.labels.tool_indent ?? "",
        }}
        onHeading={() => viewRef.current && linePrefix(viewRef.current, "## ")}
        onList={() => viewRef.current && linePrefix(viewRef.current, "- ")}
        onTask={() => viewRef.current && linePrefix(viewRef.current, "- [ ] ")}
        onLink={() => viewRef.current && link(viewRef.current)}
        onIndent={() => viewRef.current && indentMore(viewRef.current)}
      />
      {mention && mentionList.length > 0 && (
        <MentionMenu
          position={mention.position}
          contacts={mentionList}
          index={Math.min(index, mentionList.length - 1)}
          labels={props.labels}
          onPick={pickContact}
        />
      )}
      {bar && viewRef.current && !slash && !mention && (
        <SelectionToolbar
          x={bar.x}
          y={bar.y}
          labels={props.labels}
          onBold={() => wrap(viewRef.current!, "**")}
          onItalic={() => wrap(viewRef.current!, "*")}
          onCode={() => wrap(viewRef.current!, "`")}
          onLink={() => link(viewRef.current!)}
          onHeading={() => linePrefix(viewRef.current!, "## ")}
          onQuote={() => linePrefix(viewRef.current!, "> ")}
        />
      )}
    </div>
  );
}

function insertAt(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text));
  view.focus();
}
