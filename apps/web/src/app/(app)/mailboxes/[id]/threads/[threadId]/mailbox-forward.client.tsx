"use client";

import { isMailboxFileSendable } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { type FormEvent, type KeyboardEvent, useId, useState } from "react";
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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { sendMailboxForwardAction } from "@/lib/actions/mailbox/action";
import {
  AddressField,
  type AddressList,
  addressesOf,
  CopyFields,
  copiesOf,
  MAX_RECIPIENTS,
  NO_ADDRESSES,
} from "../../address-fields.client";
import { useDraftGuard } from "../../use-draft-guard";
import { useDraftSend } from "../../use-draft-send";

interface MailboxForwardProps {
  email: { mailboxId: string; threadId: string; emailId: string };
  /** Every file of the email: a forward sends all of them. */
  files: { filename: string; allowed: boolean }[];
}

/**
 * Under one received email: sends it on, inline like a reply so session replay
 * keeps skipping it. It names every file before a send, since Resend offers no
 * way to leave one out.
 */
export function MailboxForward({ email, files }: MailboxForwardProps) {
  const t = useTranslations("App.Mailboxes.Forward");
  const [state, setState] = useState<"new" | "open" | "closed" | "blocked">(
    "new",
  );
  // An older Core still allows types Resend refuses.
  const blocked = files.filter(
    ({ filename, allowed }) => !allowed || !isMailboxFileSendable(filename),
  );

  if (state === "open")
    return (
      <div className="w-full">
        <ForwardForm
          email={email}
          files={files}
          onClose={() => setState("closed")}
        />
      </div>
    );
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        size="sm"
        // The form that had the focus is gone.
        autoFocus={state === "closed"}
        onClick={() => setState(blocked.length > 0 ? "blocked" : "open")}
      >
        {t("open")}
      </Button>
      {state === "blocked" ? (
        <p
          role="alert"
          className="text-destructive text-sm [overflow-wrap:anywhere]"
        >
          <bdi>
            {t("blocked", {
              files: blocked.map(({ filename }) => filename).join(", "),
            })}
          </bdi>
        </p>
      ) : null}
    </div>
  );
}

function ForwardForm({
  email,
  files,
  onClose,
}: MailboxForwardProps & { onClose: () => void }) {
  const t = useTranslations("App.Mailboxes.Forward");
  const id = useId();
  const [note, setNote] = useState("");
  const [lists, setLists] = useState<Record<"to" | "cc" | "bcc", AddressList>>({
    to: NO_ADDRESSES,
    cc: NO_ADDRESSES,
    bcc: NO_ADDRESSES,
  });

  const to = addressesOf(lists.to);
  const count = Object.values(lists).flatMap(addressesOf).length;
  const isComplete = to.length > 0 && count <= MAX_RECIPIENTS;
  const { send, next, notice, refused, unresolvedKind, isPending, isLocked } =
    useDraftSend(
      (draft) =>
        sendMailboxForwardAction({
          ...email,
          to,
          ...copiesOf(lists.cc, lists.bcc),
          ...(note.trim() && { text: note }),
          ...draft,
        }),
      () => {
        toast.success(t("sent"));
        onClose();
      },
    );

  const isDirty = count > 0 || note.trim() !== "";
  const { isDiscarding, setIsDiscarding, handleDiscard } = useDraftGuard(
    isDirty,
    isPending,
    onClose,
  );

  function handleSend() {
    if (!isPending && isComplete) send();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    handleSend();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // "Forward anyway" goes past a warning, so it takes the button.
    if (event.repeat || next === "sendAnyway") return;
    if (event.currentTarget.reportValidity()) handleSend();
  }

  return (
    <>
      <form
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        className="flex w-full flex-col gap-3"
      >
        <AddressField
          id={`${id}-to`}
          label={t("to")}
          list={lists.to}
          onChange={(list) => setLists({ ...lists, to: list })}
          isLocked={isLocked}
          isRequired
          autoFocus
        />
        <CopyFields
          cc={lists.cc}
          bcc={lists.bcc}
          onChange={(changed) => setLists({ ...lists, ...changed })}
          count={count}
          isLocked={isLocked}
        />
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-note`}>{t("note")}</Label>
          <Textarea
            id={`${id}-note`}
            aria-describedby={`${id}-hint`}
            dir="auto"
            maxLength={50_000}
            rows={3}
            value={note}
            readOnly={isLocked}
            onChange={(event) => setNote(event.target.value)}
          />
          <p id={`${id}-hint`} className="text-muted-foreground text-sm">
            {t("noteHint")}
          </p>
        </div>
        {files.length > 0 ? (
          <div className="flex flex-col gap-1 text-sm">
            <p id={`${id}-files`}>{t("files")}</p>
            <ul aria-labelledby={`${id}-files`} className="break-all">
              {files.map(({ filename }, index) => (
                // Two files may share a name, and the list never reorders.
                <li key={`${index}-${filename}`}>
                  <bdi>{filename}</bdi>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {notice ? (
          <p role="alert" className="text-destructive text-sm">
            {notice === "recipientInvalid"
              ? t(notice, {
                  count: refused.length,
                  addresses: refused.join(", "),
                })
              : notice === "unresolved"
                ? t(notice, { kind: unresolvedKind ?? "reply" })
                : // A forward names its files, so none is ever too large here.
                  t(notice === "tooLarge" ? "refused" : notice)}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button
            type="submit"
            size="sm"
            variant="primary"
            aria-keyshortcuts={
              next === "sendAnyway" ? undefined : "Meta+Enter Control+Enter"
            }
            loading={isPending}
            disabled={!isComplete}
          >
            {t(next)}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isPending}
            onClick={() => (isDirty ? setIsDiscarding(true) : onClose())}
          >
            {t("cancel")}
          </Button>
        </div>
      </form>
      {/* Outside the form: its keys must not send. */}
      <AlertDialog open={isDiscarding} onOpenChange={setIsDiscarding}>
        <AlertDialogContent
          // No trigger to return to: "Keep writing" means the note.
          onCloseAutoFocus={() =>
            document.getElementById(`${id}-note`)?.focus()
          }
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Discard.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Discard.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Discard.keep")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDiscard}>
              {t("Discard.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
