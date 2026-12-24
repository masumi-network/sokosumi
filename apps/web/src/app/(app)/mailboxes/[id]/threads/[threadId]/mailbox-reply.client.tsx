"use client";

import type { MailboxReplyTarget } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  getMailboxReplyTargetAction,
  sendMailboxReplyAction,
} from "@/lib/actions/mailbox/action";
import { cn } from "@/lib/utils";
import {
  type AddressList,
  addressesOf,
  CopyFields,
  copiesOf,
  MAX_RECIPIENTS,
  NO_ADDRESSES,
} from "../../address-fields.client";
import { bubbleClass } from "./email-side";

/** The email a reply answers. */
interface AnsweredEmail {
  mailboxId: string;
  threadId: string;
  emailId: string;
  /** Its To and Cc as written: whom the reply leaves off. */
  addressed: string[];
  /** Its From and Reply-To as written: whom a plain reply is for. */
  senders: string[];
}

interface MailboxReplyProps {
  email: AnsweredEmail;
  mailboxAddress: string;
  /** The reply may name people in Cc and Bcc. */
  canCopy: boolean;
  /** The emails and unlisted replies the thread shows. */
  listedIds: string[];
}

type Notice =
  | "recipientsChanged"
  | "draftChanged"
  | "unresolved"
  | "recipientInvalid"
  | "paused"
  | "answered"
  | "answeredOrOwn"
  | "busy"
  | "gone"
  | "none"
  | "takesNoReply"
  | "tooLong"
  | "unconfirmed"
  | "targetFailed";

function noticeFor(error: { kind?: string; status?: number }): Notice {
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_RECIPIENTS_CHANGED)
    return "recipientsChanged";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_DRAFT_CHANGED)
    return "draftChanged";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_REPLY_UNRESOLVED)
    return "unresolved";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_RECIPIENT_INVALID)
    return "recipientInvalid";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_COMPOSE_PAUSED)
    return "paused";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_THREAD_ANSWERED)
    return "answered";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_EMAIL_TAKES_NO_REPLY)
    return "takesNoReply";
  if (error.status === 429) return "busy";
  if (error.status === 403 || error.status === 404) return "gone";
  if (error.status === 422) return "tooLong";
  // The reply may be out. The same draft sends it at most once.
  return "unconfirmed";
}

/**
 * The address in `Ann <ann@example.com>`, to compare it. As in Core, only the
 * domain ignores case: `Ann@` and `ann@` may be two people.
 */
function bareAddress(value: string): string {
  return (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value)
    .trim()
    .replace(/@[^@]*$/, (domain) => domain.toLowerCase());
}

const bareKey = (value: string) => bareAddress(value).toLowerCase();

const recipientCount = ({ target, cc, bcc }: Draft) =>
  target.recipients.length + addressesOf(cc).length + addressesOf(bcc).length;

interface Draft {
  target: MailboxReplyTarget;
  cc: AddressList;
  bcc: AddressList;
  text: string;
  /** One id per draft: Core sends a repeated one once. */
  id: string;
  /**
   * What the button does next. `sendAgain`: it may be out. `sendAnyway`: past
   * `unresolvedReplyId`, an earlier reply that may be out, or past the answer
   * of someone else. `null`: the email takes no reply any more.
   */
  next: "send" | "sendAgain" | "sendAnyway" | null;
  /** It may be out, so only the same text goes again, to the same people. */
  isTextLocked?: boolean;
  unresolvedReplyId?: string;
  /**
   * What the thread showed when the form opened. Not what a refresh adds
   * meanwhile: nobody may have looked.
   */
  shownIds: string[];
  /** The answers warned about, which `sendAnyway` goes past. */
  answersKey?: string;
}

/**
 * Under one email: replies to it just sent, then a plain-text reply, inline so
 * session replay keeps skipping it (the layout's `data-sentry-block`). It
 * shows every recipient before a send, and only sends to those.
 */
