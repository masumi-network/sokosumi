"use client";

import type { MailboxReplyTarget } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { Forward, ReplyAll } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  type KeyboardEvent,
  useId,
  useRef,
  useState,
  useTransition,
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
import { EmailFilesField, useEmailFiles } from "../../email-files.client";
import {
  type EmailAction,
  focusEmailHeaderActions,
  useEmailActionRunner,
} from "./email-actions.client";
import { emailCardClass } from "./email-side";
import { blockedFiles, MailboxForward } from "./mailbox-forward.client";

/** The email a reply answers. */
interface AnsweredEmail {
  mailboxId: string;
  threadId: string;
  emailId: string;
}

interface MailboxReplyProps {
  email: AnsweredEmail;
  mailboxAddress: string;
  /** Who wrote the email. */
  name: string;
  /** False for an email that takes no reply; it may still be forwarded. */
  canReply: boolean;
  /** Every file of the email; undefined when it cannot be forwarded. */
  forwardFiles: { filename: string; allowed: boolean }[] | undefined;
  /** Shows the reply bar while no form is open. Else the email's header opens them. */
  hasBar: boolean;
  /** The reply may name people in Cc and Bcc. */
  canCopy: boolean;
  /** The reply may carry files. */
  canAttach: boolean | undefined;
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
  | "tooLarge"
  | "refused"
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
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_FILES_REFUSED)
    return "refused";
  if (error.status === 429) return "busy";
  if (error.status === 403 || error.status === 404) return "gone";
  if (error.status === 413) return "tooLarge";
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

/** Whom the draft does not reach, of these. */
function leftOffBy({ target, cc, bcc }: Draft, addresses: string[] = []) {
  const reached = new Set(
    [...target.recipients, ...addressesOf(cc), ...addressesOf(bcc)].map(
      bareAddress,
    ),
  );
  return addresses.filter((address) => !reached.has(address));
}

/** The draft as "Reply all": everyone in Cc, unless it may already be out. */
function toEveryone(draft: Draft): Draft {
  if (!draft.next || draft.isTextLocked) return draft;
  const added = [...draft.cc.added, ...leftOffBy(draft, draft.target.replyAll)];
  return { ...draft, cc: { ...draft.cc, added } };
}

/**
 * Below one email: replies to it just sent, then a plain-text reply or a
 * forward, inline so session replay keeps skipping it (the layout's
 * `data-sentry-block`). It shows every recipient before a send, and only sends
 * to those.
 */
