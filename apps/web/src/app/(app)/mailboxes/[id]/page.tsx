import type { MailboxThreadSummary } from "@sokosumi/core-client";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { mailDateLabel } from "../mail-date-label";
import { RefreshOnNewMail } from "../refresh-on-new-mail.client";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

interface MailboxPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}

export default async function MailboxPage({
  params,
  searchParams,
}: MailboxPageProps) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const [{ id }, { cursor: rawCursor }] = await Promise.all([
    params,
    searchParams,
  ]);
  const cursor = typeof rawCursor === "string" ? rawCursor : undefined;
  const [list, page, t, format] = await Promise.all([
    mailboxService.list(),
    mailboxService.threads(id, cursor),
    getTranslations("App.Mailboxes"),
    getFormatter(),
  ]);
  // Gate closed or not a Mailbox caller here: the feature does not exist.
  if (!list) notFound();
  const mailbox = list.mailboxes.find((candidate) => candidate.id === id);
  // Gone, another Workspace's or off the roster: drop it (spec, UI).
  if (!mailbox || !page) redirect("/mailboxes");

  return (
    <>
      <RefreshOnNewMail mailboxId={id} />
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
      {page.threads.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("threadsEmpty")}</p>
      ) : (
        <ThreadList
          mailboxId={id}
          threads={page.threads}
          t={t}
          format={format}
        />
      )}
      <nav aria-label={t("pagination")} className="flex gap-4 text-sm">
        {cursor ? (
          <Link href={`/mailboxes/${id}`} className="hover:underline">
            {t("newestThreads")}
          </Link>
        ) : null}
        {page.nextCursor ? (
          <Link
            href={`/mailboxes/${id}?cursor=${encodeURIComponent(page.nextCursor)}`}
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
  t,
  format,
}: {
  mailboxId: string;
  threads: MailboxThreadSummary[];
  t: Awaited<ReturnType<typeof getTranslations<"App.Mailboxes">>>;
  format: Awaited<ReturnType<typeof getFormatter>>;
}) {
  const now = new Date();
  return (
    <ul className={cn(HOLDER_CLASS, "@container flex flex-col gap-1")}>
      {threads.map((thread) => {
        const receivedAt = new Date(thread.receivedAt);
        return (
          <li key={thread.id} className={HOLDER_ITEM_CLASS}>
            {/* Narrow: sender and date, subject and count, caution. Wide: one line. */}
            <Link
              href={`/mailboxes/${mailboxId}/threads/${encodeURIComponent(thread.id)}`}
              className={cn(
                HOLDER_ITEM_HOVER_CLASS,
                "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2.5 text-sm @3xl:flex",
                thread.unread && "font-semibold",
              )}
            >
              {thread.unread ? (
                <span className="sr-only">{t("unread")}, </span>
              ) : null}
              <span
                aria-hidden
                className={cn(
                  "col-start-1 row-start-1 size-2 shrink-0 rounded-full",
                  thread.unread && "bg-foreground",
                )}
              />
              {/* <bdi>: a right-to-left override in mail cannot reorder what follows. */}
              <bdi
                title={thread.from}
                className="col-start-2 row-start-1 truncate @3xl:w-72 @3xl:shrink-0"
              >
                {thread.from}
              </bdi>
              <bdi className="col-start-2 row-start-2 min-w-0 truncate @3xl:flex-1">
                {thread.subject || t("noSubject")}
              </bdi>
              {/* The only sender signal: nothing marks a sender as trusted. */}
              {thread.caution ? (
                <Badge
                  variant="outline"
                  className="col-span-2 col-start-2 row-start-3 max-w-full shrink whitespace-normal"
                >
                  {t("caution")}
                </Badge>
              ) : null}
              {thread.emailCount > 1 ? (
                <span className="text-muted-foreground col-start-3 row-start-2 shrink-0 text-xs font-normal">
                  {t("emailCount", { count: thread.emailCount })}
                </span>
              ) : null}
              <time
                dateTime={thread.receivedAt}
                title={format.dateTime(receivedAt, "dateTimeMedium")}
                className="text-muted-foreground col-start-3 row-start-1 shrink-0 text-end text-xs font-normal @3xl:w-20"
              >
                {mailDateLabel(format, receivedAt, now)}
              </time>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
