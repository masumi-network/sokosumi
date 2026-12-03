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
 * Turns a Document's open to-dos into Draft Tasks, one at a time. Each Task's
 * link goes into the document as soon as it exists, so a retry after a
 * failure skips the lines that already have one.
 */
export function MakeTasksDialog(props: {
  open: boolean;
  onOpenChange(open: boolean): void;
  todos: DocumentTodo[];
  documentId: string;
  documentName: string;
  onCreated(todo: DocumentTodo, label: string, href: string): void;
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
      const res = await createTask({
        name: todo.text,
        description: `${todo.text}\n\n${t("source")} [${props.documentName}](/documents/${props.documentId})`,
        assigneeId: null,
        status: TaskStatus.DRAFT,
      }).catch(() => null);
      if (!res?.ok) {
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
    props.onOpenChange(false);
    toast.success(t("created", { count: made }), {
      action: { label: t("openTasks"), onClick: () => router.push("/tasks") },
    });
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(o) => !busy && props.onOpenChange(o)}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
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
