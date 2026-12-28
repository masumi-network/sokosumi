"use client";

import type { MailboxSavedDraft } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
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
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { useMailboxDraftAutosave } from "@/hooks/effects/use-mailbox-draft-autosave";
import {
  discardMailboxDraftAction,
  type OpenedMailboxDraft,
  takeOverMailboxDraftAction,
} from "@/lib/actions/mailbox/action";
import { formatBytes } from "@/lib/utils/format-bytes";

type Autosave = ReturnType<typeof useMailboxDraftAutosave>;

/** Whose draft it is: next-intl picks the sentence by `writer`. */
function writerOf({
  editor,
  isMine,
}: Pick<OpenedMailboxDraft, "editor" | "isMine">) {
  return {
    writer: isMine ? "me" : editor ? "other" : "nobody",
    name: editor?.name ?? "",
  };
}

/** Only the plain text of a draft can be edited here, and only all of it. */
export const isEditable = (draft: OpenedMailboxDraft) =>
  draft.isMine && !draft.formatted && !draft.truncated;

/** Takes a draft over, and says why when that failed. */
function useTakeOver(mailboxId: string) {
  const t = useTranslations("App.Mailboxes.Draft");
  const [isTaking, setIsTaking] = useState(false);

  async function takeOver(
    draftId: string,
    onTaken: (draft: OpenedMailboxDraft) => void,
    onGone: () => void,
  ) {
    setIsTaking(true);
    const result = await takeOverMailboxDraftAction({
      mailboxId,
      draftId,
    }).catch(() => null);
    setIsTaking(false);
    if (result?.ok) return onTaken(result.value);
    if (result?.error.kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE)
      return onGone();
    const isRefused =
      result?.error.status === 422 || result?.error.status === 413;
    toast.error(t(isRefused ? "takeOverRefused" : "takeOverFailed"));
  }

  return { isTaking, takeOver };
}

/** "Draft · Ann, saved 2 minutes ago", for everyone who can open the Mailbox. */
export function DraftLabel({ draft }: { draft: MailboxSavedDraft }) {
  const t = useTranslations("App.Mailboxes.Draft");
  const format = useFormatter();
  return (
    <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
      <span className="text-foreground font-medium">{t("label")}</span>
      {draft.editor ? (
        <>
          {" · "}
          <bdi>{draft.editor.name}</bdi>
        </>
      ) : null}
      {" · "}
      {t("savedAt", {
        time: format.dateTime(new Date(draft.savedAt), "dateTimeMedium"),
      })}
    </p>
  );
}

/** Where the saving of an open form stands. */
export function DraftStatus({
  autosave: { status, isSaved, hasUnsaved },
}: {
  autosave: Autosave;
}) {
  const t = useTranslations("App.Mailboxes.Draft");
  return (
    <span className="text-muted-foreground self-center text-xs">
      {status === "saving" ? t("saving") : null}
      {status !== "saving" && isSaved && !hasUnsaved ? t("saved") : null}
      {/* Announced: only this one asks for attention. */}
      <span role="status">{status === "failed" ? t("notSaved") : null}</span>
    </span>
  );
}

/** Says that the open form's draft went to someone else, or away. */
export function DraftLost({
  mailboxId,
  autosave: { conflict, status, takeBack, refused },
}: {
  mailboxId: string;
  autosave: Autosave;
}) {
  const t = useTranslations("App.Mailboxes.Draft");
  const { isTaking, takeOver } = useTakeOver(mailboxId);
  if (!conflict)
    return status === "gone" ? (
      <p role="alert" className="text-destructive text-sm">
        {t("gone")}
      </p>
    ) : null;
  return (
    <div className="flex flex-col items-start gap-2">
      <p
        role="alert"
        className="text-destructive text-sm [overflow-wrap:anywhere]"
      >
        {t("lost", writerOf(conflict))}
      </p>
      <Button
        type="button"
        size="sm"
        loading={isTaking}
        onClick={() =>
          void takeOver(conflict.id, takeBack, () =>
            refused({
              code: "NOT_FOUND",
              kind: CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE,
            }),
          )
        }
      >
        {t("takeBack")}
      </Button>
    </div>
  );
}

