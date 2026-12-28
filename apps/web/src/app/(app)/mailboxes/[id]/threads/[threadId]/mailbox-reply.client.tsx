"use client";

import type {
  MailboxReplyTarget,
  MailboxSavedDraft,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  type DraftFields,
  useMailboxDraftAutosave,
} from "@/hooks/effects/use-mailbox-draft-autosave";
import {
  getMailboxDraftAction,
  getMailboxReplyTargetAction,
  type OpenedMailboxDraft,
  saveMailboxDraftAction,
  sendMailboxReplyAction,
} from "@/lib/actions/mailbox/action";
import { cn } from "@/lib/utils";
import {
  type AddressList,
  addressesOf,
  CopyFields,
  completeOf,
  copiesOf,
  listOf,
  MAX_RECIPIENTS,
  NO_ADDRESSES,
} from "../../address-fields.client";
import { EmailFilesField, useEmailFiles } from "../../email-files.client";
import {
  DiscardDraft,
  DraftLabel,
  DraftLost,
  DraftStatus,
  isEditable,
  ReadOnlyDraft,
} from "../../saved-draft.client";
import {
  type EmailAsk,
  focusOpener,
  useEmailActionRunner,
} from "./email-actions.client";
import { emailCardClass, emailFormClass } from "./email-side";
import {
  blockedFiles,
  FormTitle,
  MailboxForward,
} from "./mailbox-forward.client";

/** The email a reply answers. */
interface AnsweredEmail {
  mailboxId: string;
  threadId: string;
  emailId: string;
}

interface MailboxReplyProps {
  email: AnsweredEmail;
  /** Who wrote the email, and when, as the thread shows it. */
  name: string;
  time: string;
  /** The last email shown: its answer stands right below it, so no title says which one. */
  isNewest?: boolean;
  mailboxAddress: string;
  /** Every file of the email; undefined when it cannot be forwarded. */
  forwardFiles: { filename: string; allowed: boolean }[] | undefined;
  /** The reply may name people in Cc and Bcc. */
  canCopy: boolean;
  /** The reply may carry files. */
  canAttach: boolean | undefined;
  /** The emails and unlisted replies the thread shows. */
  listedIds: string[];
  /** The saved draft of a reply to it, and who writes it. */
  savedDraft?: MailboxSavedDraft;
}

/** The draft of an open form belongs to whoever has it open. */
const OWN = { editor: null, isMine: true };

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

/** What a saved draft keeps of it; Core reads whom it answers itself. */
const fieldsOf = ({ cc, bcc, text }: Draft): DraftFields => ({
  cc: completeOf(cc),
  bcc: completeOf(bcc),
  text,
});

const withSaved = (draft: Draft, saved: OpenedMailboxDraft): Draft => ({
  ...draft,
  cc: listOf(saved.cc),
  bcc: listOf(saved.bcc),
  text: saved.text,
});

/** The draft as "Reply all": everyone in Cc, unless it may already be out. */
function toEveryone(draft: Draft): Draft {
  if (!draft.next || draft.isTextLocked) return draft;
  const added = [...draft.cc.added, ...leftOffBy(draft, draft.target.replyAll)];
  return { ...draft, cc: { ...draft.cc, added } };
}

/**
 * The forms of one email, at the end of the thread, which its header or the
 * reply bar opens: replies to it just sent, then a plain-text reply and a
 * forward, inline so session replay keeps skipping them (the layout's
 * `data-sentry-block`). It shows every recipient before a send, and only sends
 * to those.
 */
