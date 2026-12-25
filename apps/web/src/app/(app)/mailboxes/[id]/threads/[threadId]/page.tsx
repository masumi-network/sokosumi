import type { MailboxThread } from "@sokosumi/core-client";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { Fragment } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { mailboxService } from "@/lib/services/mailbox.service";
import { formatBytes } from "@/lib/utils/format-bytes";
import { mailboxNames } from "@/lib/utils/mailbox-names";
import { listHref } from "../../list-query";
import { DraftLabel } from "../../saved-draft.client";
import {
  EmailActionsProvider,
  EmailHeaderActions,
  ReplyBar,
} from "./email-actions.client";
import { elementId, emailCardClass, noteCardClass } from "./email-side";
import { DeleteNote, NoteForm } from "./internal-note.client";
import { MailboxEmailBody } from "./mailbox-email-body.client";
import { MailboxReply } from "./mailbox-reply.client";
import { MarkThreadRead } from "./mark-thread-read.client";
import { MessageTeammate } from "./message-teammate.client";
import { OpenAtEmail } from "./open-at-email.client";
import { splitQuotedText } from "./quoted-text";
import { ThreadMenu } from "./thread-menu.client";
import { ThreadState } from "./thread-state.client";

// Wait for the gate and the roster before rendering (ADR 0098).
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Mailboxes");
  return { title: t("title") };
}

interface MailboxThreadPageProps {
  params: Promise<{ id: string; threadId: string }>;
  searchParams: Promise<{
    cursor?: string | string[];
    /** The query of the list it was opened from. */
    list?: string | string[];
  }>;
}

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

/** `Ann <ann@example.com>` as name and address; otherwise neither. */
function senderParts(from: string) {
  const [, name, address] =
    /^\s*"?([^<>]*?)"?\s*<([^<>]+)>\s*$/.exec(from) ?? [];
  return name && address ? { name, address } : null;
}

