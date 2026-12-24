"use client";

import { useRouter } from "next/navigation";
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
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { sendMailboxEmailAction } from "@/lib/actions/mailbox/action";
import { cn } from "@/lib/utils";
import {
  AddressField,
  type AddressList,
  addressesOf,
  CopyFields,
  copiesOf,
  MAX_RECIPIENTS,
  NO_ADDRESSES,
} from "../address-fields.client";
import { EmailFilesField, useEmailFiles } from "../email-files.client";
import { useDraftSend } from "../use-draft-send";

interface MailboxComposeProps {
  mailboxId: string;
  from: string;
  canAttach: boolean | undefined;
}

/**
 * A new plain-text email. Inline on its own page, so session
 * replay keeps skipping it (the layout's `data-sentry-block`).
 */
export function MailboxCompose(props: MailboxComposeProps) {
  const [round, setRound] = useState(0);
  // Next.js can bring this page back as it was left: a sent or discarded
  // email must not come with it.
  return (
    <ComposeForm key={round} {...props} onDone={() => setRound(round + 1)} />
  );
}

function ComposeForm({
  mailboxId,
  from,
  canAttach,
  onDone,
}: MailboxComposeProps & { onDone: () => void }) {
  const t = useTranslations("App.Mailboxes.Compose");
  const tFiles = useTranslations("App.Mailboxes.Files");
  const router = useRouter();
  const id = useId();
  const [email, setEmail] = useState({ subject: "", text: "" });
  const [lists, setLists] = useState<Record<"to" | "cc" | "bcc", AddressList>>({
    to: NO_ADDRESSES,
    cc: NO_ADDRESSES,
    bcc: NO_ADDRESSES,
  });
  const attached = useEmailFiles();
  const [isDiscarding, setIsDiscarding] = useState(false);

  const to = addressesOf(lists.to);
  const count = Object.values(lists).flatMap(addressesOf).length;
  const hasContent =
    count > 0 ||
    attached.files.length > 0 ||
    Object.values(email).some((value) => value.trim());
  const isComplete =
    to.length > 0 &&
    count <= MAX_RECIPIENTS &&
    Object.values(email).every((value) => value.trim());
  const { send, next, notice, refused, isPending, isLocked } = useDraftSend(
    async (draft) => {
      const files = await attached.read();
      if (!files) return "stopped";
      return sendMailboxEmailAction({
        mailboxId,
        to,
        ...copiesOf(lists.cc, lists.bcc),
        ...email,
        ...draft,
        ...(files.length > 0 && { files }),
      });
    },
    () => {
      toast.success(t("sent"));
      // Whoever opened something else meanwhile stays there.
      if (window.location.pathname === `/mailboxes/${mailboxId}/new`)
        router.replace(`/mailboxes/${mailboxId}?folder=sent`);
      onDone();
    },
  );

  useEventListener(hasContent ? "window" : null, "beforeunload", (event) => {
    event.preventDefault();
  });

  const leave = () => router.push(`/mailboxes/${mailboxId}`);

  function handleDiscard() {
    onDone();
    leave();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    handleSend();
  }

  function handleSend() {
    if (!isPending && isComplete) void send();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // "Send anyway" goes past a warning, so it takes the button.
    if (event.repeat || next === "sendAnyway") return;
    if (event.currentTarget.reportValidity()) handleSend();
  }

  const field = (name: keyof typeof email) => ({
    id: `${id}-${name}`,
    required: true,
    value: email[name],
    readOnly: isLocked,
    onChange: (event: { target: { value: string } }) =>
      setEmail({ ...email, [name]: event.target.value }),
  });

  return (
    <div className={HOLDER_CLASS}>
      <form
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-4 p-4")}
      >
        <p className="text-sm [overflow-wrap:anywhere]">
          <span className="text-muted-foreground">{t("from")}</span>{" "}
          <bdi>{from}</bdi>
        </p>
        <EmailFilesField
          attached={attached}
          canAttach={canAttach}
          isLocked={isLocked}
          send={
            <Button
              type="submit"
              variant="primary"
              aria-keyshortcuts={
                next === "sendAnyway" ? undefined : "Meta+Enter Control+Enter"
              }
              loading={isPending}
              disabled={!isComplete}
            >
              {t(next)}
            </Button>
          }
          cancel={
            <Button
              type="button"
              variant="ghost"
              disabled={isPending}
              onClick={() => (hasContent ? setIsDiscarding(true) : leave())}
            >
              {t("discard")}
            </Button>
          }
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
            <Label htmlFor={`${id}-subject`}>{t("subject")}</Label>
            <Input
              {...field("subject")}
              dir="auto"
              autoComplete="off"
              maxLength={2_000}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-text`}>{t("message")}</Label>
            <Textarea
              {...field("text")}
              dir="auto"
              maxLength={50_000}
              rows={12}
            />
          </div>
          {notice ? (
            <p role="alert" className="text-destructive text-sm">
              {notice === "recipientInvalid"
                ? t(notice, {
                    count: refused.length,
                    addresses: refused.join(", "),
                  })
                : notice === "refused" || notice === "tooLarge"
                  ? tFiles(notice)
                  : t(notice)}
            </p>
          ) : null}
        </EmailFilesField>
      </form>
      {/* Outside the form: its keys must not send. */}
      <AlertDialog open={isDiscarding} onOpenChange={setIsDiscarding}>
        <AlertDialogContent
          // No trigger to return to: "Keep writing" means the text.
          onCloseAutoFocus={() =>
            document.getElementById(`${id}-text`)?.focus()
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
    </div>
  );
}