export function MailboxReply({
  email,
  name,
  time,
  isNewest = false,
  mailboxAddress,
  forwardFiles,
  canCopy,
  canAttach,
  listedIds,
  savedDraft,
}: MailboxReplyProps) {
  const t = useTranslations("App.Mailboxes.Reply");
  const tFiles = useTranslations("App.Mailboxes.Files");
  const tForward = useTranslations("App.Mailboxes.Forward");
  const tDraft = useTranslations("App.Mailboxes.Draft");
  const router = useRouter();
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  /** A saved draft that is only shown, and the form it would open in. */
  const [shown, setShown] = useState<{
    saved: OpenedMailboxDraft;
    form: Draft;
  } | null>(null);
  const attached = useEmailFiles();
  const [notice, setNotice] = useState<Notice | null>(null);
  /** The addresses the notice is about, when Core named them. */
  const [refused, setRefused] = useState<string[]>([]);
  /** What the unconfirmed earlier email was. */
  const [unresolvedKind, setUnresolvedKind] = useState<"forward">();
  // Not a transition: React would hold back any page opened while it runs.
  const [isSending, setIsSending] = useState(false);
  const [sent, setSent] = useState<{ emailId: string; text: string }[]>([]);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [isLoadingDraft, setIsLoadingDraft] = useState(false);
  /** Closing, once the draft is saved: no send or new text until then. */
  const [isKeeping, setIsKeeping] = useState(false);
  const [forward, setForward] = useState<"closed" | "open" | "blocked">(
    "closed",
  );
  const slot = useRef<HTMLLIElement>(null);
  const isOpening = useRef(false);
  const replyOpener = useRef<HTMLElement>(null);
  const forwardOpener = useRef<HTMLElement>(null);
  const replyForm = useRef<HTMLDivElement>(null);
  const forwardForm = useRef<HTMLDivElement>(null);
  const blocked = blockedFiles(forwardFiles ?? []);
  const autosave = useMailboxDraftAutosave({
    fields: draft && fieldsOf(draft),
    files: attached.files,
    isPaused: isSending || Boolean(draft?.isTextLocked) || !draft?.next,
    // Core takes drafts where a reply may name people.
    save: canCopy
      ? ({ cc, bcc, text }, { id: draftId, ...version }) =>
          saveMailboxDraftAction({
            mailboxId: email.mailboxId,
            draftId,
            reply: { threadId: email.threadId, emailId: email.emailId },
            ...(cc?.length && { cc }),
            ...(bcc?.length && { bcc }),
            text,
            ...version,
          })
      : null,
    onLeave(isSaved) {
      if (!isSaved) toast.error(tDraft("notSavedOnLeave"));
      // The list and the thread name the draft.
      else router.refresh();
    },
  });

  useEmailActionRunner(email.emailId, (ask) => {
    if (ask.action === "forward") {
      const isOpen = forward === "open";
      if (!isOpen) forwardOpener.current = ask.control;
      show(forwardForm, () =>
        setForward(blocked.length > 0 ? "blocked" : "open"),
      );
      // A form that was open already keeps its draft.
      if (isOpen) focusText(forwardForm);
      return;
    }
    if (isOpening.current) return;
    if (shown) {
      focusText(replyForm);
      return;
    }
    if (!draft) return handleOpen(ask);
    show(replyForm, () => {
      if (ask.action === "replyAll" && !isSending && !isKeeping)
        setDraft(toEveryone(draft));
    });
    focusText(replyForm);
  });

  /** On screen at once: the header that asked may be far above. */
  function show(form: RefObject<HTMLElement | null>, change: () => void) {
    flushSync(change);
    (form.current ?? slot.current)?.scrollIntoView({ block: "nearest" });
  }

  function focusText(form: RefObject<HTMLElement | null>) {
    // A draft that is only shown has no text field.
    (
      form.current?.querySelector("textarea") ??
      form.current?.querySelector("button")
    )?.focus();
  }

  function handleForwardClose() {
    flushSync(() => setForward("closed"));
    focusOpener(email.emailId, forwardOpener.current);
  }

  async function handleOpen({ action, control }: EmailAsk) {
    isOpening.current = true;
    replyOpener.current = control;
    setNotice(null);
    const { mailboxId, threadId, emailId } = email;
    const result = await getMailboxReplyTargetAction({
      mailboxId,
      threadId,
      emailId,
    }).catch(() => null);
    const draftId = result?.ok ? result.value.draft?.id : undefined;
    const read = draftId
      ? await getMailboxDraftAction({ mailboxId, draftId }).catch(() => null)
      : null;
    const saved = read?.ok ? read.value : undefined;
    // Sent or discarded a moment ago: the form starts empty.
    const isGone =
      read?.ok === false &&
      read.error.kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE;
    isOpening.current = false;
    show(replyForm, () => {
      if (!result?.ok || (draftId && !saved && !isGone))
        return setNotice("targetFailed");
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
      if (saved && !isEditable(saved)) return setShown({ saved, form: opened });
      const form = saved ? withSaved(opened, saved) : opened;
      const next = action === "replyAll" ? toEveryone(form) : form;
      // Everyone in Cc is no text of a person: alone it is not worth a draft.
      autosave.open(fieldsOf(saved ? form : next), saved);
      setDraft(next);
    });
  }

  /** The form with a draft taken over, as it was last saved. */
  function handleTaken(form: Draft, saved: OpenedMailboxDraft) {
    const next = withSaved(form, saved);
    show(replyForm, () => {
      autosave.open(fieldsOf(next), saved);
      setShown(null);
      setDraft(next);
    });
    router.refresh();
  }

  /** Closes the form and keeps its draft; open when that did not work. */
  async function handleKeep() {
    setIsKeeping(true);
    try {
      if (await autosave.flush()) return handleCloseAndRefresh();
      toast.error(tDraft("closeFailed"));
    } finally {
      setIsKeeping(false);
    }
  }

  function handleClose() {
    flushSync(() => {
      setDraft(null);
      setShown(null);
      attached.clear();
      setNotice(null);
      setIsDiscarding(false);
    });
    focusOpener(email.emailId, replyOpener.current);
  }

  /** Closes it where the page still shows the draft as it was. */
  function handleCloseAndRefresh() {
    handleClose();
    router.refresh();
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
    if (autosave.conflict || isKeeping) return;
    if (recipientCount(draft) > MAX_RECIPIENTS) return;
    setIsSending(true);
    setNotice(null);
    try {
      const version = await autosave.settle(attached.files);
      const isSaved = version !== null && version.revision > 0;
      // The draft has its files: only a change of them goes out again.
      const files =
        isSaved && !version.replaceFiles ? [] : await attached.read();
      if (!files) return;
      if (!version) {
        toast.error(tDraft("unsettled"));
        return;
      }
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
        ...(isSaved && {
          savedDraft: {
            id: version.id,
            revision: version.revision,
            ...(version.replaceFiles && { replaceFiles: true }),
          },
        }),
      }).catch(() => null);
      if (result?.ok) {
        toast.success(t("sent"));
        setSent([...sent, { emailId: result.value.emailId, text: draft.text }]);
        return handleClose();
      }
      if (
        result?.error.kind ===
          CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_CHANGED ||
        result?.error.kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE
      ) {
        autosave.refused(result.error);
        return;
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
      ) : shown ? (
        <div ref={replyForm} data-form="email" className={emailFormClass}>
          <FormTitle>{t("title", { name, time })}</FormTitle>
          <ReadOnlyDraft
            mailboxId={email.mailboxId}
            draft={shown.saved}
            discardTitle={t("Discard.title")}
            onTaken={(saved) => handleTaken(shown.form, saved)}
            onGone={handleCloseAndRefresh}
            close={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                autoFocus
                onClick={handleClose}
              >
                {tDraft("close")}
              </Button>
            }
          />
        </div>
      ) : savedDraft ? (
        <div className="flex flex-col items-start gap-1">
          <FormTitle>{t("title", { name, time })}</FormTitle>
          <div className="flex flex-wrap items-center gap-2">
            <DraftLabel draft={savedDraft} />
            <Button
              type="button"
              size="sm"
              loading={isLoadingDraft}
              onClick={async ({ currentTarget: control }) => {
                if (isOpening.current) return;
                setIsLoadingDraft(true);
                await handleOpen({ action: "reply", control });
                setIsLoadingDraft(false);
              }}
            >
              {tDraft("open")}
            </Button>
          </div>
        </div>
      ) : null}
      {forward === "open" && forwardFiles ? (
        <div ref={forwardForm}>
          <MailboxForward
            email={email}
            title={tForward("title", { name, time })}
            files={forwardFiles}
            onClose={handleForwardClose}
          />
        </div>
      ) : null}
      {!draft && alert ? (
        <div className="flex flex-col gap-1">
          <FormTitle>{t("title", { name, time })}</FormTitle>
          {alert}
        </div>
      ) : null}
      {forward === "blocked" ? (
        <div className="flex flex-col gap-1">
          <FormTitle>{tForward("title", { name, time })}</FormTitle>
          <p
            role="alert"
            className="text-destructive text-sm [overflow-wrap:anywhere]"
          >
            <bdi>{tForward("blocked", { files: blocked.join(", ") })}</bdi>
          </p>
        </div>
      ) : null}
    </li>
  );

  function renderForm(current: Draft) {
    const { target, text, next } = current;
    // No longer this form's to save or delete, only to read.
    const isLost = autosave.conflict !== null;
    const isLocal = isLost || Boolean(current.isTextLocked);
    const isLocked = isLocal || !next || isKeeping;
    const isDirty =
      autosave.isSaved ||
      text.trim() !== "" ||
      attached.files.length > 0 ||
      [current.cc, current.bcc].flatMap(addressesOf).length > 0;
    const isKept = canCopy && (autosave.isSaved || autosave.hasUnsaved);
    const recipient = target.recipients.join(", ");
    // A Core deployed before this page names neither.
    const addable = leftOffBy(current, target.replyAll);
    const leftOff = [...addable, ...leftOffBy(current, target.leftOff)];
    return (
      <form
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget)) void autosave.flush();
        }}
        aria-labelledby={`${id}-title`}
        data-form="email"
        className={emailFormClass}
      >
        <FormTitle
          id={`${id}-title`}
          className={isNewest ? "sr-only" : undefined}
        >
          {t("title", { name, time })}
        </FormTitle>
        <EmailFilesField
          attached={attached}
          canAttach={canAttach}
          isLocked={isLocked}
          size="sm"
          kept={{
            files: autosave.keptFiles,
            onRemove: autosave.removeKeptFiles,
          }}
          send={
            next && !isLost ? (
              <Button
                type="submit"
                size="sm"
                variant="primary"
                aria-keyshortcuts={
                  next === "sendAnyway" ? undefined : "Meta+Enter Control+Enter"
                }
                disabled={
                  isKeeping ||
                  !text.trim() ||
                  recipientCount(current) > MAX_RECIPIENTS
                }
              >
                {t(next)}
              </Button>
            ) : null
          }
          cancel={
            <>
              {isKept && (isKeeping || !isLocked) ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  loading={isKeeping}
                  onClick={() => void handleKeep()}
                >
                  {tDraft("close")}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isKeeping}
                onClick={() =>
                  isDirty ? setIsDiscarding(true) : handleClose()
                }
              >
                {isKept ? tDraft("Discard.confirm") : t("cancel")}
              </Button>
              {canCopy ? <DraftStatus autosave={autosave} /> : null}
            </>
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
          {canCopy && addable.length > 0 && !isLocked ? (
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
              isLocked={isLocked}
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
              readOnly={isLocked}
              onChange={(event) =>
                setDraft({ ...current, text: event.target.value })
              }
            />
          </div>
          {alert}
          <DraftLost mailboxId={email.mailboxId} autosave={autosave} />
        </EmailFilesField>
        <DiscardDraft
          mailboxId={email.mailboxId}
          draft={isLocal || !autosave.isSaved ? null : OWN}
          isOpen={isDiscarding}
          onOpenChange={setIsDiscarding}
          title={t("Discard.title")}
          onDiscarded={handleCloseAndRefresh}
          settle={async () =>
            isLocal
              ? { id: current.id, revision: 0 }
              : autosave.settle(attached.files)
          }
          // No trigger to return to: "Keep writing" means the text.
          onCloseAutoFocus={() => document.getElementById(id)?.focus()}
        />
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
        <p
          dir="auto"
          className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {text}
        </p>
      </div>
    </div>
  );
}
