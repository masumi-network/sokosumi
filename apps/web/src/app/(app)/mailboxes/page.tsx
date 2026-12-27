import { Mail, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { MailboxPageUnreadCount } from "@/app/components/sidebar/components/mailbox-unread.client";
import { PageEmpty } from "@/components/common/page-empty";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import { PageHeader } from "@/components/page-header";
import { PageSearchRows } from "@/components/page-list-search";
import { PageListSearchField } from "@/components/page-list-search-field";
import { PageSearchNoMatches } from "@/components/page-search-no-matches";
import { Button } from "@/components/ui/button";
import { mailboxService } from "@/lib/services/mailbox.service";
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

  const columns: ListColumn<"access" | "unread">[] = [
    {
      id: "access",
      label: t("list.access"),
      className: "hidden w-36 @xl/list:table-cell",
    },
    { id: "unread", label: t("unread"), className: "w-24" },
  ];

  return (
    <>
      <PageHeader
        title={t("title")}
        className="pb-0"
        search={list.mailboxes.length > 0 ? <PageListSearchField /> : null}
      />
      {list.mailboxes.length === 0 ? (
        <PageEmpty
          kind="first"
          icon={Mail}
          title={t("list.empty")}
          description={t("list.emptyDescription")}
        />
      ) : (
        <>
          <ListTable
            // Stays mounted, so its rows keep counting as the query changes.
            className="has-[tbody:empty]:hidden"
            label={t("title")}
            title={t("list.mailbox")}
            columns={columns}
            actionsLabel={canManage ? t("manageMembers") : undefined}
          >
            <PageSearchRows
              rows={list.mailboxes.map((mailbox) => {
                const { name, detail } = mailboxNames(mailbox);
                const access = mailbox.access
                  ? t(`access.${mailbox.access}`)
                  : t("noAccess");
                return {
                  primary: [name, detail],
                  content: (
                    <ListRow
                      key={mailbox.id}
                      columns={columns}
                      href={
                        mailbox.access ? `/mailboxes/${mailbox.id}` : undefined
                      }
                      lead={
                        <Mail
                          aria-hidden
                          className="text-muted-foreground size-4"
                        />
                      }
                      title={<span title={name}>{name}</span>}
                      sub={
                        detail ? (
                          <span title={detail}>{detail}</span>
                        ) : undefined
                      }
                      // The address, until the list is wide enough for it beside the name.
                      below={
                        detail ? (
                          <span className="text-muted-foreground block truncate ps-7.5 @3xl/list:hidden">
                            {detail}
                          </span>
                        ) : undefined
                      }
                      cells={{
                        access,
                        unread: (
                          <MailboxPageUnreadCount
                            mailboxId={mailbox.id}
                            count={mailbox.unreadThreadCount ?? 0}
                          />
                        ),
                      }}
                      actions={
                        canManage ? (
                          <Button asChild variant="ghost" size="icon">
                            <Link
                              href={`/mailboxes/${mailbox.id}/members`}
                              aria-label={t("manageMembersOf", {
                                name,
                              })}
                              title={t("manageMembers")}
                            >
                              <Users aria-hidden />
                            </Link>
                          </Button>
                        ) : undefined
                      }
                    />
                  ),
                };
              })}
            />
          </ListTable>
          <PageSearchNoMatches />
        </>
      )}
    </>
  );
}
