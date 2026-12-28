"use client";

import { useRouter } from "next/navigation";

import { useMailboxUnreadThreads } from "@/app/components/sidebar/components/mailbox-unread.client";
import { useMailboxNewMail } from "@/hooks/effects/use-mailbox-new-mail";
import { hasSearch } from "./[id]/list-query";

/**
 * Reads the open page again when another thread of its Mailbox turns unread,
 * but no search: each one asks Resend anew.
 * shortcut: a second email in a thread that is already unread changes no
 * count, so it waits for the next focus; send a per-Mailbox time of the newest
 * mail with the counts when that is too late.
 */
export function RefreshOnNewMail({ mailboxId }: { mailboxId: string }) {
  const router = useRouter();
  useMailboxNewMail(useMailboxUnreadThreads(mailboxId), () => {
    if (!hasSearch(window.location.search)) router.refresh();
  });
  return null;
}
