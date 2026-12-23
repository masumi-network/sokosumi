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
  if (error.status === 429) return "busy";
  if (error.status === 403 || error.status === 404) return "gone";
  if (error.status === 422) return "tooLong";
  // The reply may be out. The same draft sends it at most once.
  return "unconfirmed";
}

/**
 * A plain-text reply to one email, inline so session replay keeps skipping it
 * (the layout's `data-sentry-block`). It shows every recipient before a send,
 * and only sends to those.
 */
export function MailboxReply(email: MailboxReplyProps) {
  const t = useTranslations("App.Mailboxes.Reply");
  const id = useId();
  const [target, setTarget] = useState<MailboxReplyTarget | null>(null);
  const [text, setText] = useState("");
  // One id per draft: Core sends a repeated one once.
  const [draftId, setDraftId] = useState("");
  // It may be out: only the same text goes again, under the same draft.
  const [isUnconfirmed, setIsUnconfirmed] = useState(false);
  // An earlier reply that may be out, which the person may send past.
  const [unresolvedReplyId, setUnresolvedReplyId] = useState<string>();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleOpen() {
    startTransition(async () => {
      setNotice(null);
      const result = await getMailboxReplyTargetAction(email).catch(() => null);
      if (!result?.ok) return setNotice("targetFailed");
      if (result.value.recipients.length === 0) return setNotice("none");
      setDraftId(crypto.randomUUID());
      setTarget(result.value);
    });
  }

  function handleClose() {
    setTarget(null);
    setText("");
    setIsUnconfirmed(false);
    setUnresolvedReplyId(undefined);
    setNotice(null);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!target || isPending || !text.trim()) return;
    startTransition(async () => {
      setNotice(null);
      const result = await sendMailboxReplyAction({
        ...email,
        expectedRecipients: target.recipients,
        text,
        draftId,
        unresolvedReplyId,
      }).catch(() => null);
      if (result?.ok) {
        toast.success(t("sent"));
        return handleClose();
      }
      const next = result ? noticeFor(result.error) : "unconfirmed";
      if (next === "recipientsChanged" && result?.error.recipients)
        setTarget({ ...target, recipients: result.error.recipients });
      if (next === "unconfirmed") setIsUnconfirmed(true);
      // Told to check the thread first; the next send names what it goes past.
      if (next === "unresolved") {
        setDraftId(crypto.randomUUID());
        setUnresolvedReplyId(result?.error.unresolvedReplyId);
        setIsUnconfirmed(false);
      }
      setNotice(next);
    });
  }

  const alert = notice ? (
    <p role="alert" className="text-destructive text-sm">
      {t(notice)}
    </p>
  ) : null;

  if (!target)
    return (
      <div className="flex flex-col items-start gap-2">
        <Button size="sm" loading={isPending} onClick={handleOpen}>
          {t("open")}
        </Button>
        {alert}
      </div>
    );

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
          readOnly={isPending || isUnconfirmed}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {alert}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          loading={isPending}
          disabled={!text.trim()}
        >
          {t(
            isUnconfirmed
              ? "sendAgain"
              : unresolvedReplyId
                ? "sendAnyway"
                : "send",
          )}
        </Button>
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
