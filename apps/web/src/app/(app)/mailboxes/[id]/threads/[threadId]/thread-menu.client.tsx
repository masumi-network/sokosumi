"use client";

import {
  Archive,
  EllipsisVertical,
  Inbox,
  Mail,
  OctagonAlert,
  Trash2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { useRefreshMailboxUnread } from "@/app/components/sidebar/components/mailbox-unread.client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { saveOpenDrafts } from "@/hooks/effects/use-mailbox-draft-autosave";
import {
  markMailboxThreadUnreadAction,
  moveMailboxThreadAction,
} from "@/lib/actions/mailbox/action";
import type { MailboxFolder } from "@/lib/clients/core.mailboxes";

/** Long enough to read the message and reach the button. */
const UNDO_MS = 10_000;

/** The thread's "More" menu: marking unread for everyone, moving for who may reply. */
export function ThreadMenu({
  mailboxId,
  threadId,
  folder,
  canMarkUnread,
  backHref,
}: {
  mailboxId: string;
  threadId: string;
  /** Where the thread is, null for the inbox; undefined for who may not move it. */
  folder: MailboxFolder | null | undefined;
  canMarkUnread: boolean | undefined;
  /** The list the thread was opened from. */
  backHref: string;
}) {
  const t = useTranslations("App.Mailboxes.Thread");
  const router = useRouter();
  const refreshUnread = useRefreshMailboxUnread();
  const [isPending, startTransition] = useTransition();
  const [isDeleting, setIsDeleting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  /** Leaving the thread would lose what a form still has unsaved. */
  async function keepDrafts() {
    const isSaved = await saveOpenDrafts();
    if (!isSaved) toast.error(t("draftNotSaved"));
    return isSaved;
  }

  function markUnread() {
    startTransition(async () => {
      if (!(await keepDrafts())) return;
      const result = await markMailboxThreadUnreadAction({
        mailboxId,
        threadId,
      }).catch(() => null);
      if (!result?.ok) {
        toast.error(t("failed"));
        return;
      }
      leave();
    });
  }

  function leave() {
    // Leave before anything refreshes: shown again, the thread is read again.
    router.push(backHref);
    router.refresh();
    refreshUnread();
  }

  const moveTo = (to: MailboxFolder | "inbox") =>
    moveMailboxThreadAction({ mailboxId, threadId, folder: to }).catch(
      () => null,
    );

  function move(to: MailboxFolder | "inbox") {
    startTransition(async () => {
      if (!(await keepDrafts())) return;
      const moved = await moveTo(to);
      if (!moved?.ok) {
        toast.error(t("moveFailed"));
        return;
      }
      const { from } = moved.value;
      leave();
      toast.success(
        t(`Moved.${to}`),
        // The page's own folder can be old, so only Core's answer is undone.
        from && from !== to
          ? {
              duration: UNDO_MS,
              action: { label: t("undo"), onClick: () => undo(from) },
            }
          : undefined,
      );
    });
  }

  /** Runs after this menu is gone. */
  async function undo(before: MailboxFolder | "inbox") {
    if (!(await moveTo(before))?.ok) {
      toast.error(t("moveFailed"));
      return;
    }
    router.refresh();
    refreshUnread();
  }

  const canMoveTo = (to: MailboxFolder) =>
    folder !== undefined && folder !== to;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            size="icon"
            variant="ghost"
            className="size-10 md:size-8"
            aria-label={t("more")}
            loading={isPending}
          >
            <EllipsisVertical aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {/* The keyboard still opens the menu of a loading button. */}
          {folder ? (
            <DropdownMenuItem
              disabled={isPending}
              onSelect={() => move("inbox")}
            >
              <Inbox aria-hidden />
              {t("moveToInbox")}
            </DropdownMenuItem>
          ) : null}
          {canMoveTo("archive") ? (
            <DropdownMenuItem
              disabled={isPending}
              onSelect={() => move("archive")}
            >
              <Archive aria-hidden />
              {t("archive")}
            </DropdownMenuItem>
          ) : null}
          {canMarkUnread ? (
            <DropdownMenuItem disabled={isPending} onSelect={markUnread}>
              <Mail aria-hidden />
              {t("markUnread")}
            </DropdownMenuItem>
          ) : null}
          {canMoveTo("spam") ? (
            <DropdownMenuItem
              disabled={isPending}
              onSelect={() => move("spam")}
            >
              <OctagonAlert aria-hidden />
              {t("reportSpam")}
            </DropdownMenuItem>
          ) : null}
          {canMoveTo("trash") ? (
            <DropdownMenuItem
              variant="destructive"
              disabled={isPending}
              onSelect={() => setIsDeleting(true)}
            >
              <Trash2 aria-hidden />
              {t("delete")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={isDeleting} onOpenChange={setIsDeleting}>
        <AlertDialogContent
          // The menu item that opened it is gone.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Delete.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Delete.keep")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => move("trash")}>
              {t("Delete.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
