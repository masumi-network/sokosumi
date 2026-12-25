"use client";

import { EllipsisVertical, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

import { useRefreshMailboxUnread } from "@/app/components/sidebar/components/mailbox-unread.client";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { markMailboxThreadUnreadAction } from "@/lib/actions/mailbox/action";

/** The thread's "More" menu, for everyone who reads it. */
export function ThreadMenu({
  mailboxId,
  threadId,
  backHref,
}: {
  mailboxId: string;
  threadId: string;
  /** The list the thread was opened from. */
  backHref: string;
}) {
  const t = useTranslations("App.Mailboxes.Thread");
  const router = useRouter();
  const refreshUnread = useRefreshMailboxUnread();
  const [isPending, startTransition] = useTransition();

  function markUnread() {
    startTransition(async () => {
      const result = await markMailboxThreadUnreadAction({
        mailboxId,
        threadId,
      }).catch(() => null);
      if (!result?.ok) {
        toast.error(t("failed"));
        return;
      }
      // Leave before anything refreshes: shown again, the thread is read again.
      router.push(backHref);
      router.refresh();
      refreshUnread();
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="size-10 md:size-8"
          aria-label={t("more")}
          loading={isPending}
        >
          <EllipsisVertical aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {/* The keyboard still opens the menu of a loading button. */}
        <DropdownMenuItem disabled={isPending} onSelect={markUnread}>
          <Mail aria-hidden />
          {t("markUnread")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