export function MailboxReply({
  email,
  mailboxAddress,
  name,
  canReply,
  forwardFiles,
  hasBar,
  canCopy,
  canAttach,
  listedIds,
}: MailboxReplyProps) {
  const t = useTranslations("App.Mailboxes.Reply");
  const tFiles = useTranslations("App.Mailboxes.Files");
  const tForward = useTranslations("App.Mailboxes.Forward");
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const attached = useEmailFiles();
  const [notice, setNotice] = useState<Notice | null>(null);
  /** The addresses the notice is about, when Core named them. */
  const [refused, setRefused] = useState<string[]>([]);
  /** What the unconfirmed earlier email was. */
  const [unresolvedKind, setUnresolvedKind] = useState<"forward">();
  const [isOpening, startOpening] = useTransition();
  // Not a transition: React would hold back any page opened while it runs.
  const [isSending, setIsSending] = useState(false);
  const [sent, setSent] = useState<{ emailId: string; text: string }[]>([]);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [forward, setForward] = useState<"closed" | "open" | "blocked">(
    "closed",
  );
  const slot = useRef<HTMLLIElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const replyForm = useRef<HTMLDivElement>(null);
  const forwardForm = useRef<HTMLDivElement>(null);
  const blocked = blockedFiles(forwardFiles ?? []);

  useEmailActionRunner(email.emailId, (action) => {
    const openForm = (action === "forward" ? forwardForm : replyForm).current;
    // On screen at once: a long email may hide what stands below it.
    flushSync(() => run(action));
    slot.current?.scrollIntoView({ block: "nearest" });
    // A form that was open already keeps its draft.
    openForm?.querySelector("textarea")?.focus();
  });

  function run(action: EmailAction) {
    if (action === "forward")
      return setForward(blocked.length > 0 ? "blocked" : "open");
    if (isOpening) return;
    if (!draft) return handleOpen(action === "replyAll");
    if (action === "replyAll" && !isSending) setDraft(toEveryone(draft));
  }

  /** The form that had the focus is gone. */
  function focusOpener() {
    if (bar.current) bar.current.querySelector("button")?.focus();
    else focusEmailHeaderActions(email.emailId);
  }

  function handleForwardClose() {
    flushSync(() => setForward("closed"));
    focusOpener();
  }

  function handleOpen(isToEveryone: boolean) {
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
      const opened: Draft = {
        target: result.value,
        cc: NO_ADDRESSES,
        bcc: NO_ADDRESSES,
        text: "",
        id: crypto.randomUUID(),
        next: "send",
        // Core's limit; a missing id only warns once more than needed.
        shownIds: listedIds.slice(0, 1_000),
      };
      setDraft(isToEveryone ? toEveryone(opened) : opened);
    });
  }

  function handleClose() {
    flushSync(() => {
      setDraft(null);
      attached.clear();
      setNotice(null);
      setIsDiscarding(false);
    });
    focusOpener();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // The dialog's keys arrive here too.
    if (isDiscarding) return;
    // "Send anyway" goes past a warning, so it takes the button.
    if (event.repeat || draft?.next === "sendAnyway") return;
    if (event.currentTarget.reportValidity()) void handleSend();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void handleSend();
  }

  async function handleSend() {
    if (!draft?.next || isSending || !draft.text.trim()) return;
    if (recipientCount(draft) > MAX_RECIPIENTS) return;
    setIsSending(true);
    setNotice(null);
    try {
      const files = await attached.read();
      if (!files) return;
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
        ...(files.length > 0 && { files }),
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
      setUnresolvedKind(result?.error.unresolvedKind);
      setNotice(
        next === "answered" && draft.isTextLocked ? "answeredOrOwn" : next,
      );
    } finally {
      setIsSending(false);
    }
  }

  const alert = notice ? (
    <p role="alert" className="text-destructive text-sm">
      {notice === "recipientInvalid" || notice === "paused"
        ? t(notice, { count: refused.length, addresses: refused.join(", ") })
        : notice === "unresolved"
          ? t(notice, { kind: unresolvedKind ?? "reply" })
          : notice === "refused" || notice === "tooLarge"
            ? tFiles(notice)
            : t(notice)}
    </p>
  ) : null;

  // Shown until the thread lists them itself.
  const sentReplies = sent.filter(
    ({ emailId }) => !listedIds.includes(emailId),
  );
  // Without the bar, it still shows that a reply asked for above is loading.
  const showsBar = !draft && forward !== "open" && (hasBar || isOpening);
  return (
    <li ref={slot} className="flex flex-col gap-2 empty:hidden">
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
        <div ref={replyForm}>{renderForm(draft)}</div>
      ) : null}
      {forward === "open" && forwardFiles ? (
        <div ref={forwardForm}>
          <MailboxForward
            email={email}
            files={forwardFiles}
            onClose={handleForwardClose}
          />
        </div>
      ) : null}
      {showsBar ? (
        <div ref={bar} className="flex flex-wrap gap-2">
          {canReply ? (
            <Button
              variant="outline"
              className="text-muted-foreground min-w-0 flex-1 basis-60 justify-start font-normal"
              loading={isOpening}
              onClick={() => run("reply")}
            >
              <bdi className="truncate">{t("bar", { name })}</bdi>
            </Button>
          ) : null}
          {canReply && canCopy ? (
            <Button disabled={isOpening} onClick={() => run("replyAll")}>
              <ReplyAll aria-hidden />
              {t("openAll")}
            </Button>
          ) : null}
          {forwardFiles ? (
            <Button disabled={isOpening} onClick={() => run("forward")}>
              <Forward aria-hidden />
              {tForward("open")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {draft ? null : alert}
      {forward === "blocked" ? (
        <p
          role="alert"
          className="text-destructive text-sm [overflow-wrap:anywhere]"
        >
          <bdi>{tForward("blocked", { files: blocked.join(", ") })}</bdi>
        </p>
      ) : null}
    </li>
  );

  function renderForm(current: Draft) {
    const { target, text, next } = current;
    const isDirty =
      text.trim() !== "" ||
      attached.files.length > 0 ||
      [current.cc, current.bcc].flatMap(addressesOf).length > 0;
    const recipient = target.recipients.join(", ");
    // A Core deployed before this page names neither.
    const addable = leftOffBy(current, target.replyAll);
    const leftOff = [...addable, ...leftOffBy(current, target.leftOff)];
    return (
      <form
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        className="flex w-full flex-col gap-3"
      >
        <EmailFilesField
          attached={attached}
          canAttach={canAttach}
          isLocked={Boolean(current.isTextLocked) || !next}
          size="sm"
          send={
            next ? (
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
            ) : null
          }
          cancel={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => (isDirty ? setIsDiscarding(true) : handleClose())}
            >
              {t("cancel")}
            </Button>
          }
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
          {canCopy && addable.length > 0 && next && !current.isTextLocked ? (
            <Button
              type="button"
              size="sm"
              className="self-start"
              onClick={() => {
                setDraft(toEveryone(current));
                // This button is gone once everyone is in Cc.
                document.getElementById(id)?.focus();
              }}
            >
              {t("openAll")}
            </Button>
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
              // Three lines, then it grows; `rows` is for browsers that cannot.
              rows={3}
              className="min-h-24 md:min-h-20"
              value={text}
              readOnly={current.isTextLocked || !next}
              onChange={(event) =>
                setDraft({ ...current, text: event.target.value })
              }
            />
          </div>
          {alert}
        </EmailFilesField>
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
    <div className="flex w-full flex-col">
      <div className={cn(emailCardClass(true), "text-sm")}>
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
    </div>
  );
}
