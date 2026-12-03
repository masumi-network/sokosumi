"use client";

import { TaskStatus } from "@sokosumi/core-client";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createTask } from "@/lib/actions/task/action";
import type { DocumentTodo } from "@/lib/documents/document-todos";

/**
 * Turns a Document's open to-dos into private Draft Tasks, one at a time.
 * Each Task's link goes into the document as soon as it exists, and the
 * document is saved before the dialog closes, so a retry after a failure
 * skips the lines that already have one.
 */
export function MakeTasksDialog(props: {
  open: boolean;
  onOpenChange(open: boolean): void;
  todos: DocumentTodo[];
  documentId: string;
  documentName: string;
  /**
   * An organization's Document may be shared with fewer people than the
   * workspace (a data room, say), so its Tasks are private. Core has no
   * private Tasks in a personal workspace.
   */
  inOrganization: boolean;
  /** Read from the live editor: false once the line has a Task. */
  isStillOpen(todo: DocumentTodo): boolean;
  onCreated(todo: DocumentTodo, label: string, href: string): void;
  /** Saves the linked text; true once it is on the server. */
  persist(): Promise<boolean>;
  /** The Make Tasks button is gone once every to-do has a Task. */
  onCloseFocus(): void;
}) {
  const t = useTranslations("App.Documents.makeTasks");
  const router = useRouter();
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [done, setDone] = useState<number | null>(null);
  const picked = props.todos.filter((todo) => !skipped.has(todo.line));
  const busy = done !== null;

  async function create() {
    let made = 0;
    setDone(0);
    for (const todo of picked) {
      if (!props.isStillOpen(todo)) continue;
      const res = await createTask({
        name: todo.text,
        description: `${todo.text}\n\n${t("source")} [${props.documentName}](/documents/${props.documentId})`,
        assigneeId: null,
        status: TaskStatus.DRAFT,
        ...(props.inOrganization ? { visibility: "PRIVATE" as const } : {}),
      }).catch(() => null);
      if (!res?.ok) {
        await props.persist();
        toast.error(t("failed", { count: made }));
        props.onOpenChange(false);
        return;
      }
      props.onCreated(
        todo,
        res.value.identifier ?? t("taskLink"),
        `/tasks/${res.value.taskId}`,
      );
      made += 1;
      setDone(made);
    }
    const saved = await props.persist();
    props.onOpenChange(false);
    if (!saved) {
      // A conflict or a lost connection needs the user here, on the Document.
      toast.warning(t("createdNotSaved", { count: made }));
      return;
    }
    toast.success(t("created", { count: made }), {
      action: { label: t("openTasks"), onClick: () => router.push("/tasks") },
    });
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(o) => !busy && props.onOpenChange(o)}
    >
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          props.onCloseFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {t("description", { private: String(props.inOrganization) })}
          </DialogDescription>
        </DialogHeader>
        <ul className="-mx-2 max-h-[50dvh] overflow-y-auto">
          {props.todos.map((todo) => (
            <li key={todo.line}>
              <label className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-muted">
                <Checkbox
                  aria-label={todo.text}
                  checked={!skipped.has(todo.line)}
                  disabled={busy}
                  onCheckedChange={(on) =>
                    setSkipped((s) => {
                      const next = new Set(s);
                      if (on) next.delete(todo.line);
                      else next.add(todo.line);
                      return next;
                    })
                  }
                />
                <span className="min-w-0 break-words text-sm">{todo.text}</span>
              </label>
            </li>
          ))}
        </ul>
        <p role="status" className="sr-only">
          {busy ? t("creating", { done: done ?? 0, count: picked.length }) : ""}
        </p>
        <DialogFooter>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => props.onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          <Button disabled={busy || picked.length === 0} onClick={create}>
            {busy
              ? t("creating", { done: done ?? 0, count: picked.length })
              : t("create", { count: picked.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
