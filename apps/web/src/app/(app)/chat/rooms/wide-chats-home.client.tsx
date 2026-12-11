"use client";

import { ChatHomePageSkeleton } from "@/app/chat/components/chat-home-loading-view";
import { CHAT_WELCOME_PATH } from "@/app/chat/utils/chat-route-base";
import { useRouterRedirect } from "@/hooks/effects/use-router-redirect";
import { useIsMdUpMedia } from "@/hooks/use-mobile";

/**
 * `/chat/rooms` is the phone's Chats list (`md:hidden`). On a wide screen the
 * sidebar holds that list, so the page sends the reader Home, painting Home's
 * bones until it lands instead of an empty main. Covers a rotated phone, a
 * widened window and a shared link.
 *
 * Wide means Tailwind `md` in rem, the breakpoint that hides the list: with a
 * larger default font the list still shows past 768px, and must stay.
 */
export function WideChatsHome() {
  // `undefined` until the client knows the width: a phone stays put.
  useRouterRedirect(useIsMdUpMedia() === true ? CHAT_WELCOME_PATH : null);

  return (
    <div className="hidden md:block">
      <ChatHomePageSkeleton />
    </div>
  );
}
