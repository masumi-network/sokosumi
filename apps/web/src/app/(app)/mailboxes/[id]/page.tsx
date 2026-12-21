import type { MailboxThreadSummary } from "@sokosumi/core-client";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { SenderCheckBadge } from "../sender-check-badge";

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
  const mailbox = list?.mailboxes.find((candidate) => candidate.id === id);
  // Gone, another Workspace's or off the roster: drop it (spec, UI).
  if (!mailbox || !page) redirect("/mailboxes");

  const people = page.threads.filter((thread) => !thread.automated);
  const automated = page.threads.filter((thread) => thread.automated);

  return (
    <>
      <div className="flex flex-col gap-1">
        <Link
          href="/mailboxes"
          className="text-muted-foreground w-fit text-sm hover:underline"
        >
          {t("backToMailboxes")}
        </Link>
        <h1 className="text-2xl font-light tracking-tight">
          {mailbox.displayName}
        </h1>
        <p className="text-muted-foreground text-sm">{mailbox.address}</p>
      </div>
      {page.threads.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("threadsEmpty")}</p>
      ) : (
        <>
          {people.length > 0 ? (
            <ThreadList mailboxId={id} threads={people} t={t} format={format} />
          ) : null}
          {automated.length > 0 ? (
            <details className="flex flex-col gap-2">
              <summary className="text-muted-foreground cursor-pointer text-sm">
                {t("automated", { count: automated.length })}
              </summary>
              <ThreadList
                mailboxId={id}
                threads={automated}
                t={t}
                format={format}
              />
            </details>
          ) : null}
        </>
      )}
      <nav className="flex gap-4 text-sm">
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
              <span className="min-w-0 truncate text-sm">{thread.from}</span>
              <SenderCheckBadge
                check={thread.senderCheck}
                label={t(`senderCheck.${thread.senderCheck}`)}
              />
              <time
                dateTime={thread.receivedAt}
                className="text-muted-foreground ms-auto shrink-0 text-xs"
              >
                {format.dateTime(new Date(thread.receivedAt), "dateTimeMedium")}
              </time>
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate font-medium">
                {thread.subject || t("noSubject")}
              </span>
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
