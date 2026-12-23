import type { MailboxThreadSummary } from "@sokosumi/core-client";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  SEGMENTED_TABS_LIST_CLASS_NAME,
} from "@/components/ui/tabs-classes";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { ComposePause } from "./compose-pause";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

interface MailboxPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    cursor?: string | string[];
    folder?: string | string[];
  }>;
}

export default async function MailboxPage({
  params,
  searchParams,
}: MailboxPageProps) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const [{ id }, { cursor: rawCursor, folder: rawFolder }] = await Promise.all([
    params,
    searchParams,
  ]);
  const cursor = typeof rawCursor === "string" ? rawCursor : undefined;
  const folder = rawFolder === "sent" ? "sent" : "inbox";
  const [list, page, t, format] = await Promise.all([
    mailboxService.list(),
    mailboxService.threads(id, cursor, folder),
    getTranslations("App.Mailboxes"),
    getFormatter(),
  ]);
  // Gate closed or not a Mailbox caller here: the feature does not exist.
  if (!list) notFound();
  const mailbox = list.mailboxes.find((candidate) => candidate.id === id);
  // Gone, another Workspace's or off the roster: drop it (spec, UI).
  if (!mailbox || !page) redirect("/mailboxes");

  const folderHref = {
    inbox: `/mailboxes/${id}`,
    sent: `/mailboxes/${id}?folder=sent`,
  };

  return (
    <>
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          href="/mailboxes"
          className="text-muted-foreground w-fit text-sm hover:underline"
        >
          {t("backToMailboxes")}
        </Link>
        <h1 className="text-2xl font-light tracking-tight [overflow-wrap:anywhere]">
          <bdi>{mailbox.displayName}</bdi>
        </h1>
        <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
          <bdi>{mailbox.address}</bdi>
        </p>
      </div>
      {mailbox.canCompose ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav
            aria-label={t("folders")}
            className={cn(SEGMENTED_TABS_LIST_CLASS_NAME, "w-fit")}
          >
            {(["inbox", "sent"] as const).map((option) => (
              <Link
                key={option}
                href={folderHref[option]}
                aria-current={option === folder ? "page" : undefined}
                data-state={option === folder ? "active" : "inactive"}
                className={cn(
                  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
                  "focus-visible:ring-ring outline-none focus-visible:ring-2",
                )}
              >
                {t(option)}
              </Link>
            ))}
          </nav>
          {mailbox.composePause ? null : (
            <Button asChild variant="primary">
              <Link href={`/mailboxes/${id}/new`}>{t("newEmail")}</Link>
            </Button>
          )}
        </div>
      ) : null}
      {mailbox.composePause ? (
        <ComposePause pause={mailbox.composePause} />
      ) : null}
      {page.threads.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t(folder === "sent" ? "sentEmpty" : "threadsEmpty")}
        </p>
      ) : (
        <ThreadList
          mailboxId={id}
          threads={page.threads}
          folder={folder}
          t={t}
          format={format}
        />
      )}
      <nav aria-label={t("pagination")} className="flex gap-4 text-sm">
        {cursor ? (
          <Link href={folderHref[folder]} className="hover:underline">
            {t("newestThreads")}
          </Link>
        ) : null}
        {page.nextCursor ? (
          <Link
            href={`/mailboxes/${id}?${new URLSearchParams({
              ...(folder === "sent" && { folder }),
              cursor: page.nextCursor,
            })}`}
            className="hover:underline"
          >
            {t("olderThreads")}
          </Link>
        ) : null}
      </nav>
    </>
  );
}

function ThreadList({
  mailboxId,
  threads,
  folder,
  t,
  format,
}: {
  mailboxId: string;
  threads: MailboxThreadSummary[];
  folder: "inbox" | "sent";
  t: Awaited<ReturnType<typeof getTranslations<"App.Mailboxes">>>;
  format: Awaited<ReturnType<typeof getFormatter>>;
}) {
  return (
    <ul className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
      {threads.map((thread) => (
        <li key={thread.id} className={HOLDER_ITEM_CLASS}>
          <Link
            href={`/mailboxes/${mailboxId}/threads/${encodeURIComponent(thread.id)}`}
            className={cn(
              HOLDER_ITEM_HOVER_CLASS,
              "flex flex-col gap-1 rounded-lg p-4",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              {thread.unread ? (
                <span className="sr-only">{t("unread")}, </span>
              ) : null}
              {/* <bdi>: a right-to-left override in mail cannot reorder what follows. */}
              <bdi
                className={cn(
                  "min-w-0 truncate text-sm",
                  thread.unread && "font-semibold",
                )}
              >
                {folder === "sent"
                  ? t("toRecipient", { recipient: thread.to.join(", ") })
                  : thread.from}
              </bdi>
              {/* The only sender signal: nothing marks a sender as trusted. */}
              {thread.caution ? (
                <Badge variant="outline">{t("caution")}</Badge>
              ) : null}
              <time
                dateTime={thread.receivedAt}
                className="text-muted-foreground ms-auto shrink-0 text-xs"
              >
                {format.dateTime(new Date(thread.receivedAt), "dateTimeMedium")}
              </time>
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <bdi
                className={cn(
                  "min-w-0 truncate",
                  thread.unread && "font-semibold",
                )}
              >
                {thread.subject || t("noSubject")}
              </bdi>
              <span className="text-muted-foreground shrink-0 text-xs">
                {t("emailCount", { count: thread.emailCount })}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
