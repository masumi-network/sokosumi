"use client";

import type { SendSeoAuditChatRequest } from "@sokosumi/core-client";
import { useRef, useState } from "react";

export interface SeoChatDraft {
  id: number;
  text: string;
  plan?: SendSeoAuditChatRequest["plan"];
  identity: string;
  /** True once `text` has been merged into `chatQuestion` (false only if queued while a send was in flight). */
  applied: boolean;
}

function mergeDraftText(typed: string, draft: string) {
  return typed.trim() ? `${typed.trimEnd()}\n\n${draft}` : draft;
}

/**
 * Shared SEO chat surface state scoped by viewer+audit identity so composer text
 * and queued drafts survive switching between inline chat on Agent and the floating sheet.
 */
export function useSeoChatState(chatIdentity: string) {
  const [chatOpen, setChatOpen] = useState(false);
  const [chatDraft, setChatDraft] = useState<SeoChatDraft | null>(null);
  const [questionState, setQuestionState] = useState<{
    identity: string;
    value: string;
  }>({ identity: chatIdentity, value: "" });
  const nextChatDraftId = useRef(0);
  const chatSendingRef = useRef(false);
  const lastIdentityRef = useRef(chatIdentity);

  if (lastIdentityRef.current !== chatIdentity) {
    lastIdentityRef.current = chatIdentity;
    chatSendingRef.current = false;
  }
  if (chatDraft && chatDraft.identity !== chatIdentity) {
    setChatDraft(null);
  }
  const chatQuestion =
    questionState.identity === chatIdentity ? questionState.value : "";

  function setChatQuestion(next: string | ((current: string) => string)) {
    setQuestionState((prev) => {
      const base = prev.identity === chatIdentity ? prev.value : "";
      const value = typeof next === "function" ? next(base) : next;
      return { identity: chatIdentity, value };
    });
  }

  function setChatSending(sending: boolean) {
    chatSendingRef.current = sending;
    if (!sending) {
      setChatDraft((current) => {
        if (!current || current.applied || current.identity !== chatIdentity) {
          return current;
        }
        setChatQuestion((typed) => mergeDraftText(typed, current.text));
        return { ...current, applied: true };
      });
    }
  }

  function openChat(
    draft?: string,
    plan?: SendSeoAuditChatRequest["plan"],
    options?: { openSheet?: boolean },
  ) {
    if (draft) {
      nextChatDraftId.current += 1;
      const applied = !chatSendingRef.current;
      if (applied) {
        setChatQuestion((typed) => mergeDraftText(typed, draft));
      }
      setChatDraft({
        id: nextChatDraftId.current,
        text: draft,
        plan,
        identity: chatIdentity,
        applied,
      });
    }
    if (options?.openSheet !== false) setChatOpen(true);
  }

  return {
    chatOpen,
    setChatOpen,
    chatDraft,
    setChatDraft,
    chatQuestion,
    setChatQuestion,
    setChatSending,
    openChat,
  };
}
