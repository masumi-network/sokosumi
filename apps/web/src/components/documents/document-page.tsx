"use client";

import {
  patchDriveFilesRename,
  putDriveResourcesByIdContent,
} from "@sokosumi/core-client";
import {
  Bold,
  ChevronLeft,
  ChevronRight,
  Code,
  FileCode,
  Heading2,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListChecks,
  ListTodo,
  ListTree,
  MoreHorizontal,
  Quote,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { DriveShareDialog } from "@/app/drive/components/drive-share-dialog";
import Markdown from "@/components/markdown";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDocumentDraftRestore } from "@/hooks/effects/use-document-draft-restore";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import {
  clearDraft,
  draftKey,
  saveDraft,
} from "@/lib/documents/document-drafts";
import type { DocumentTodo } from "@/lib/documents/document-todos";
import { uploadDriveFile } from "@/lib/utils/drive-file-upload.client";
import type { FileStore } from "@/lib/utils/file-search.client";
import { ConflictBar } from "./conflict-bar";
import type { DocumentEditorHandle } from "./document-editor";
import { documentOutline } from "./document-outline";
import { MakeTasksDialog } from "./make-tasks-dialog";

const AUTOSAVE_MS = 800;
const LARGE_FILE_CHARS = 400_000;

// A separate chunk: the read view paints without it, and it loads right
// after first paint, never ahead of it.
const loadEditor = () => import("./document-editor");
const DocumentEditor = dynamic(loadEditor, { ssr: false });
// Starts the chunk as soon as this module is evaluated, ahead of the first render.
if (typeof window !== "undefined") void loadEditor();

type Save = "saved" | "saving" | "offline" | "readonly" | "error";
/** How one save ended. */
type SaveOutcome = "saved" | "conflict" | "readonly" | "offline";

interface Props {
  id: string;
  organizationId: string | null;
  name: string;
  pathname: string | null;
  initialText: string;
  initialEtag: string;
  /** Not a Files upload (a job output, say): the same page, no editor. */
  readOnly?: boolean;
}

/**
 * The read view in the editor's numbers, so the swap moves nothing: the same
 * sizes, line heights and top spacing as `documentTheme`, and blank lines
 * between paragraphs as 28px.
 */
const READ_VIEW_TYPE =
  "[&_h1]:!m-0 [&_h1]:!pt-2 [&_h1]:!text-[34px] [&_h1]:!leading-10 [&_h1]:!font-[650] [&_h1]:!tracking-[-0.02em] [&_h1]:!mb-7 " +
  "[&_h2]:!m-0 [&_h2]:!pt-5 [&_h2]:!text-2xl [&_h2]:!leading-8 [&_h2]:!font-semibold [&_h2]:!mb-7 " +
  "[&_h3]:!m-0 [&_h3]:!pt-3 [&_h3]:!text-xl [&_h3]:!leading-7 [&_h3]:!font-semibold [&_h3]:!mb-7 " +
  "[&_p]:!m-0 [&_p]:!mb-7 [&_p]:!text-[17px] [&_p]:!leading-7 " +
  "[&_li]:!text-[17px] [&_li]:!leading-7 [&_li]:!m-0 [&_ul]:!mb-7 [&_ol]:!mb-7 [&_ul]:!m-0 [&_ol]:!m-0 " +
  "[&_blockquote]:!my-0 [&_blockquote]:!mb-7";

/** A long file paints its opening only; the editor, which draws what is on screen, takes over. */
const READ_VIEW_CHARS = 20_000;
function readViewText(text: string): string {
  if (text.length <= READ_VIEW_CHARS) return text;
  const cut = text.lastIndexOf("\n\n", READ_VIEW_CHARS);
  return text.slice(0, cut > 0 ? cut : READ_VIEW_CHARS);
}