function Sender({ from }: { from: string }) {
  const parts = senderParts(from);
  if (!parts) return <bdi className="font-medium">{from}</bdi>;
  const { name, address } = parts;
  return (
    <>
      <bdi className="font-medium">{name}</bdi>{" "}
      <bdi className="text-muted-foreground">{address}</bdi>
    </>
  );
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

/** Why an email of ours failed, and for whom when it went to several. */
function DeliveryProblem({
  email: { to, cc, bcc, deliveryProblem, failedRecipients = [] },
  t,
}: {
  email: MailboxThread["emails"][number];
  t: Awaited<ReturnType<typeof getTranslations<"App.Mailboxes">>>;
}) {
  if (!deliveryProblem) return null;
  // A Core deployed before this page sends neither Bcc nor who failed.
  if (to.length + cc.length + (bcc?.length ?? 0) <= 1)
    return (
      <p className="text-destructive text-sm">
        {t(`DeliveryProblem.${deliveryProblem}`)}
      </p>
    );
  const complained = failedRecipients.filter(
    ({ problem }) => problem === "complained",
  );
  const missed = failedRecipients.filter(
    ({ problem }) => problem !== "complained",
  );
  return (
    <div className="text-destructive text-sm break-all">
      {failedRecipients.length === 0 ? (
        <p>{t("DeliveryProblem.someone")}</p>
      ) : null}
      {missed.length > 0 ? (
        <p>
          {t("DeliveryProblem.missed")}{" "}
          <Addresses addresses={missed.map(({ address }) => address)} />
        </p>
      ) : null}
      {complained.length > 0 ? (
        <p>
          {t("DeliveryProblem.reportedBy")}{" "}
          <Addresses addresses={complained.map(({ address }) => address)} />
        </p>
      ) : null}
    </div>
  );
}

/**
 * One page of a thread, oldest first, as plain text; the formatted version is
 * one click away. It opens at the first unread email, else at the last.
 */
export default async function MailboxThreadPage({
  params,
  searchParams,
}: MailboxThreadPageProps) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const [{ id, threadId }, { cursor: rawCursor, list: rawList }] =
    await Promise.all([params, searchParams]);
  const cursor = typeof rawCursor === "string" ? rawCursor : undefined;
  const listQuery = typeof rawList === "string" ? rawList : "";
  const threadHref = (cursor?: string) => {
    const query = new URLSearchParams({
      ...(listQuery && { list: listQuery }),
      ...(cursor && { cursor }),
    });
    return `/mailboxes/${id}/threads/${encodeURIComponent(threadId)}${query.size > 0 ? `?${query}` : ""}`;
  };
  const [thread, list, assignees, t, format] = await Promise.all([
    mailboxService.thread(id, threadId, cursor),
    mailboxService.list(),
    mailboxService.assignees(id),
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
  const names = mailbox && mailboxNames(mailbox);
  const firstUnread = thread.emails.findIndex((email) => email.unread);
  const startIndex =
    firstUnread === -1 ? thread.emails.length - 1 : firstUnread;
  const subject = thread.emails[0]?.subject || t("noSubject");
  const received = thread.emails.filter(
    (email) => email.direction === "inbound",
  );
  // The reply bar at the end of the thread answers it, below any answer of
  // ours. An automatic email that came later takes no reply, so it is passed.
  const answered = thread.nextCursor
    ? undefined
    : (received.findLast((email) => !email.guard) ?? received.at(-1));
  // The first email needs no jump: the page starts there.
  const start = startIndex > 0 ? thread.emails[startIndex] : undefined;

  // Nothing is answered from there: it takes a move to the inbox first.
  const closedFolder =
    thread.folder === "spam" || thread.folder === "trash"
      ? thread.folder
      : null;
  const mayReply = mailbox?.access === "reply";

  /** What the reader may do with an email; Core decides again on each. */
  const actionsFor = (email: MailboxThread["emails"][number]) => {
    if (!mayReply || closedFolder || email.direction !== "inbound") return null;
    // A Core deployed before this page names no files.
    const forwardFiles = mailbox.canCompose ? email.forwardFiles : undefined;
    if (email.guard && !forwardFiles) return null;
    return {
      forwardFiles,
      buttons: {
        emailId: email.id,
        name: senderParts(email.from)?.name ?? email.from,
        canReply: !email.guard,
        canCopy: mailbox.canCompose,
        canForward: Boolean(forwardFiles),
      },
    };
  };
  const timeOf = (email: MailboxThread["emails"][number]) =>
    format.dateTime(new Date(email.receivedAt), "dateTimeMedium");
  // A Core deployed before this page sends no drafts.
  const drafts = thread.drafts ?? [];
  const draftFor = (email: MailboxThread["emails"][number]) =>
    drafts.find(({ emailId }) => emailId === email.id);
  /** The ones no form of this page opens. */
  const otherDrafts = drafts.filter(
    (draft) =>
      !thread.emails.some(
        (email) => email.id === draft.emailId && actionsFor(email),
      ),
  );
  const formsOf = (email: MailboxThread["emails"][number]) => {
    const actions = actionsFor(email);
    return mailbox && actions ? (
      <MailboxReply
        key={email.id}
        name={actions.buttons.name}
        time={timeOf(email)}
        isNewest={email.id === thread.emails.at(-1)?.id}
        forwardFiles={actions.forwardFiles}
        canCopy={mailbox.canCompose}
        mailboxAddress={mailbox.address}
        canAttach={mailbox.canAttach}
        email={{ mailboxId: id, threadId, emailId: email.id }}
        savedDraft={draftFor(email)}
        listedIds={[...thread.emails, ...(thread.unlisted ?? [])].map(
          ({ id }) => id,
        )}
      />
    ) : null;
  };
  const barActions = answered && actionsFor(answered);
  // A Core deployed before this page sends no notes and takes none.
  const canNote = mayReply && thread.notes !== undefined;
  /** The notes written before this email; at -1 those after the last one. */
  const notesBefore = (index: number) =>
    thread.notes
      ?.filter(
        ({ createdAt }) =>
          thread.emails.findIndex(
            ({ receivedAt }) => new Date(receivedAt) > createdAt,
          ) === index,
      )
      .map((note) => (
        <li key={note.id} className="min-w-0 scroll-mt-4">
          <div className={noteCardClass}>
            <div
              tabIndex={-1}
              className="focus-visible:ring-ring flex flex-wrap items-baseline gap-x-3 rounded text-sm outline-none focus-visible:ring-2 md:flex-nowrap"
            >
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
                <span className="font-medium">{t("Note.name")}</span>
                <bdi>{note.author?.name ?? t("Note.deletedAccount")}</bdi>
              </span>
              <time
                dateTime={note.createdAt.toISOString()}
                className="text-muted-foreground shrink-0 text-xs max-md:order-last max-md:basis-full"
              >
                {format.dateTime(note.createdAt, "dateTimeMedium")}
              </time>
              {canNote && note.mine ? (
                <DeleteNote
                  mailboxId={id}
                  threadId={threadId}
                  noteId={note.id}
                />
              ) : null}
            </div>
            <p
              dir="auto"
              className="max-w-prose text-sm whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {note.text}
            </p>
          </div>
        </li>
      )) ?? [];

  return (
    <>
      {thread.unreadThrough ? (
        <MarkThreadRead
          mailboxId={id}
          threadId={threadId}
          through={thread.unreadThrough.toISOString()}
        />
      ) : null}
      {/* Beside the list it stays in view, over the page's top padding. */}
      <div className="bg-background flex min-w-0 flex-col gap-3 @4xl/mail:sticky @4xl/mail:-top-4 @4xl/mail:z-10 @4xl/mail:-mt-4 @4xl/mail:pt-4 @4xl/mail:pb-2">
        <Link
          href={listHref(id, listQuery)}
          className="text-muted-foreground w-fit text-sm hover:underline @4xl/mail:hidden"
        >
          {t("backToThreads")}
        </Link>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
          {/* Mail text sits in <bdi> or dir="auto": a right-to-left override in it cannot reorder what follows. */}
          <h1
            title={subject}
            className="min-w-0 text-2xl font-light tracking-tight [overflow-wrap:anywhere] @4xl/mail:line-clamp-2"
          >
            <bdi>{subject}</bdi>
          </h1>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {/* A Core deployed before this page sends neither. */}
            {thread.done === undefined ? null : (
              <ThreadState
                mailboxId={id}
                threadId={threadId}
                assignee={thread.assignee}
                done={thread.done}
                doneThrough={thread.doneThrough}
                assignees={assignees}
              />
            )}
            {/* Nor these. */}
            {thread.canMarkUnread ||
            (mayReply && thread.folder !== undefined) ? (
              <ThreadMenu
                folder={mayReply ? thread.folder : undefined}
                canMarkUnread={thread.canMarkUnread}
                mailboxId={id}
                threadId={threadId}
                backHref={listHref(id, listQuery)}
              />
            ) : null}
          </div>
        </div>
      </div>
      {closedFolder ? (
        <Alert role="status">
          <AlertTitle>{t(`FolderNotice.${closedFolder}`)}</AlertTitle>
          <AlertDescription>
            {t(`FolderNotice.${closedFolder}Hint`)}
          </AlertDescription>
        </Alert>
      ) : null}
      <EmailActionsProvider>
        <ol className="group/thread flex flex-col gap-4 @4xl/mail:**:scroll-mt-32">
          {thread.emails.flatMap((email, index) => {
            const replyTo = email.replyTo.filter(
              (address) => address !== email.from,
            );
            const recipients = {
              to: email.to,
              cc: email.cc,
              // A Core deployed before this page sends none.
              bcc: email.bcc ?? [],
            };
            const actions = actionsFor(email);
            const isOurs = email.direction === "outbound";
            const { text, quoted, matched } = splitQuotedText(
              email.subject,
              email.text,
              thread.emails.slice(0, index).map((earlier) => earlier.text),
            );
            const plainText = text ? (
              <div className="flex min-w-0 flex-col items-start gap-2 text-sm">
                <p
                  dir="auto"
                  className="w-full max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]"
                >
                  {text}
                </p>
                {quoted ? (
                  <details className="w-full min-w-0">
                    <summary
                      aria-label={t("showQuoted")}
                      title={t("quotedText")}
                      className="text-muted-foreground border-border bg-background focus-visible:ring-ring w-fit cursor-pointer list-none rounded-md border px-3 py-2 leading-none tracking-widest outline-none focus-visible:ring-2 md:py-1 [&::-webkit-details-marker]:hidden"
                    >
                      •••
                    </summary>
                    <div className="border-border text-muted-foreground mt-2 flex flex-col gap-2 border-l-2 pl-3 text-xs">
                      {matched ? null : (
                        <p className="font-medium">{t("quotedUnchecked")}</p>
                      )}
                      <p
                        dir="auto"
                        className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]"
                      >
                        {quoted}
                      </p>
                    </div>
                  </details>
                ) : null}
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">{t("noText")}</p>
            );
            const card = (
              <li
                key={email.id}
                id={elementId(email.id)}
                className="min-w-0 scroll-mt-4"
              >
                <div className={emailCardClass(isOurs)}>
                  {/* Takes the focus when the thread opens here. */}
                  <div
                    tabIndex={-1}
                    className="focus-visible:ring-ring flex flex-col gap-1 rounded text-sm outline-none focus-visible:ring-2"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-3 md:flex-nowrap">
                      <span className="sr-only">
                        {t(isOurs ? "sentByUs" : "received")}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
                        {isOurs ? (
                          <>
                            <Author
                              email={email}
                              unknown={t("authorUnknown")}
                            />
                            <span className="text-muted-foreground">
                              {names ? (
                                <>
                                  <bdi>
                                    {t("asMailbox", { mailbox: names.name })}
                                  </bdi>
                                  {names.detail ? (
                                    <>
                                      {" · "}
                                      <bdi>{names.detail}</bdi>
                                    </>
                                  ) : null}
                                </>
                              ) : (
                                <bdi>{email.from}</bdi>
                              )}
                            </span>
                          </>
                        ) : (
                          // As the sender wrote it: nothing here vouches for it.
                          <span className="min-w-0">
                            <span className="sr-only">{t("from")} </span>
                            <Sender from={email.from} />
                          </span>
                        )}
                      </span>
                      {email.delivered ? (
                        <span className="text-muted-foreground shrink-0 text-xs">
                          {t("delivered")}
                        </span>
                      ) : null}
                      <time
                        dateTime={email.receivedAt}
                        className="text-muted-foreground shrink-0 text-xs max-md:order-last max-md:basis-full"
                      >
                        {timeOf(email)}
                      </time>
                      {actions ? (
                        <EmailHeaderActions {...actions.buttons} />
                      ) : null}
                    </div>
                    {replyTo.length > 0 ? (
                      <span className="break-all">
                        <span className="text-muted-foreground">
                          {t("replyTo")}
                        </span>{" "}
                        <Addresses addresses={replyTo} />
                      </span>
                    ) : null}
                  </div>
                  {Object.values(recipients).flat().length > 0 ? (
                    <details className="text-sm">
                      {/* Says how many are in Cc, so none goes unnoticed. */}
                      <summary className="text-muted-foreground focus-visible:ring-ring w-fit cursor-pointer rounded py-2 outline-hidden hover:underline focus-visible:ring-2 md:py-1">
                        {email.cc.length > 0
                          ? t(
                              // Core sends at most 50 and marks the email cut.
                              email.truncated && email.cc.length >= 50
                                ? "recipientsWithMoreCc"
                                : "recipientsWithCc",
                              { count: email.cc.length },
                            )
                          : t("recipients")}
                      </summary>
                      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                        {(["to", "cc", "bcc"] as const).map((field) =>
                          recipients[field].length > 0 ? (
                            <Fragment key={field}>
                              <dt className="text-muted-foreground">
                                {t(field)}
                              </dt>
                              <dd className="min-w-0 break-all">
                                <Addresses addresses={recipients[field]} />
                              </dd>
                            </Fragment>
                          ) : null,
                        )}
                      </dl>
                    </details>
                  ) : null}
                  <DeliveryProblem email={email} t={t} />
                  {email.hasHtml ? (
                    <MailboxEmailBody
                      mailboxId={id}
                      threadId={threadId}
                      emailId={email.id}
                      subject={email.subject}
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
                      {t(isOurs ? "attached" : "attachmentsLeftOut")}{" "}
                      {email.attachmentsLeftOut.map((name, index) => (
                        // Two files may share a name, and the list never reorders.
                        <span key={`${index}-${name}`}>
                          {index > 0 ? ", " : null}
                          <bdi>{name}</bdi>
                        </span>
                      ))}
                    </p>
                  ) : null}
                </div>
              </li>
            );
            return [...notesBefore(index), card];
          })}
          {notesBefore(-1)}
          {/* Always here, in the order of the emails: an open form never moves. */}
          {thread.emails.map(formsOf)}
          {canNote && !closedFolder ? (
            <NoteForm key={threadId} mailboxId={id} threadId={threadId} />
          ) : null}
          {/* A new note belongs on the last page, like an answer. */}
          {barActions || (canNote && !closedFolder && !thread.nextCursor) ? (
            <ReplyBar {...barActions?.buttons} canNote={canNote} />
          ) : null}
        </ol>
      </EmailActionsProvider>
      <OpenAtEmail
        key={`${threadId}-${cursor ?? ""}`}
        emailId={start?.id ?? null}
      />
      {otherDrafts.map((draft) => (
        <DraftLabel key={draft.id} draft={draft} />
      ))}
      {/* A Core deployed before this page sends none. */}
      {thread.unlisted?.map((reply) => (
        <p
          key={reply.id}
          role="status"
          className="text-muted-foreground text-sm [overflow-wrap:anywhere]"
        >
          <bdi>
            {t(reply.confirmed ? "replyUnlisted" : "replyUnconfirmed", {
              kind: reply.forward ? "forward" : "reply",
              name: reply.sentByName,
              time: format.dateTime(new Date(reply.sentAt), "dateTimeMedium"),
            })}
          </bdi>
        </p>
      ))}
      <nav aria-label={t("emailPagination")} className="flex gap-4 text-sm">
        {cursor ? (
          <Link href={threadHref()} className="hover:underline">
            {t("firstEmails")}
          </Link>
        ) : null}
        {thread.nextCursor ? (
          <Link
            href={threadHref(thread.nextCursor)}
            className="hover:underline"
          >
            {t("newerEmails")}
          </Link>
        ) : null}
      </nav>
    </>
  );
}
