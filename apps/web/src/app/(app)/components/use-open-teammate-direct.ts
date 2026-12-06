"use client";

import type { ChatPerson } from "@sokosumi/core-client";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { openDirectWithParticipant } from "@/app/chat/components/open-direct-with-participant";

/**
 * Opens a Direct with a teammate picked in Search, one at a time. Each open
 * holds a token; `cancel` (Search closed, or another pick) replaces it, so a
 * late answer never navigates or toasts over what the reader did since.
 */
export function useOpenTeammateDirect(messageFailed: (name: string) => string) {
  const [opening, setOpening] = useState<ChatPerson | null>(null);
  const requestRef = useRef(0);

  function cancel() {
    requestRef.current += 1;
    setOpening(null);
  }

  async function open(person: ChatPerson, navigate: (href: string) => void) {
    if (opening) return;
    requestRef.current += 1;
    const request = requestRef.current;
    const current = () => request === requestRef.current;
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
      if (current()) setOpening(null);
    }
  }

  return { opening, open, cancel };
}