function download(name: string, type: string, body: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([body], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function DocumentPage(props: Props) {
  const t = useTranslations("App.Documents");
  const router = useRouter();
  const store: FileStore = props.organizationId
    ? { scope: "org", organizationId: props.organizationId }
    : { scope: "me" };
  const query = props.organizationId
    ? { scope: "org" as const, organizationId: props.organizationId }
    : { scope: "me" as const };

  const ext = /\.\w+$/.exec(props.name)?.[0] ?? ".md";
  const [title, setTitle] = useState(props.name.replace(/\.\w+$/, ""));
  const [pathname, setPathname] = useState(props.pathname);
  const [text, setText] = useState(props.initialText);
  // What the editor opens with: a kept copy when there is one.
  const [startText, setStartText] = useState(props.initialText);
  const [etag, setEtag] = useState(props.initialEtag);
  const [save, setSave] = useState<Save>(props.readOnly ? "readonly" : "saved");
  const [source, setSource] = useState(
    props.initialText.length > LARGE_FILE_CHARS,
  );
  const [focus, setFocus] = useState(false);
  const [outline, setOutline] = useState(false);
  const [editorReady, setEditorReady] = useState(false);
  const [typing, setTyping] = useState(false);
  const [conflict, setConflictState] = useState(false);
  const setConflict = (v: boolean) => {
    conflictRef.current = v;
    setConflictState(v);
  };
  const [share, setShare] = useState(false);
  // The to-dos Make Tasks opened with; kept while the dialog animates out.
  const [makeTasks, setMakeTasks] = useState<DocumentTodo[]>([]);
  const [makeTasksOpen, setMakeTasksOpen] = useState(false);
  // Read from the editor (its parser) when the text settles, not on each key.
  const [todos, setTodos] = useState<DocumentTodo[]>([]);
  // A fresh dialog (ticks, progress) each time it opens.
  const [makeTasksKey, setMakeTasksKey] = useState(0);
  const makeTasksButton = useRef<HTMLButtonElement>(null);
  const [remote, setRemote] = useState<{ text: string; etag: string } | null>(
    null,
  );
  const editor = useRef<DocumentEditorHandle>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dirty = useRef(false);
  const saving = useRef<false | "busy" | "again">(false);
  /** The save that is out now, so a caller can wait for it. */
  const inflight = useRef<Promise<SaveOutcome>>(undefined);
  const conflictRef = useRef(false);
  const latest = useRef({ text, etag });
  latest.current = { text, etag };
  /** Counts edits, so a save can tell whether more arrived while it ran. */
  const edits = useRef(0);
  const draftTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const derivedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The editor owns the text. Copying it out on every keystroke is O(file),
  // so it is read only when something needs it: a save, a draft, an export.
  const getText = useCallback(
    () => editor.current?.view?.state.sliceDoc() ?? latest.current.text,
    [],
  );
  const draft = draftKey(props.id);

  useDocumentDraftRestore(draft, props.initialText, (kept) => {
    setText(kept.text);
    setStartText(kept.text);
    editor.current?.setText(kept.text);
    if (kept.savedEtag !== undefined) {
      // Already saved: storage is still answering with the older copy.
      latest.current.etag = kept.savedEtag;
      setEtag(kept.savedEtag);
      return;
    }
    edits.current += 1;
    dirty.current = true;
    setSave("offline");
    void flush();
  });

  const flush = useCallback((): Promise<SaveOutcome> => {
    clearTimeout(timer.current);
    // One save at a time: a second PUT with the same `If-Match` would race
    // the first. The change that arrived meanwhile goes out right after.
    if (saving.current) {
      saving.current = "again";
      return inflight.current ?? Promise.resolve("saved");
    }
    saving.current = "busy";
    inflight.current = put();
    return inflight.current;
  }, [props.id, draft, getText]);

  async function put(): Promise<SaveOutcome> {
    const body = getText();
    const at = edits.current;
    const tag = latest.current.etag;
    setSave("saving");
    try {
      const res = await putDriveResourcesByIdContent({
        client: getBrowserCoreClient(),
        path: { id: props.id },
        query,
        headers: { "If-Match": tag, "Content-Type": "text/plain" },
        body,
      });
      if (res.response?.status === 409) {
        setConflict(true);
        setSave("error");
        return "conflict";
      }
      if (res.response?.status === 403) {
        setSave("readonly");
        return "readonly";
      }
      if (res.response && res.response.status >= 500)
        throw new Error("save failed");
      if (!res.data) throw new Error("save failed");
      setEtag(res.data.data.entityTag);
      latest.current.etag = res.data.data.entityTag;
      if (edits.current === at) {
        dirty.current = false;
        setSave("saved");
        void saveDraft(draft, body, res.data.data.entityTag);
      } else {
        // Typed while the request was out: save again.
        timer.current = setTimeout(flush, AUTOSAVE_MS);
      }
      return "saved";
    } catch {
      // Network down: the draft in IndexedDB keeps the text, retried on `online`.
      setSave("offline");
      return "offline";
    } finally {
      const again = (saving.current as string) === "again";
      saving.current = false;
      if (again && !conflictRef.current) void flush();
    }
  }

  /** Resolves once no save is out, including the ones a save queues. */
  async function settled(): Promise<void> {
    if (!saving.current) return;
    await inflight.current;
    return settled();
  }

  /**
   * Saves the text Make Tasks just linked. Waits out a save already in
   * flight (and the one it queued); true only once the links are on the server.
   */
  const saveLinked = useCallback(async () => {
    // The draft is already kept; a late timer would mark it unsaved again.
    clearTimeout(draftTimer.current);
    await settled();
    if (conflictRef.current) return false;
    if (!dirty.current) return true;
    return (await flush()) === "saved";
  }, [flush]);

  const onChange = useCallback(() => {
    edits.current += 1;
    dirty.current = true;
    setSave("saving");
    clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(
      () => void saveDraft(draft, getText()),
      300,
    );
    // Word count and outline follow a moment after typing stops.
    clearTimeout(derivedTimer.current);
    derivedTimer.current = setTimeout(() => {
      setText(getText());
      setTodos(editor.current?.todos() ?? []);
    }, 500);
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, AUTOSAVE_MS);
  }, [draft, flush, getText]);

  useEventListener("window", "online", () => dirty.current && void flush());
  useEventListener("window", "beforeunload", (e) => {
    if (dirty.current && save !== "offline") e.preventDefault();
  });

  const onTyping = useCallback(() => {
    setTyping(true);
    clearTimeout(idle.current);
    idle.current = setTimeout(() => setTyping(false), 1500);
  }, []);

  const onUpload = useCallback(
    async (file: File) => {
      const folder = pathname?.split("/").slice(0, -1).slice(2).join("/");
      const r = await uploadDriveFile(file, {
        ...store,
        folder: folder || undefined,
      } as Parameters<typeof uploadDriveFile>[1]);
      const href = `/api/drive/files/${r.resourceId}/content?scope=${store.scope}${
        store.scope === "org" ? `&organizationId=${store.organizationId}` : ""
      }`;
      return `![${file.name}](${href})`;
    },
    [props.pathname, props.organizationId],
  );

  async function fetchRemote() {
    const res = await fetch(
      `/api/drive/files/${props.id}/content?scope=${query.scope}${
        props.organizationId ? `&organizationId=${props.organizationId}` : ""
      }`,
      { cache: "no-store" },
    );
    return { text: await res.text(), etag: res.headers.get("etag") ?? "" };
  }

  async function commitTitle(next: string) {
    const name = next.trim();
    if (
      !pathname ||
      props.readOnly ||
      !name ||
      name === props.name.replace(/\.\w+$/, "")
    ) {
      setTitle(props.name.replace(/\.\w+$/, ""));
      return;
    }
    try {
      const res = await patchDriveFilesRename({
        client: getBrowserCoreClient(),
        body: { oldPathname: pathname, newFilename: name + ext },
        throwOnError: true,
      });
      setPathname(res.data.data.pathname);
      setTitle(name);
      document.title = name + ext;
    } catch {
      setTitle(props.name.replace(/\.\w+$/, ""));
      toast.error(t("renameFailed"));
    }
  }

  const folderTrail = useMemo(() => {
    if (!pathname) return [];
    const parts = pathname.split("/").filter(Boolean);
    // Drop storage prefix (scope/owner) and filename, keeping human folder segments.
    return parts.slice(2, -1);
  }, [pathname]);

  const headings = useMemo(() => documentOutline(text), [text]);

  /** Links a to-do's line to its new Task, wherever the line is now. */
  const linkCreatedTask = useCallback(
    (todo: DocumentTodo, label: string, href: string) => {
      if (!editor.current?.linkTodo(todo, label, href)) return;
      // Kept now, not on the debounced timers: the user may leave right away.
      const next = getText();
      latest.current.text = next;
      setText(next);
      setTodos(editor.current.todos());
      void saveDraft(draft, next);
    },
    [draft, getText],
  );
  const words = useMemo(() => (text.match(/\S+/g) ?? []).length, [text]);
  const label = {
    saved: t("saved"),
    saving: t("saving"),
    offline: t("offline"),
    readonly: t("readonly"),
    error: t("saveFailed"),
  }[save];

  const labels = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(t.raw("editor") as Record<string, string>),
      ),
    [t],
  );

  return (
    <div className="documents-page mx-auto flex min-h-[calc(100dvh-4rem)] w-full flex-col">
      <header className="sticky top-0 z-10 bg-background print:hidden">
        <div
          className="flex h-12 items-center gap-2 px-0 transition-opacity duration-150 data-[quiet=true]:opacity-40"
          data-quiet={typing || focus}
        >
          <Button
            variant="ghost"
            size="icon"
            className="-ml-2 size-10 md:size-8"
            aria-label={t("back")}
            onClick={() => router.back()}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <div className="flex min-w-0 items-center gap-1 text-sm">
            <span className="truncate text-muted-foreground">
              {t("breadcrumb")}
            </span>
            {folderTrail.map((segment) => (
              <span
                key={segment}
                className="hidden min-w-0 items-center gap-1 sm:inline-flex"
              >
                <ChevronRight
                  className="text-muted-foreground size-3.5 shrink-0"
                  aria-hidden
                />
                <span className="max-w-36 truncate text-muted-foreground">
                  {segment}
                </span>
              </span>
            ))}
          </div>
          <span className="text-muted-foreground text-xs" role="status">
            {label}
          </span>
          <span className="flex-1" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-10 md:size-8"
                aria-label={t("more")}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setSource((s) => !s)}>
                {source ? t("showDocument") : t("showSource")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setFocus((f) => !f)}>
                {t("focus")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setOutline((o) => !o)}>
                {t("outline")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() =>
                  download(props.name, "text/markdown", getText())
                }
              >
                {t("exportMarkdown")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={async () => {
                  const { renderToStaticMarkup } = await import(
                    "react-dom/server"
                  );
                  download(
                    props.name.replace(/\.\w+$/, "") + ".html",
                    "text/html",
                    `<!doctype html><meta charset="utf-8"><title>${props.name}</title><body>${renderToStaticMarkup(<Markdown>{getText()}</Markdown>)}`,
                  );
                }}
              >
                {t("exportHtml")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => window.print()}>
                {t("exportPdf")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  navigator.clipboard
                    .writeText(getText())
                    .then(() => toast.success(t("copied")))
                }
              >
                {t("copyMarkdown")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" onClick={() => setShare(true)}>
            {t("share")}
          </Button>
        </div>
      </header>

      {conflict && (
        <ConflictBar
          mine={getText}
          loadTheirs={async () => (remote ?? (await fetchRemote())).text}
          onReload={async () => {
            const r = await fetchRemote();
            setConflict(false);
            setText(r.text);
            editor.current?.setText(r.text);
            setEtag(r.etag);
            latest.current = r;
            dirty.current = false;
            setSave("saved");
            void clearDraft(draft);
          }}
          onKeepMine={async () => {
            const r = await fetchRemote();
            setRemote(r);
            setEtag(r.etag);
            latest.current.etag = r.etag;
            setConflict(false);
            await flush();
          }}
        />
      )}

      {save === "readonly" ? null : (
        <div className="sticky top-12 z-10 bg-background print:hidden">
          <div
            role="toolbar"
            aria-label={t("formatting")}
            className="-mx-2 flex items-center gap-0.5 overflow-x-auto px-0 py-1 transition-opacity sm:mx-auto sm:max-w-[736px] duration-150 data-[quiet=true]:opacity-40"
            data-quiet={typing}
          >
            {(
              [
                [Bold, "bold"],
                [Italic, "italic"],
                [Heading2, "heading"],
                [List, "list"],
                [ListChecks, "task"],
                [Link2, "link"],
                [Quote, "quote"],
                [Code, "code"],
                [ImageIcon, "image"],
              ] as const
            ).map(([Icon, kind]) => (
              <Button
                key={kind}
                type="button"
                variant="ghost"
                size="icon"
                className="hidden size-10 text-muted-foreground hover:text-foreground sm:inline-flex md:size-8"
                disabled={!editorReady || source}
                aria-label={labels[`tool_${kind}`] ?? kind}
                title={labels[`tool_${kind}`] ?? kind}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.current?.format(kind)}
              >
                <Icon className="size-4" />
              </Button>
            ))}
            <span
              className="mx-1 hidden h-4 w-px bg-border sm:block"
              aria-hidden
            />
            <Button
              type="button"
              variant={source ? "secondary" : "ghost"}
              size="sm"
              className="h-8 text-muted-foreground"
              aria-pressed={source}
              onClick={() => setSource((v) => !v)}
            >
              <FileCode className="size-4" />
              {t("source")}
            </Button>
            <Button
              type="button"
              variant={outline ? "secondary" : "ghost"}
              size="sm"
              className="hidden h-8 text-muted-foreground xl:inline-flex"
              aria-pressed={outline}
              onClick={() => setOutline((v) => !v)}
            >
              <ListTree className="size-4" />
              {t("outline")}
            </Button>
            {editorReady && todos.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-muted-foreground"
                ref={makeTasksButton}
                onClick={() => {
                  // The live text, not the debounced copy.
                  setMakeTasks(editor.current?.todos() ?? []);
                  setMakeTasksKey((k) => k + 1);
                  setMakeTasksOpen(true);
                }}
              >
                <ListTodo className="size-4" />
                {t("makeTasks.button", { count: todos.length })}
              </Button>
            ) : null}
          </div>
        </div>
      )}

      <div className="flex flex-1 justify-center gap-12 px-0 pt-6 pb-24 sm:px-6">
        <main className="w-full max-w-[720px] text-[17px] leading-7">
          <input
            value={title}
            readOnly={props.readOnly}
            placeholder={t("untitled")}
            aria-label={t("titleLabel")}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={(e) => void commitTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                editor.current?.focus();
              }
            }}
            className="mb-5 w-full bg-transparent font-semibold text-[30px] leading-9 tracking-tight outline-none placeholder:text-muted-foreground"
          />
          {/* Read view paints first; the editor takes its place under the same padding. */}
          {editorReady ? null : (
            <div data-testid="document-read-view" className={READ_VIEW_TYPE}>
              <Markdown>{readViewText(props.initialText)}</Markdown>
            </div>
          )}
          {save !== "readonly" ? (
            <div hidden={!editorReady}>
              <DocumentEditor
                handle={editor}
                text={startText.trim() === "" ? "" : startText}
                source={source}
                focusMode={focus}
                onChange={onChange}
                onSave={() => void flush()}
                onToggleSource={() => setSource((s) => !s)}
                onToggleFocus={() => setFocus((f) => !f)}
                onToggleOutline={() => setOutline((o) => !o)}
                onReady={() => {
                  setEditorReady(true);
                  setTodos(editor.current?.todos() ?? []);
                }}
                onUpload={onUpload}
                onTyping={onTyping}
                labels={labels}
              />
            </div>
          ) : null}
        </main>
        {outline && headings.length > 0 && (
          <nav
            aria-label={t("outline")}
            className="border-border sticky top-24 hidden w-44 shrink-0 self-start space-y-0.5 border-l pl-3 text-muted-foreground text-xs xl:block print:hidden"
          >
            {headings.map((h) => (
              <button
                key={h.line}
                type="button"
                className="hover:bg-quinary hover:text-foreground block w-full truncate rounded-md px-2 py-1 text-left transition-colors"
                style={{ paddingLeft: 8 + (h.level - 1) * 10 }}
                onClick={() => {
                  const v = editor.current?.view;
                  if (!v) return;
                  const pos = v.state.doc.line(h.line).from;
                  v.dispatch({
                    selection: { anchor: pos },
                    scrollIntoView: true,
                  });
                  v.focus();
                }}
              >
                {h.text}
              </button>
            ))}
          </nav>
        )}
      </div>

      <footer
        className="sticky bottom-0 mt-auto flex gap-4 bg-background px-4 py-2 text-muted-foreground text-xs transition-opacity duration-150 data-[quiet=true]:opacity-0 print:hidden"
        data-quiet={typing || focus}
      >
        <span>{t("words", { count: words })}</span>
        <span className="hidden sm:inline">{t("hint")}</span>
      </footer>

      <MakeTasksDialog
        key={makeTasksKey}
        open={makeTasksOpen}
        onOpenChange={setMakeTasksOpen}
        todos={makeTasks}
        isStillOpen={(todo) =>
          editor.current?.todos().some((x) => x.text === todo.text) ?? false
        }
        persist={saveLinked}
        onCloseFocus={() =>
          makeTasksButton.current?.isConnected
            ? makeTasksButton.current.focus()
            : editor.current?.focus()
        }
        documentId={props.id}
        documentName={title || props.name}
        inOrganization={props.organizationId !== null}
        onCreated={linkCreatedTask}
      />

      <DriveShareDialog
        store={store}
        item={
          share
            ? {
                target: { kind: "file", resourceId: props.id },
                name: props.name,
              }
            : null
        }
        onOpenChange={setShare}
      />
    </div>
  );
}
