"use client";

import { CHAT_WELCOME_PATH } from "@/app/chat/utils/chat-route-base";
import { useIsMobileMedia } from "@/hooks/effects/use-mobile";
import { useRouterRedirect } from "@/hooks/effects/use-router-redirect";

/**
 * `/chat/rooms` is the phone's Chats tab; its list is `md:hidden`, so a wider
 * window (a rotated phone, a resized window, a shared link) saw an empty
 * page. Send it Home, where the sidebar already lists every chat. The width
 * is only known in the browser, so this cannot be a server redirect.
 */
export function WideScreenHomeRedirect() {
  useRouterRedirect(useIsMobileMedia() === false ? CHAT_WELCOME_PATH : null);
  return null;
}
