import { redirect } from "next/navigation";
import { connection } from "next/server";
import { loadSidebarChatList } from "@/app/components/private-sidebar-cache";
import PersonalAssistantNav from "@/app/components/sidebar/components/personal-assistant-nav";
import { SidebarChatList } from "@/app/components/sidebar-chat-list.client";
import { Sheet } from "@/components/ui/sheet";
import { getSession } from "@/lib/auth/auth.server";
import { CHAT_CHATS_MOBILE_LIST_SHELL_CLASS } from "../chat-chats-list-shell";
import {
  CHAT_WELCOME_PATH,
  hasChatNoticeFromRecord,
  type NextSearchParamsRecord,
  pathWithSearch,
  toURLSearchParamsFromRecord,
} from "../utils/chat-route-base";
import { WideChatsHome } from "./wide-chats-home.client";

interface ChatPageProps {
  searchParams: Promise<NextSearchParamsRecord>;
}

/**
 * Mobile Chats tab at `/chat/rooms`: Channels + DMs (`md:hidden`). Your Soko
 * Bot (beta-gated) sits in Direct messages, as in the sidebar: its Direct is
 * its one row, so the bot is not listed twice.
 * Notice query → Welcome `/chat?…` (server). A wide screen goes Home
 * ({@link WideChatsHome}): the sidebar holds the list there.
 *
 * Instant Nav uses `chat/rooms/loading.tsx` while this page streams after
 * `connection()`.
 *
 * Membership-visible rooms come from the same private-cache slice as the app
 * sidebar (`getPrivateCachedMembershipVisibleRooms`) so cold load does not
 * double-hit Core (SOK-779). Cache key must match sidebar: session user id +
 * active org. Archived + members stream after so channel-row text can win LCP
 * without waiting on that chrome. They fill into the one mounted list
 * (`SidebarChatList`, as the sidebar does): a Suspense fallback list would be
 * replaced by a second list, dropping a tap or an open dialog.
 */
export default async function ChatPage({ searchParams }: ChatPageProps) {
  const params = await searchParams;
  const qs = toURLSearchParamsFromRecord(params);

  if (hasChatNoticeFromRecord(params)) {
    redirect(pathWithSearch(CHAT_WELCOME_PATH, qs));
  }

  await connection();

  const session = await getSession();
  const activeOrganizationId = session?.session.activeOrganizationId ?? null;
  const currentUserId = session?.user.id ?? "";
  const { rooms, elsewherePins, deferred } = await loadSidebarChatList({
    userId: currentUserId,
    activeOrganizationId,
  });

  return (
    <>
      <Sheet open>
        {/*
          Shell class: top/side main-pad cancel only — see chat-chats-list-shell.ts.
          Grow with content so AppMobileChrome's in-flow tab-bar spacer sits after
          the last row in main's scroll (no nested overflow height-lock).
        */}
        <div className={CHAT_CHATS_MOBILE_LIST_SHELL_CLASS}>
          <SidebarChatList
            // Same key as the sidebar's: one viewer's list never stays on
            // screen while the next viewer's read is pending.
            key={`${currentUserId}:${activeOrganizationId ?? "personal"}`}
            rooms={rooms}
            elsewherePins={elsewherePins}
            deferred={deferred}
            currentUserId={currentUserId}
            organizationId={activeOrganizationId}
            variant="page"
            directFooter={<PersonalAssistantNav nested />}
          />
        </div>
      </Sheet>
      <WideChatsHome />
    </>
  );
}
