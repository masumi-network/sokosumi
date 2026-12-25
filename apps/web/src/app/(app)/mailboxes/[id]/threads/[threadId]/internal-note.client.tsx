"use client";

import { useTranslations } from "next-intl";
import {
  type FormEvent,
  type KeyboardEvent,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteMailboxNoteAction,
  saveMailboxNoteAction,
} from "@/lib/actions/mailbox/action";
import { cn } from "@/lib/utils";
import { NOTE_FORM, useEmailActionRunner } from "./email-actions.client";
import { noteCardClass } from "./email-side";

interface NoteThread {
  mailboxId: string;
  threadId: string;
}

function noticeFor(status: number | undefined) {
  if (status === 422) return "full";
  if (status === 403 || status === 404) return "gone";
  return "failed";
}

/**
 * Writes an internal note at the end of the thread. It shares no state with the
 * reply and forward forms, so its text cannot end up in an email.
 */
export function NoteForm({ mailboxId, threadId }: NoteThread) {
  const t = useTranslations("App.Mailboxes.Note");
  const id = useId();
  const [draft, setDraft] = useState<{ noteId: string; text: string } | null>(
    null,
  );
  const [notice, setNotice] = useState<ReturnType<typeof noticeFor> | null>(
    null,
  );
  // Not a transition: React would hold back any page opened while it runs.
  const [isSaving, setIsSaving] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const opener = useRef<HTMLElement>(null);
  const form = useRef<HTMLFormElement>(null);

  // A new id with each change: Core answers a known id with the text it saved
  // first, so a change made after an unconfirmed save would be lost.
  const write = (text: string) =>
    setDraft({ noteId: crypto.randomUUID(), text });

  useEmailActionRunner(NOTE_FORM, ({ control }) => {
    opener.current = control;
    if (!draft) flushSync(() => write(""));
    form.current?.scrollIntoView({ block: "nearest" });
    form.current?.querySelector("textarea")?.focus();
    return undefined;
  });

  if (!draft) return null;
  const { noteId, text } = draft;

  function handleClose() {
    flushSync(() => {
      setDraft(null);
      setNotice(null);
      setIsDiscarding(false);
    });
    opener.current?.focus();
  }

  async function handleSave() {
    if (isSaving || !text.trim()) return;
    setIsSaving(true);
    setNotice(null);
    const result = await saveMailboxNoteAction({
      mailboxId,
      threadId,
      noteId,
      text,
    }).catch(() => null);
    setIsSaving(false);
    if (!result?.ok) return setNotice(noticeFor(result?.error.status));
    toast.success(t("saved"));
    handleClose();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void handleSave();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    if (!event.repeat) void handleSave();
  }

  return (
    <li>
      <form
        ref={form}
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        aria-labelledby={`${id}-title`}
        data-form="note"
        className={cn(noteCardClass, "*:max-w-3xl")}
      >
        <div className="flex flex-col gap-1 text-sm">
          <p id={`${id}-title`} className="font-medium">
            {t("name")}
          </p>
          <p id={`${id}-hint`} className="text-muted-foreground">
            {t("hint")}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>{t("label")}</Label>
          <Textarea
            id={id}
            aria-describedby={`${id}-hint`}
            dir="auto"
            required
            maxLength={2_000}
            rows={3}
            className="bg-background min-h-24 md:min-h-20"
            value={text}
            readOnly={isSaving}
            onChange={(event) => write(event.target.value)}
          />
        </div>
        {notice ? (
          <p role="alert" className="text-destructive text-sm">
            {t(notice)}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button
            type="submit"
            size="sm"
            variant="primary"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            loading={isSaving}
            disabled={!text.trim()}
          >
            {t("save")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isSaving}
            onClick={() =>
              text.trim() ? setIsDiscarding(true) : handleClose()
            }
          >
            {t("cancel")}
          </Button>
        </div>
      </form>
      {/* Outside the form: its keys must not save. */}
      <AlertDialog open={isDiscarding} onOpenChange={setIsDiscarding}>
        <AlertDialogContent
          // No trigger to return to: "Keep writing" means the text.
          onCloseAutoFocus={() => document.getElementById(id)?.focus()}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Discard.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Discard.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Discard.keep")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleClose}>
              {t("Discard.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** Deletes the reader's own note, after asking. */
export function DeleteNote({
  noteId,
  ...thread
}: NoteThread & { noteId: string }) {
  const t = useTranslations("App.Mailboxes.Note");
  const [isOpen, setIsOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  /** Takes the focus once this card and its button are gone. */
  const neighbor = useRef<HTMLElement>(null);

  async function handleDelete() {
    const card = trigger.current?.closest("li");
    neighbor.current =
      (card?.previousElementSibling ?? card?.nextElementSibling)?.querySelector(
        "[tabindex='-1'], button",
      ) ?? null;
    setIsDeleting(true);
    const result = await deleteMailboxNoteAction({ ...thread, noteId }).catch(
      () => null,
    );
    setIsDeleting(false);
    if (!result?.ok) {
      neighbor.current = null;
      toast.error(t("deleteFailed"));
    }
    setIsOpen(false);
  }

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(open) => !isDeleting && setIsOpen(open)}
    >
      <AlertDialogTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          size="sm"
          variant="ghost"
          // As high as the line it stands in.
          className="-my-1.5 -mr-2 shrink-0"
        >
          {t("delete")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          if (!neighbor.current) return;
          event.preventDefault();
          neighbor.current.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Delete.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("Delete.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>
            {t("Delete.keep")}
          </AlertDialogCancel>
          <AlertDialogAction
            loading={isDeleting}
            onClick={(event) => {
              event.preventDefault();
              void handleDelete();
            }}
          >
            {t("Delete.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
