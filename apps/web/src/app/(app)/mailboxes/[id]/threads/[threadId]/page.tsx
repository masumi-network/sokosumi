import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/utils/format-bytes";
import { MailboxEmailBody } from "./mailbox-email-body.client";
import { MailboxReply } from "./mailbox-reply.client";
import { MarkThreadRead } from "./mark-thread-read.client";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

interface MailboxThreadPageProps {
  params: Promise<{ id: string; threadId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}

/** One page of a thread, oldest first, as plain text; the formatted version is one click away. */
export default async function MailboxThreadPage({
  params,
  searchParams,
}: MailboxThreadPageProps) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const [{ id, threadId }, { cursor: rawCursor }] = await Promise.all([
    params,
    searchParams,
  ]);
  const cursor = typeof rawCursor === "string" ? rawCursor : undefined;
  const threadHref = `/mailboxes/${id}/threads/${encodeURIComponent(threadId)}`;
  const [thread, list, t, format] = await Promise.all([
    mailboxService.thread(id, threadId, cursor),
    mailboxService.list(),
    getTranslations("App.Mailboxes"),
    getFormatter(),
  ]);
  if (!thread) {
    // Gate closed: the feature does not exist, so no hop through the list.
    if (!(await mailboxService.isEnabled())) notFound();
    // Gone, another Workspace's or off the roster: drop it (spec, UI).
    redirect("/mailboxes");
  }

  // Core decides again on every reply; this only hides what it would refuse.
  const canReply = list?.mailboxes.some(
    (mailbox) => mailbox.id === id && mailbox.access === "reply",
  );

  return (
    <>
      {thread.unreadThrough ? (
        <MarkThreadRead
          mailboxId={id}
          threadId={threadId}
          through={thread.unreadThrough.toISOString()}
        />
      ) : null}
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          href={`/mailboxes/${id}`}
          className="text-muted-foreground w-fit text-sm hover:underline"
        >
          {t("backToThreads")}
        </Link>
        {/* Mail text sits in <bdi> or dir="auto": a right-to-left override in it cannot reorder what follows. */}
        <h1 className="text-2xl font-light tracking-tight [overflow-wrap:anywhere]">
          <bdi>{thread.emails[0]?.subject || t("noSubject")}</bdi>
        </h1>
      </div>
      <ol className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {thread.emails.map((email) => {
          const replyTo = email.replyTo.filter(
            (address) => address !== email.from,
          );
          const plainText = email.text ? (
            <p
              dir="auto"
              className="min-w-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {email.text}
            </p>
          ) : (
            <p className="text-muted-foreground text-sm">{t("noText")}</p>
          );
          return (
            <li
              key={email.id}
              className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-3 p-4")}
            >
              <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">{t("from")}</dt>
                {/* As the sender wrote it: nothing here vouches for it. */}
                <dd className="min-w-0 break-all">
                  <bdi>{email.from}</bdi>
                </dd>
                {replyTo.length > 0 ? (
                  <>
                    <dt className="text-muted-foreground">{t("replyTo")}</dt>
                    <dd className="min-w-0 break-all">
                      {replyTo.map((address, index) => (
                        <span key={address}>
                          {index > 0 ? ", " : null}
                          <bdi>{address}</bdi>
                        </span>
                      ))}
                    </dd>
                  </>
                ) : null}
                <dt className="text-muted-foreground">{t("received")}</dt>
                <dd>
                  <time dateTime={email.receivedAt}>
                    {format.dateTime(
                      new Date(email.receivedAt),
                      "dateTimeMedium",
                    )}
                  </time>
                </dd>
                {email.sentByName ? (
                  <dd className="text-muted-foreground col-span-2">
                    <bdi>{t("sentBy", { name: email.sentByName })}</bdi>
                  </dd>
                ) : null}
              </dl>
              {email.deliveryProblem ? (
                <p className="text-destructive text-sm">
                  {t(`DeliveryProblem.${email.deliveryProblem}`)}
                </p>
              ) : null}
              {email.hasHtml ? (
                <MailboxEmailBody
                  mailboxId={id}
                  threadId={threadId}
                  emailId={email.id}
                >
                  {plainText}
                </MailboxEmailBody>
              ) : (
                plainText
              )}
              {email.truncated ? (
                <p className="text-muted-foreground text-sm">
                  {t("truncated")}
                </p>
              ) : null}
              {/* A Core deployed before this page sends no attachments. */}
              {email.attachments?.length ? (
                <ul
                  aria-label={t("attachments")}
                  className="flex flex-col gap-1 text-sm"
                >
                  {email.attachments.map((file) => (
                    <li key={file.id} className="min-w-0 break-all">
                      <a
                        href={`/api/mailboxes/${id}/threads/${encodeURIComponent(threadId)}/emails/${encodeURIComponent(email.id)}/attachments/${encodeURIComponent(file.id)}`}
                        download
                        className="underline underline-offset-4"
                      >
                        <bdi>{file.filename}</bdi>
                      </a>{" "}
                      <span className="text-muted-foreground">
                        {formatBytes(file.size)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {email.attachmentsLeftOut?.length ? (
                <p className="text-muted-foreground text-sm break-all">
                  {t("attachmentsLeftOut")}{" "}
                  {email.attachmentsLeftOut.map((name, index) => (
                    // Two files may share a name, and the list never reorders.
                    <span key={`${index}-${name}`}>
                      {index > 0 ? ", " : null}
                      <bdi>{name}</bdi>
                    </span>
                  ))}
                </p>
              ) : null}
              {canReply && email.direction === "inbound" && !email.guard ? (
                <MailboxReply
                  mailboxId={id}
                  threadId={threadId}
                  emailId={email.id}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      {/* A Core deployed before this page sends none. */}
      {thread.unlisted?.map((reply) => (
        <p
          key={reply.id}
          role="status"
          className="text-muted-foreground text-sm [overflow-wrap:anywhere]"
        >
          <bdi>
            {t(reply.confirmed ? "replyUnlisted" : "replyUnconfirmed", {
              name: reply.sentByName,
              time: format.dateTime(new Date(reply.sentAt), "dateTimeMedium"),
            })}
          </bdi>
        </p>
      ))}
      <nav aria-label={t("emailPagination")} className="flex gap-4 text-sm">
        {cursor ? (
          <Link href={threadHref} className="hover:underline">
            {t("firstEmails")}
          </Link>
        ) : null}
        {thread.nextCursor ? (
          <Link
            href={`${threadHref}?cursor=${encodeURIComponent(thread.nextCursor)}`}
            className="hover:underline"
          >
            {t("newerEmails")}
          </Link>
        ) : null}
      </nav>
    </>
  );
}
