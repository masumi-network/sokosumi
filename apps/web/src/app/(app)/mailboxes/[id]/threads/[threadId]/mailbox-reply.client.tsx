"use client";

import type { MailboxReplyTarget } from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  getMailboxReplyTargetAction,
  sendMailboxReplyAction,
} from "@/lib/actions/mailbox/action";

interface MailboxReplyProps {
  mailboxId: string;
  threadId: string;
  emailId: string;
}

type Notice =
  | "recipientsChanged"
  | "draftChanged"
  | "unresolved"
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
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_EMAIL_TAKES_NO_REPLY)
    return "takesNoReply";
  if (error.status === 429) return "busy";
  if (error.status === 403 || error.status === 404) return "gone";
  if (error.status === 422) return "tooLong";
  // The reply may be out. The same draft sends it at most once.
  return "unconfirmed";
}

interface Draft {
  target: MailboxReplyTarget;
  text: string;
  /** One id per draft: Core sends a repeated one once. */
  id: string;
  /**
   * What the button does next. `sendAgain`: it may be out, so only the same
   * text goes again. `sendAnyway`: past `unresolvedReplyId`, an earlier reply
   * that may be out. `null`: the email takes no reply any more.
   */
  next: "send" | "sendAgain" | "sendAnyway" | null;
  unresolvedReplyId?: string;
}

/**
 * A plain-text reply to one email, inline so session replay keeps skipping it
 * (the layout's `data-sentry-block`). It shows every recipient before a send,
 * and only sends to those.
 */
export function MailboxReply(email: MailboxReplyProps) {
  const t = useTranslations("App.Mailboxes.Reply");
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleOpen() {
    startTransition(async () => {
      setNotice(null);
      const result = await getMailboxReplyTargetAction(email).catch(() => null);
      if (!result?.ok) return setNotice("targetFailed");
      if (result.value.recipients.length === 0) return setNotice("none");
      setDraft({
        target: result.value,
        text: "",
        id: crypto.randomUUID(),
        next: "send",
      });
    });
  }

  function handleClose() {
    setDraft(null);
    setNotice(null);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!draft?.next || isPending || !draft.text.trim()) return;
    startTransition(async () => {
      setNotice(null);
      const result = await sendMailboxReplyAction({
        ...email,
        expectedRecipients: draft.target.recipients,
        text: draft.text,
        draftId: draft.id,
        unresolvedReplyId: draft.unresolvedReplyId,
      }).catch(() => null);
      if (result?.ok) {
        toast.success(t("sent"));
        return handleClose();
      }
      const next = result ? noticeFor(result.error) : "unconfirmed";
      if (next === "recipientsChanged" && result?.error.recipients)
        setDraft({
          ...draft,
          target: { ...draft.target, recipients: result.error.recipients },
        });
      if (next === "unconfirmed") setDraft({ ...draft, next: "sendAgain" });
      if (next === "takesNoReply") setDraft({ ...draft, next: null });
      // Told to check the thread first; the next send names what it goes past.
      if (next === "unresolved")
        setDraft({
          ...draft,
          id: crypto.randomUUID(),
          next: "sendAnyway",
          unresolvedReplyId: result?.error.unresolvedReplyId,
        });
      setNotice(next);
    });
  }

  const alert = notice ? (
    <p role="alert" className="text-destructive text-sm">
      {t(notice)}
    </p>
  ) : null;

  if (!draft)
    return (
      <div className="flex flex-col items-start gap-2">
        <Button size="sm" loading={isPending} onClick={handleOpen}>
          {t("open")}
        </Button>
        {alert}
      </div>
    );

  const { target, text, next } = draft;
  const recipient = target.recipients.join(", ");
  return (
    <form
      onSubmit={handleSubmit}
      className="border-border flex flex-col gap-3 border-t pt-3"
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
          readOnly={isPending || next === "sendAgain" || !next}
          onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        />
      </div>
      {alert}
      <div className="flex gap-2">
        {next ? (
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={isPending}
            disabled={!text.trim()}
          >
            {t(next)}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={isPending}
          onClick={handleClose}
        >
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
