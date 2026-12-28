"use client";

import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export type DraftNotice =
  | "recipientInvalid"
  | "refused"
  | "tooLarge"
  | "draftChanged"
  | "unresolved"
  | "paused"
  | "busy"
  | "gone"
  | "invalid"
  | "unconfirmed";

interface DraftError {
  kind?: string;
  status?: number;
  recipients?: string[];
  unresolvedReplyId?: string;
  unresolvedKind?: "forward";
}

function noticeFor(error: DraftError): DraftNotice {
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_RECIPIENT_INVALID)
    return "recipientInvalid";
  if (
    error.kind === CORE_API_ERROR_KINDS.MAILBOX_FORWARD_REFUSED ||
    error.kind === CORE_API_ERROR_KINDS.MAILBOX_FILES_REFUSED
  )
    return "refused";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_DRAFT_CHANGED)
    return "draftChanged";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_REPLY_UNRESOLVED)
    return "unresolved";
  if (error.kind === CORE_API_ERROR_KINDS.MAILBOX_COMPOSE_PAUSED)
    return "paused";
  if (error.status === 429) return "busy";
  if (error.status === 403 || error.status === 404) return "gone";
  if (error.status === 413) return "tooLarge";
  if (error.status === 422) return "invalid";
  // The email may be out. The same draft sends it at most once.
  return "unconfirmed";
}

/** Sends one new email or forward at most once, and says what stopped it. */
export function useDraftSend(
  action: (draft: { draftId: string; unresolvedReplyId?: string }) => Promise<
    | { ok: true }
    | { ok: false; error: DraftError }
    /** Nothing was sent, and the form already says why. */
    | "stopped"
  >,
  onSent: () => void,
) {
  const router = useRouter();
  /** One id per email: Core sends a repeated one once. */
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  /** `sendAgain`: it may be out, so only the same email goes again. */
  const [next, setNext] = useState<"send" | "sendAgain" | "sendAnyway">("send");
  const [unresolvedReplyId, setUnresolvedReplyId] = useState<string>();
  const [notice, setNotice] = useState<DraftNotice | null>(null);
  const [error, setError] = useState<DraftError>();
  // Not a transition: React would hold back any page opened while it runs.
  const [isSending, setIsSending] = useState(false);
  const [isLeaving, startLeaving] = useTransition();
  const isPending = isSending || isLeaving;

  async function send() {
    setIsSending(true);
    setNotice(null);
    try {
      const result = await action({ draftId, unresolvedReplyId }).catch(
        () => null,
      );
      if (result === "stopped") return;
      if (result?.ok) return startLeaving(onSent);
      let reason = result ? noticeFor(result.error) : "unconfirmed";
      // This email may be out itself: a new id would send it twice.
      if (reason === "unresolved" && next === "sendAgain")
        reason = "draftChanged";
      if (reason === "unconfirmed") setNext("sendAgain");
      // Told to check first; the next send names what it goes past.
      if (reason === "unresolved") {
        setDraftId(crypto.randomUUID());
        setNext("sendAnyway");
        setUnresolvedReplyId(result?.error.unresolvedReplyId);
      }
      setError(result?.error);
      setNotice(reason);
      // The page may then say why and until when; the text stays.
      if (reason === "paused") router.refresh();
    } finally {
      setIsSending(false);
    }
  }

  return {
    send,
    next,
    notice,
    /** The addresses the notice is about, when Core named them. */
    refused: error?.recipients ?? [],
    unresolvedKind: error?.unresolvedKind,
    isPending,
    isLocked: isPending || next === "sendAgain",
  };
}
