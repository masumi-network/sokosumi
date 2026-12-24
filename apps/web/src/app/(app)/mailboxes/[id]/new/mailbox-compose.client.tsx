"use client";

import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  type KeyboardEvent,
  useId,
  useState,
  useTransition,
} from "react";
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

type Notice =
  | "recipientInvalid"
  | "draftChanged"
  | "unresolved"
  | "paused"
  | "busy"
  | "gone"
  | "invalid"
  | "unconfirmed";

function noticeFor(error: { kind?: string; status?: number }): Notice {
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_RECIPIENT_INVALID)
    return "recipientInvalid";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_DRAFT_CHANGED)
    return "draftChanged";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_REPLY_UNRESOLVED)
    return "unresolved";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_COMPOSE_PAUSED)
    return "paused";
  if (error.status === 429) return "busy";
  if (error.status === 403 || error.status === 404) return "gone";
  if (error.status === 422) return "invalid";
  // The email may be out. The same draft sends it at most once.
  return "unconfirmed";
}

/**
 * A new plain-text email. Inline on its own page, so session
 * replay keeps skipping it (the layout's `data-sentry-block`).
 */
export function MailboxCompose({
  mailboxId,
  from,
}: {
  mailboxId: string;
  from: string;
}) {
  const t = useTranslations("App.Mailboxes.Compose");
  const router = useRouter();
  const id = useId();
  const [email, setEmail] = useState({ subject: "", text: "" });
  const [lists, setLists] = useState<Record<"to" | "cc" | "bcc", AddressList>>({
    to: NO_ADDRESSES,
    cc: NO_ADDRESSES,
    bcc: NO_ADDRESSES,
  });
  /** One id per email: Core sends a repeated one once. */
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  /** `sendAgain`: it may be out, so only the same email goes again. */
  const [next, setNext] = useState<"send" | "sendAgain" | "sendAnyway">("send");
  const [unresolvedReplyId, setUnresolvedReplyId] = useState<string>();
  const [notice, setNotice] = useState<Notice | null>(null);
  /** The addresses the notice is about, when Core named them. */
  const [refused, setRefused] = useState<string[]>([]);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [isPending, startTransition] = useTransition();

  const to = addressesOf(lists.to);
  const count = Object.values(lists).flatMap(addressesOf).length;
  const hasContent =
    count > 0 || Object.values(email).some((value) => value.trim());
  const isComplete =
    to.length > 0 &&
    count <= MAX_RECIPIENTS &&
    Object.values(email).every((value) => value.trim());
  const isLocked = isPending || next === "sendAgain";

  useEventListener(hasContent ? "window" : null, "beforeunload", (event) => {
    event.preventDefault();
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    handleSend();
  }

  function handleSend() {
    if (isPending || !isComplete) return;
    startTransition(async () => {
      setNotice(null);
      const result = await sendMailboxEmailAction({
        mailboxId,
        to,
        ...copiesOf(lists.cc, lists.bcc),
        ...email,
        draftId,
        unresolvedReplyId,
      }).catch(() => null);
      if (result?.ok) {
        toast.success(t("sent"));
        router.replace(`/mailboxes/${mailboxId}?folder=sent`);
        return;
      }
      let reason = result ? noticeFor(result.error) : "unconfirmed";
      // This email may be out itself: a new id would send it twice.
      if (reason === "unresolved" && next === "sendAgain")
        reason = "draftChanged";
      if (reason === "unconfirmed") setNext("sendAgain");
      // Told to check Sent first; the next send names what it goes past.
      if (reason === "unresolved") {
        setDraftId(crypto.randomUUID());
        setNext("sendAnyway");
        setUnresolvedReplyId(result?.error.unresolvedReplyId);
      }
      setRefused(result?.error.recipients ?? []);
      setNotice(reason);
      // The page then says why and until when; the text stays.
      if (reason === "paused") router.refresh();
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // "Send anyway" goes past a warning, so it takes the button.
    if (event.repeat || next === "sendAnyway") return;
    if (event.currentTarget.reportValidity()) handleSend();
  }

  const leave = () => router.push(`/mailboxes/${mailboxId}`);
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
              : t(notice)}
          </p>
        ) : null}
        <div className="flex gap-2">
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
          <Button
            type="button"
            variant="ghost"
            disabled={isPending}
            onClick={() => (hasContent ? setIsDiscarding(true) : leave())}
          >
            {t("discard")}
          </Button>
        </div>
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
            <AlertDialogAction onClick={leave}>
              {t("Discard.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
