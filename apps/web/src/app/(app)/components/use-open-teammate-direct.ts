"use client";

import type { ChatPerson } from "@sokosumi/core-client";
import { useState } from "react";
import { toast } from "sonner";
import { openDirectWithParticipant } from "@/app/chat/components/open-direct-with-participant";
import { useAbortController } from "@/hooks/effects/use-abort-controller";

/**
 * Opens a Direct with a teammate picked in Search, one at a time. Each open
 * holds an abort signal; `cancel` (Search closed, or another pick) and
 * unmount (the provider replaces the dialog per workspace) abort it, so a
 * late answer never navigates or toasts over what the reader did since.
 */
export function useOpenTeammateDirect(messageFailed: (name: string) => string) {
  const [opening, setOpening] = useState<ChatPerson | null>(null);
  const request = useAbortController();

  function cancel() {
    request.abort();
    setOpening(null);
  }

  async function open(person: ChatPerson, navigate: (href: string) => void) {
    if (opening) return;
    const controller = request.start();
    const current = () => !controller.signal.aborted;
    const fail = () => {
      if (current()) toast.error(messageFailed(person.name));
    };
    setOpening(person);
    try {
      await openDirectWithParticipant({
        profile: { kind: "human", id: person.id },
        selectedRoomId: null,
        router: {
          push: (href) => {
            if (current()) navigate(href);
          },
        },
        onError: fail,
      });
    } catch {
      fail();
    } finally {
      if (current()) {
        request.release(controller);
        setOpening(null);
      }
    }
  }

  return { opening, open, cancel };
}