/** Asks before a draft is deleted for everyone, and names who writes it. */
export function DiscardDraft({
  mailboxId,
  draft,
  isOpen,
  onOpenChange,
  title,
  onDiscarded,
  settle,
  onCloseAutoFocus,
}: {
  mailboxId: string;
  /** Null when only this page's text goes, not a saved draft. */
  draft: Pick<OpenedMailboxDraft, "editor" | "isMine"> | null;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  title: string;
  onDiscarded: () => void;
  /** Ends the saves and names what to delete; revision 0 deletes nothing. */
  settle: () => Promise<{ id: string; revision: number } | null>;
  onCloseAutoFocus?: () => void;
}) {
  const t = useTranslations("App.Mailboxes.Draft");
  const [isPending, setIsPending] = useState(false);

  async function discard() {
    setIsPending(true);
    const saved = await settle();
    const result =
      saved && saved.revision > 0
        ? await discardMailboxDraftAction({
            mailboxId,
            draftId: saved.id,
            revision: saved.revision,
          }).catch(() => null)
        : null;
    setIsPending(false);
    onOpenChange(false);
    const isGone =
      saved?.revision === 0 ||
      result?.ok ||
      result?.error.kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE;
    if (isGone) return onDiscarded();
    toast.error(
      t(
        result?.error.kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_CHANGED
          ? "discardChanged"
          : "discardFailed",
      ),
    );
  }

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(open) => !isPending && onOpenChange(open)}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {draft ? t("Discard.saved", writerOf(draft)) : t("Discard.typed")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>
            {t("Discard.keep")}
          </AlertDialogCancel>
          <AlertDialogAction
            loading={isPending}
            onClick={(event) => {
              // It closes once the draft is gone.
              event.preventDefault();
              void discard();
            }}
          >
            {t("Discard.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A saved draft someone else writes, or one that needs a word before editing. */
export function ReadOnlyDraft({
  mailboxId,
  draft,
  onTaken,
  onGone,
  close,
  discardTitle,
}: {
  mailboxId: string;
  draft: OpenedMailboxDraft;
  onTaken: (draft: OpenedMailboxDraft) => void;
  /** Sent or discarded, here or elsewhere. */
  onGone: () => void;
  close: ReactNode;
  discardTitle: string;
}) {
  const t = useTranslations("App.Mailboxes.Draft");
  const tMail = useTranslations("App.Mailboxes");
  const tCompose = useTranslations("App.Mailboxes.Compose");
  const tAddresses = useTranslations("App.Mailboxes.Addresses");
  const format = useFormatter();
  // Core's clock can run ahead of ours.
  const now = new Date();
  const { isTaking, takeOver } = useTakeOver(mailboxId);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const savedAt = new Date(draft.savedAt);
  const lists = [
    // A reply's recipient is the thread's.
    [tCompose("to"), draft.emailId ? [] : draft.to],
    [tAddresses("cc"), draft.cc],
    [tAddresses("bcc"), draft.bcc],
  ] as const;

  return (
    <div className="flex w-full flex-col items-start gap-3 text-sm">
      <p className="text-muted-foreground [overflow-wrap:anywhere]">
        {t("writing", {
          ...writerOf(draft),
          time: format.relativeTime(savedAt > now ? now : savedAt, now),
        })}
      </p>
      {lists.map(([name, addresses]) =>
        addresses.length > 0 ? (
          <p key={name} className="break-all">
            <span className="text-muted-foreground">{name}</span>{" "}
            <bdi>{addresses.join(", ")}</bdi>
          </p>
        ) : null,
      )}
      {draft.emailId ? null : (
        <p className="font-medium [overflow-wrap:anywhere]">
          <bdi>{draft.subject || tMail("noSubject")}</bdi>
        </p>
      )}
      {draft.text ? (
        <p
          dir="auto"
          className="w-full whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {draft.text}
        </p>
      ) : null}
      {draft.files.length > 0 ? <KeptFiles files={draft.files} /> : null}
      {draft.truncated ? (
        <p>{t("truncated")}</p>
      ) : draft.formatted ? (
        <p>{t("formatted")}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {draft.truncated ? null : (
          <Button
            type="button"
            size="sm"
            variant="primary"
            loading={isTaking}
            onClick={() =>
              void takeOver(draft.id, onTaken, () => {
                toast.error(t("alreadyGone"));
                onGone();
              })
            }
          >
            {t("takeOver", writerOf(draft))}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={isTaking}
          onClick={() => setIsDiscarding(true)}
        >
          {t("Discard.confirm")}
        </Button>
        {close}
      </div>
      <DiscardDraft
        mailboxId={mailboxId}
        draft={draft}
        isOpen={isDiscarding}
        onOpenChange={setIsDiscarding}
        title={discardTitle}
        onDiscarded={onGone}
        settle={async () => draft}
      />
    </div>
  );
}

/** The files a draft was saved with: names and sizes are all there is of them. */
export function KeptFiles({
  files,
  onRemove,
}: {
  files: OpenedMailboxDraft["files"];
  /** Unset where they cannot be changed. */
  onRemove?: () => void;
}) {
  const t = useTranslations("App.Mailboxes");
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      <ul aria-label={t("Files.list")} className="flex flex-col gap-1">
        {files.map((file, index) => (
          // Two files may share a name, and the list never reorders.
          <li key={`${index}-${file.name}`} className="break-all">
            <bdi>{file.name}</bdi>{" "}
            <span className="text-muted-foreground">
              {formatBytes(file.size)}
            </span>
          </li>
        ))}
      </ul>
      {onRemove ? (
        <>
          <p className="text-muted-foreground">{t("Draft.keptFiles")}</p>
          <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
            {t("Draft.removeFiles")}
          </Button>
        </>
      ) : null}
    </div>
  );
}