export function MailboxReply({
  email,
  mailboxAddress,
  canCopy,
  listedIds,
}: MailboxReplyProps) {
  const t = useTranslations("App.Mailboxes.Reply");
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** The addresses the notice is about, when Core named them. */
  const [refused, setRefused] = useState<string[]>([]);
  const [isAll, setIsAll] = useState(false);
  const [isOpening, startOpening] = useTransition();
  const [isSending, startSending] = useTransition();
  const [sent, setSent] = useState<{ emailId: string; text: string }[]>([]);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [hasClosed, setHasClosed] = useState(false);

  const answered = new Set([mailboxAddress, ...email.senders].map(bareKey));
  const canReplyAll =
    canCopy &&
    email.addressed.some((address) => !answered.has(bareKey(address)));

  function handleOpen(toAll: boolean) {
    setIsAll(toAll);
    startOpening(async () => {
      setNotice(null);
      const { mailboxId, threadId, emailId } = email;
      const result = await getMailboxReplyTargetAction({
        mailboxId,
        threadId,
        emailId,
      }).catch(() => null);
      if (!result?.ok) return setNotice("targetFailed");
      if (result.value.recipients.length === 0) return setNotice("none");
      setDraft({
        target: result.value,
        cc: {
          ...NO_ADDRESSES,
          // A Core deployed before this page sends none.
          added: toAll ? (result.value.replyAll ?? []) : [],
        },
        bcc: NO_ADDRESSES,
        text: "",
        id: crypto.randomUUID(),
        next: "send",
        // Core's limit; a missing id only warns once more than needed.
        shownIds: listedIds.slice(0, 1_000),
      });
    });
  }

  function handleClose() {
    setDraft(null);
    setNotice(null);
    setIsDiscarding(false);
    setHasClosed(true);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // The dialog's keys arrive here too.
    if (isDiscarding) return;
    // "Send anyway" goes past a warning, so it takes the button.
    if (event.repeat || draft?.next === "sendAnyway") return;
    if (event.currentTarget.reportValidity()) handleSend();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    handleSend();
  }

  function handleSend() {
    if (!draft?.next || isSending || !draft.text.trim()) return;
    if (recipientCount(draft) > MAX_RECIPIENTS) return;
    startSending(async () => {
      setNotice(null);
      const { mailboxId, threadId, emailId } = email;
      const result = await sendMailboxReplyAction({
        mailboxId,
        threadId,
        emailId,
        expectedRecipients: draft.target.recipients,
        ...copiesOf(draft.cc, draft.bcc),
        text: draft.text,
        draftId: draft.id,
        unresolvedReplyId: draft.unresolvedReplyId,
        shownIds: draft.shownIds,
        answersKey: draft.answersKey,
      }).catch(() => null);
      if (result?.ok) {
        toast.success(t("sent"));
        setSent([...sent, { emailId: result.value.emailId, text: draft.text }]);
        return handleClose();
      }
      const next = result ? noticeFor(result.error) : "unconfirmed";
      if (next === "recipientsChanged" && result?.error.recipients)
        setDraft({
          ...draft,
          target: { ...draft.target, recipients: result.error.recipients },
        });
      if (next === "unconfirmed")
        setDraft({ ...draft, next: "sendAgain", isTextLocked: true });
      if (next === "takesNoReply") setDraft({ ...draft, next: null });
      // Told to check the thread first; the next send names what it goes past.
      if (next === "unresolved")
        setDraft({
          ...draft,
          id: crypto.randomUUID(),
          next: "sendAnyway",
          isTextLocked: false,
          unresolvedReplyId: result?.error.unresolvedReplyId,
        });
      if (next === "answered")
        setDraft({
          ...draft,
          next: "sendAnyway",
          answersKey: result?.error.answersKey,
        });
      setRefused(result?.error.recipients ?? []);
      setNotice(
        next === "answered" && draft.isTextLocked ? "answeredOrOwn" : next,
      );
    });
  }

  const alert = notice ? (
    <p role="alert" className="text-destructive text-sm">
      {notice === "recipientInvalid" || notice === "paused"
        ? t(notice, { count: refused.length, addresses: refused.join(", ") })
        : t(notice)}
    </p>
  ) : null;

  // Shown until the thread lists them itself.
  const sentReplies = sent.filter(
    ({ emailId }) => !listedIds.includes(emailId),
  );
  return (
    <>
      {sentReplies.map((reply) => (
        <SentReply
          key={reply.emailId}
          from={mailboxAddress}
          status={t("sentStatus")}
          text={reply.text}
        />
      ))}
      {draft && isSending ? (
        <SentReply
          from={mailboxAddress}
          status={t("sending")}
          text={draft.text}
        />
      ) : draft ? (
        renderForm(draft)
      ) : (
        <div className="flex flex-col items-start gap-2">
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              // The form that had the focus is gone.
              autoFocus={hasClosed}
              loading={isOpening && !isAll}
              disabled={isOpening}
              onClick={() => handleOpen(false)}
            >
              {t("open")}
            </Button>
            {canReplyAll ? (
              <Button
                size="sm"
                loading={isOpening && isAll}
                disabled={isOpening}
                onClick={() => handleOpen(true)}
              >
                {t("openAll")}
              </Button>
            ) : null}
          </div>
          {alert}
        </div>
      )}
    </>
  );

  function renderForm(current: Draft) {
    const { target, text, next } = current;
    const recipient = target.recipients.join(", ");
    const reached = new Set(
      [
        ...target.recipients,
        ...addressesOf(current.cc),
        ...addressesOf(current.bcc),
      ].map(bareAddress),
    );
    // A Core deployed before this page names neither.
    const others = target.replyAll
      ? [...target.replyAll, ...(target.leftOff ?? [])]
      : email.addressed;
    const leftOff = others.filter((address) => {
      const bare = bareAddress(address);
      // The Mailbox's own address is ours, so its case never matters.
      if (bare.toLowerCase() === mailboxAddress.toLowerCase()) return false;
      return !reached.has(bare) && reached.add(bare);
    });
    return (
      <form
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        className="flex w-11/12 flex-col gap-3 md:w-3/4"
      >
        <p className="text-sm break-all">
          <span className="text-muted-foreground">{t("to")}</span>{" "}
          <bdi>{recipient}</bdi>
        </p>
        {recipient !== target.from ? (
          <p className="text-semantic-destructive text-sm [overflow-wrap:anywhere]">
            {target.from
              ? t("differs", { recipient, from: target.from })
              : t("differsUnknown", { recipient })}
          </p>
        ) : null}
        {leftOff.length > 0 ? (
          <p className="text-sm break-all">
            <span className="text-muted-foreground">{t("leftOff")}</span>{" "}
            {leftOff.map((address, index) => (
              <span key={address}>
                {index > 0 ? ", " : null}
                <bdi>{address}</bdi>
              </span>
            ))}
          </p>
        ) : null}
        {canCopy ? (
          <CopyFields
            cc={current.cc}
            bcc={current.bcc}
            onChange={(lists) => setDraft({ ...current, ...lists })}
            count={recipientCount(current)}
            isLocked={current.isTextLocked || !next}
          />
        ) : null}
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>{t("label")}</Label>
          <Textarea
            id={id}
            dir="auto"
            autoFocus
            required
            maxLength={50_000}
            rows={6}
            value={text}
            readOnly={current.isTextLocked || !next}
            onChange={(event) =>
              setDraft({ ...current, text: event.target.value })
            }
          />
        </div>
        {alert}
        <div className="flex gap-2">
          {next ? (
            <Button
              type="submit"
              size="sm"
              variant="primary"
              aria-keyshortcuts={
                next === "sendAnyway" ? undefined : "Meta+Enter Control+Enter"
              }
              disabled={
                !text.trim() || recipientCount(current) > MAX_RECIPIENTS
              }
            >
              {t(next)}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              text.trim() ? setIsDiscarding(true) : handleClose()
            }
          >
            {t("cancel")}
          </Button>
        </div>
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
      </form>
    );
  }
}

/** A reply on its way or out, drawn like the emails above it. */
function SentReply({
  from,
  status,
  text,
}: {
  from: string;
  status: string;
  text: string;
}) {
  const t = useTranslations("App.Mailboxes");
  return (
    <div className={cn(bubbleClass(true), "text-sm")}>
      <span className="sr-only">{t("sentByUs")}</span>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <bdi className="min-w-0 font-medium break-all">{from}</bdi>
        <span role="status" className="text-muted-foreground text-xs">
          {status}
        </span>
      </div>
      <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {text}
      </p>
    </div>
  );
}
