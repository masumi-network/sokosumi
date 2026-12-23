import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { MailboxPageUnreadCount } from "@/app/components/sidebar/components/mailbox-unread.client";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { mailboxNames } from "@/lib/utils/mailbox-names";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

export default async function MailboxesPage() {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const [enabled, list, t] = await Promise.all([
    mailboxService.isEnabled(),
    mailboxService.list(),
    getTranslations("App.Mailboxes"),
  ]);
  if (!enabled || !list) notFound();
  // Core sends the cap to managers only.
  const canManage = list.cap !== undefined;

  return (
    <>
      <h1 className="text-2xl font-light tracking-tight">{t("title")}</h1>
      <ul className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {list.mailboxes.map((mailbox) => {
          const { name, detail } = mailboxNames(mailbox);
          const body = (
            <>
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 truncate font-medium" title={name}>
                  {name}
                </span>
                <MailboxPageUnreadCount
                  mailboxId={mailbox.id}
                  count={mailbox.unreadThreadCount ?? 0}
                />
              </span>
              {detail ? (
                <span
                  className="text-muted-foreground min-w-0 truncate text-sm"
                  title={detail}
                >
                  {detail}
                </span>
              ) : null}
              <span className="text-muted-foreground text-xs">
                {mailbox.access ? t(`access.${mailbox.access}`) : t("noAccess")}
              </span>
            </>
          );
          return (
            <li
              key={mailbox.id}
              className={cn(HOLDER_ITEM_CLASS, "flex items-center")}
            >
              {mailbox.access ? (
                <Link
                  href={`/mailboxes/${mailbox.id}`}
                  className={cn(
                    HOLDER_ITEM_HOVER_CLASS,
                    "flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg p-4",
                  )}
                >
                  {body}
                </Link>
              ) : (
                <div className="flex min-w-0 flex-1 flex-col gap-0.5 p-4">
                  {body}
                </div>
              )}
              {canManage ? (
                <Button asChild variant="ghost" size="sm" className="mx-2">
                  <Link
                    href={`/mailboxes/${mailbox.id}/members`}
                    aria-label={t("manageMembersOf", {
                      name,
                    })}
                  >
                    {t("manageMembers")}
                  </Link>
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
