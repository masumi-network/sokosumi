import type { MailboxThread } from "@sokosumi/core-client";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { Fragment } from "react";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/utils/format-bytes";
import { RefreshOnNewMail } from "../../../refresh-on-new-mail.client";
import { MailboxEmailBody } from "./mailbox-email-body.client";
import { MailboxReply } from "./mailbox-reply.client";
import { MarkThreadRead } from "./mark-thread-read.client";
import { MessageTeammate } from "./message-teammate.client";
import { splitQuotedText } from "./quoted-text";
import { OpenAtEmail, ThreadEmail } from "./thread-email.client";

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

/** Enough of a folded email for one line. */
const PREVIEW_CHARS = 200;

/** Addresses as the sender wrote them, each kept apart from what follows. */
function Addresses({ addresses }: { addresses: readonly string[] }) {
  return addresses.map((address, index) => (
    // An address may be listed twice, and the list never reorders.
    <span key={`${index}-${address}`}>
      {index > 0 ? ", " : null}
      <bdi>{address}</bdi>
    </span>
  ));
}

/** Who of us wrote it, as Core recorded it; nothing is guessed from the text. */
function Author({
  email: { sentByName, sentByUserId },
  unknown,
}: {
  email: Pick<MailboxThread["emails"][number], "sentByName" | "sentByUserId">;
  unknown: string;
}) {
  if (!sentByName)
    return <span className="text-muted-foreground">{unknown}</span>;
  return sentByUserId ? (
    <MessageTeammate userId={sentByUserId} name={sentByName} />
  ) : (
    <bdi className="min-w-0 font-medium [overflow-wrap:anywhere]">
      {sentByName}
    </bdi>
  );
}

/**
 * One page of a thread, oldest first, as plain text; the formatted version is
 * one click away. It opens at the first unread email, else at the last. Only
 * mail Core calls seen starts folded, and never the last one.
 */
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
  const mailbox = list?.mailboxes.find((candidate) => candidate.id === id);
  // One reply per thread, to the newest email that takes one.
  const replyable =
    mailbox?.access === "reply" && !thread.nextCursor
      ? thread.emails.findLast(
          (email) =>
            email.direction === "inbound" &&
            !email.guard &&
            // Two reply addresses are ambiguous: Core refuses them (spec T11).
            email.replyTo.length <= 1,
        )
      : undefined;
  const lastIndex = thread.emails.length - 1;
  const firstUnread = thread.emails.findIndex((email) => email.unread);
  const startIndex = firstUnread === -1 ? lastIndex : firstUnread;
  // The first email needs no jump: the page starts there.
  const start = startIndex > 0 ? thread.emails[startIndex] : undefined;

  return (
    <>
      <RefreshOnNewMail mailboxId={id} />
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
        {thread.emails.map((email, index) => {
          const replyTo = email.replyTo.filter(
            (address) => address !== email.from,
          );
          const isOurs = email.direction === "outbound";
          const { text, quoted } = splitQuotedText(
            email.text,
            thread.emails.slice(0, index).map((earlier) => earlier.text),
          );
          const plainText = text ? (
            <div className="flex min-w-0 flex-col items-start gap-2 text-sm">
              <p
                dir="auto"
                className="w-full whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {text}
              </p>
              {quoted ? (
                <details className="group/quote w-full min-w-0">
                  <summary className="text-muted-foreground focus-visible:ring-ring w-fit cursor-pointer rounded py-2 md:py-1 outline-none hover:underline focus-visible:ring-2">
                    <span className="group-open/quote:hidden">
                      {t("showQuoted")}
                    </span>
                    <span className="hidden group-open/quote:inline">
                      {t("hideQuoted")}
                    </span>
                  </summary>
                  <p
                    dir="auto"
                    className="text-muted-foreground mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]"
                  >
                    {quoted}
                  </p>
                </details>
              ) : null}
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">{t("noText")}</p>
          );
          return (
            <ThreadEmail
              key={email.id}
              emailId={email.id}
              isOurs={isOurs}
              sideLabel={t(isOurs ? "sentByUs" : "received")}
              author={
                isOurs ? (
                  <Author email={email} unknown={t("authorUnknown")} />
                ) : null
              }
              isInitiallyOpen={!email.seen || index === lastIndex}
              preview={
                text.slice(0, PREVIEW_CHARS).toWellFormed() || t("noText")
              }
              header={
                <>
                  <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    {/* As the sender wrote it: nothing here vouches for it. */}
                    <span className="min-w-0 flex-1 basis-48 font-medium break-all">
                      <span className="sr-only">{t("from")} </span>
                      <bdi>{email.from}</bdi>
                    </span>
                    <time
                      dateTime={email.receivedAt}
                      className="text-muted-foreground shrink-0 text-xs"
                    >
                      {format.dateTime(
                        new Date(email.receivedAt),
                        "dateTimeMedium",
                      )}
                    </time>
                  </span>
                  {replyTo.length > 0 ? (
                    <span className="break-all">
                      <span className="text-muted-foreground">
                        {t("replyTo")}
                      </span>{" "}
                      <Addresses addresses={replyTo} />
                    </span>
                  ) : null}
                </>
              }
            >
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                {(["to", "cc"] as const).map((field) =>
                  email[field].length > 0 ? (
                    <Fragment key={field}>
                      <dt className="text-muted-foreground">{t(field)}</dt>
                      <dd className="min-w-0 break-all">
                        <Addresses addresses={email[field]} />
                      </dd>
                    </Fragment>
                  ) : null,
                )}
              </dl>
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
            </ThreadEmail>
          );
        })}
        {/* Mounted without an email too: a refresh that adds a page must not drop a draft. */}
        {mailbox ? (
          <MailboxReply
            mailboxAddress={mailbox.address}
            email={
              replyable
                ? {
                    mailboxId: id,
                    threadId,
                    emailId: replyable.id,
                    addressed: [...replyable.to, ...replyable.cc],
                  }
                : null
            }
            listedEmailIds={thread.emails.map((email) => email.id)}
          />
        ) : null}
      </ol>
      <OpenAtEmail
        key={`${threadId}-${cursor ?? ""}`}
        emailId={start?.id ?? null}
      />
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
