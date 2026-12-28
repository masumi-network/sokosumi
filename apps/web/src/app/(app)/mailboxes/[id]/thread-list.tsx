import type {
  MailboxDraftSummary,
  MailboxThreadSummary,
} from "@sokosumi/core-client";
import { Mail } from "lucide-react";
import Link from "next/link";
import { notFound, redirect, unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { PageEmpty } from "@/components/common/page-empty";
import { PageHeader } from "@/components/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { SEGMENTED_TAB_TRIGGER_CLASS_NAME } from "@/components/ui/tabs-classes";
import { mailboxService } from "@/lib/services/mailbox.service";
import { cn } from "@/lib/utils";
import { mailboxNames } from "@/lib/utils/mailbox-names";
import { mailDateLabel } from "../mail-date-label";
import { ComposePause } from "./compose-pause";
import { ListErrorBoundary } from "./list-error";
import {
  type ListView,
  listHref,
  listQuery,
  MAILBOX_FOLDERS,
} from "./list-query";
import { MailboxFolders } from "./mailbox-folders.client";
import { MailboxSearchForm } from "./mailbox-search-form.client";
import { NewMailAlerts } from "./new-mail-alerts.client";
import { ThreadLink } from "./thread-link.client";
import { ViewTabs } from "./view-tabs.client";

const VIEW_LABEL = {
  open: "inbox",
  mine: "mine",
  done: "done",
  sent: "sent",
  drafts: "drafts",
  archive: "archive",
  spam: "spam",
  trash: "trash",
} as const satisfies Record<ListView, string>;

const EMPTY_LABEL = {
  open: "threadsEmpty",
  mine: "mineEmpty",
  done: "doneEmpty",
  sent: "sentEmpty",
  drafts: "draftsEmpty",
  archive: "archiveEmpty",
  spam: "spamEmpty",
  trash: "trashEmpty",
} as const satisfies Record<ListView, string>;

/** A Mailbox's name, its tabs and folders, and one page of its threads, or of a search in all of them. */
export async function ThreadList({
  mailboxId: id,
  view,
  cursor,
  search,
  beside = false,
}: {
  mailboxId: string;
  view: ListView;
  cursor?: string;
  search?: string;
  /** Beside another page, which decides where a caller without access goes. */
  beside?: boolean;
}) {
  // Request time first: Core reads carry a fresh request id.
  await connection();
  const showsDrafts = view === "drafts" && !search;
  // Thrown again below the header, so a failed read keeps the tabs and search.
  let failure: { error: unknown } | undefined;
  const failed = (error: unknown) => {
    unstable_rethrow(error);
    failure = { error };
    return null;
  };
  const [list, found, draftList, t, tSearch, format] = await Promise.all([
    mailboxService.list(),
    search
      ? mailboxService.search(id, search, cursor).catch(failed)
      : view === "drafts"
        ? null
        : mailboxService.threads(id, view, cursor).catch(failed),
    showsDrafts ? mailboxService.drafts(id).catch(failed) : null,
    getTranslations("App.Mailboxes"),
    getTranslations("App.PageSearch"),
    getFormatter(),
  ]);
  const refused = found === "refused";
  const page = draftList
    ? { threads: [], nextCursor: null, inboxDeleted: draftList.inboxDeleted }
    : refused || failure
      ? { threads: [], nextCursor: null }
      : found;
  const mailbox = list?.mailboxes.find((candidate) => candidate.id === id);
  if (beside && (!mailbox || !page)) return null;
  // Gate closed or not a Mailbox caller here: the feature does not exist.
  if (!list) notFound();
  // Gone, another Workspace's or off the roster: drop it (spec, UI).
  if (!mailbox || !page) redirect("/mailboxes");

  const names = mailboxNames(mailbox);
  const views: ListView[] = [
    "open",
    ...(mailbox.access === "reply" ? (["mine"] as const) : []),
    "done",
    ...(mailbox.canCompose ? (["sent", "drafts"] as const) : []),
  ];

  // A search covers the whole Mailbox, so no tab is the current one.
  const isShown = (option: ListView) => !search && option === view;
  const empty = refused
    ? {
        kind: "none" as const,
        title: tSearch("noMatches"),
        description: t("searchRefused"),
      }
    : search
      ? {
          kind: "none" as const,
          title: t("searchEmpty"),
          description: page.nextCursor
            ? t("viewShort")
            : tSearch("noMatchesDescription", { query: search }),
        }
      : {
          kind: "first" as const,
          icon: Mail,
          title: t(EMPTY_LABEL[view]),
          description: page.nextCursor
            ? t("viewShort")
            : t(`emptyHint.${view}`),
        };

  return (
    <>
      {/* From md the sidebar lists every Mailbox, with its address. */}
      <div className="flex min-w-0 flex-col gap-1">
        <div className="text-muted-foreground flex flex-wrap items-baseline justify-between gap-x-4 text-sm md:hidden">
          <Link href="/mailboxes" className="hover:underline">
            {t("backToMailboxes")}
          </Link>
          {names.detail ? (
            <bdi className="min-w-0 [overflow-wrap:anywhere]">
              {names.detail}
            </bdi>
          ) : null}
        </div>
        <PageHeader
          className="pb-0"
          title={
            <bdi title={names.detail ? mailbox.address : names.name}>
              {names.name}
            </bdi>
          }
          actions={
            /* Also while paused: a page kept open would hide it for too long. */
            mailbox.canCompose && !page.inboxDeleted ? (
              <Button asChild size="sm">
                <Link href={`/mailboxes/${id}/new`}>{t("newEmail")}</Link>
              </Button>
            ) : null
          }
          search={
            page.inboxDeleted ? null : (
              <MailboxSearchForm
                mailboxId={id}
                search={search}
                label={t("search")}
              />
            )
          }
          menu={
            /* A Core deployed before this page sends none. */
            mailbox.access && mailbox.newMailAlerts !== undefined ? (
              <NewMailAlerts mailboxId={id} enabled={mailbox.newMailAlerts} />
            ) : null
          }
          tabs={
            page.inboxDeleted ? null : (
              <nav
                aria-label={t("views")}
                className="flex min-w-0 items-center gap-1"
              >
                <ViewTabs shown={search ? null : view}>
                  {views.map((option) => (
                    <Link
                      key={option}
                      href={listHref(id, listQuery(option))}
                      aria-current={isShown(option) ? "page" : undefined}
                      data-state={isShown(option) ? "active" : "inactive"}
                      className={cn(
                        SEGMENTED_TAB_TRIGGER_CLASS_NAME,
                        "focus-visible:ring-ring flex h-full flex-1 items-center justify-center px-2 py-0 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset",
                      )}
                    >
                      {t(VIEW_LABEL[option])}
                    </Link>
                  ))}
                </ViewTabs>
                <MailboxFolders
                  label={t("folders")}
                  folders={MAILBOX_FOLDERS.map((folder) => ({
                    label: t(VIEW_LABEL[folder]),
                    href: listHref(id, listQuery(folder)),
                    isShown: isShown(folder),
                  }))}
                />
              </nav>
            )
          }
        />
      </div>
      {mailbox.composePause && !page.inboxDeleted ? (
        <ComposePause pause={mailbox.composePause} />
      ) : null}
      {failure ? (
        // Keyed: another tab or search is another read, on the same path.
        <ListErrorBoundary key={listQuery(view, cursor, search)}>
          <Rethrow error={failure.error} />
        </ListErrorBoundary>
      ) : page.inboxDeleted ? (
        <Alert role="status">
          <AlertTitle>{t("inboxDeleted")}</AlertTitle>
          <AlertDescription>{t("inboxDeletedHint")}</AlertDescription>
        </Alert>
      ) : draftList && draftList.drafts.length > 0 ? (
        <>
          <DraftRows
            mailboxId={id}
            drafts={draftList.drafts}
            t={t}
            format={format}
          />
          {draftList.hasMore ? (
            <p className="text-muted-foreground text-sm">{t("draftsMore")}</p>
          ) : null}
        </>
      ) : page.threads.length === 0 ? (
        <PageEmpty {...empty} />
      ) : (
        <ThreadRows
          mailboxId={id}
          threads={page.threads}
          view={view}
          query={listQuery(view, cursor, search)}
          t={t}
          format={format}
        />
      )}
      <nav aria-label={t("pagination")} className="flex gap-4 text-sm">
        {cursor ? (
          <Link
            href={listHref(id, listQuery(view, undefined, search))}
            className="hover:underline"
          >
            {t("newestThreads")}
          </Link>
        ) : null}
        {page.nextCursor ? (
          <Link
            href={listHref(id, listQuery(view, page.nextCursor, search))}
            className="hover:underline"
          >
            {t("olderThreads")}
          </Link>
        ) : null}
      </nav>
    </>
  );
}

function Rethrow({ error }: { error: unknown }): never {
  throw error;
}

const ROW_CLASS = cn(
  HOLDER_ITEM_HOVER_CLASS,
  "grid items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2.5 text-sm",
);

type Translate = Awaited<ReturnType<typeof getTranslations<"App.Mailboxes">>>;

/** Who writes a draft, as a row says it. */
function RowDraft({
  draft,
  t,
}: {
  draft: Pick<MailboxDraftSummary, "editor">;
  t: Translate;
}) {
  return (
    <span className="text-muted-foreground min-w-0 truncate text-xs font-normal">
      {t("Draft.label")}
      {draft.editor ? (
        <>
          {" · "}
          <bdi>{draft.editor.name}</bdi>
        </>
      ) : null}
    </span>
  );
}

/** Saved drafts, the newest first: a reply opens in its thread. */
function DraftRows({
  mailboxId,
  drafts,
  t,
  format,
}: {
  mailboxId: string;
  drafts: MailboxDraftSummary[];
  t: Translate;
  format: Awaited<ReturnType<typeof getFormatter>>;
}) {
  const now = new Date();
  return (
    <ul className={cn(HOLDER_CLASS, "flex flex-col gap-1")}>
      {drafts.map((draft) => {
        const savedAt = new Date(draft.savedAt);
        const party =
          draft.to.length > 0
            ? t("toRecipient", { recipient: draft.to.join(", ") })
            : t("Draft.noRecipient");
        const className = cn(
          ROW_CLASS,
          "grid-cols-[minmax(0,1fr)_auto] aria-[current=page]:bg-accent",
        );
        const row = (
          <>
            <bdi title={party} className="truncate">
              {party}
            </bdi>
            <time
              dateTime={savedAt.toISOString()}
              title={format.dateTime(savedAt, "dateTimeMedium")}
              className="text-muted-foreground shrink-0 text-end text-xs"
            >
              {mailDateLabel(format, savedAt, now)}
            </time>
            <bdi className="col-span-2 truncate">
              {draft.subject || t("noSubject")}
            </bdi>
            {draft.snippet ? (
              <bdi className="text-muted-foreground col-span-2 truncate">
                {draft.snippet}
              </bdi>
            ) : null}
            <RowDraft draft={draft} t={t} />
          </>
        );
        return (
          <li key={draft.id} className={HOLDER_ITEM_CLASS}>
            {draft.threadId ? (
              <ThreadLink
                href={`/mailboxes/${mailboxId}/threads/${encodeURIComponent(draft.threadId)}`}
                list={listQuery("drafts")}
                className={className}
              >
                {row}
              </ThreadLink>
            ) : (
              <Link
                href={`/mailboxes/${mailboxId}/new?draft=${draft.id}`}
                className={className}
              >
                {row}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ThreadRows({
  mailboxId,
  threads,
  view,
  query,
  t,
  format,
}: {
  mailboxId: string;
  threads: MailboxThreadSummary[];
  view: ListView;
  query: string;
  t: Translate;
  format: Awaited<ReturnType<typeof getFormatter>>;
}) {
  const now = new Date();
  // The Done tab holds nothing else.
  const showsDone = (thread: MailboxThreadSummary) =>
    thread.done && view !== "done";
  return (
    <ul className={cn(HOLDER_CLASS, "flex flex-col gap-1")}>
      {threads.map((thread) => {
        const receivedAt = new Date(thread.receivedAt);
        const party =
          view === "sent"
            ? t("toRecipient", { recipient: thread.to.join(", ") })
            : thread.from;
        return (
          <li key={thread.id} className={HOLDER_ITEM_CLASS}>
            {/* Sender and date, subject and count, then what else there is to know. */}
            <ThreadLink
              href={`/mailboxes/${mailboxId}/threads/${encodeURIComponent(thread.id)}`}
              list={query}
              className={cn(
                ROW_CLASS,
                "grid-cols-[auto_minmax(0,1fr)_auto] aria-[current=page]:bg-accent",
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
              <bdi title={party} className="col-start-2 row-start-1 truncate">
                {party}
              </bdi>
              <bdi className="col-start-2 row-start-2 min-w-0 truncate">
                {thread.subject || t("noSubject")}
              </bdi>
              {thread.caution ||
              thread.assignee ||
              thread.draft ||
              showsDone(thread) ? (
                <span className="col-span-2 col-start-2 row-start-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  {/* The only sender signal: nothing marks a sender as trusted. */}
                  {thread.caution ? (
                    <Badge
                      variant="outline"
                      className="max-w-full shrink whitespace-normal"
                    >
                      {t("caution")}
                    </Badge>
                  ) : null}
                  {showsDone(thread) ? (
                    <Badge variant="outline">{t("Thread.isDone")}</Badge>
                  ) : null}
                  {thread.assignee ? (
                    <bdi className="text-muted-foreground min-w-0 truncate text-xs font-normal">
                      {t("assignedTo", { name: thread.assignee.name })}
                    </bdi>
                  ) : null}
                  {/* A Core deployed before this page sends none. */}
                  {thread.draft ? (
                    <RowDraft draft={thread.draft} t={t} />
                  ) : null}
                </span>
              ) : null}
              {thread.emailCount > 1 ? (
                <span className="text-muted-foreground col-start-3 row-start-2 shrink-0 text-xs font-normal">
                  {t("emailCount", { count: thread.emailCount })}
                </span>
              ) : null}
              <time
                dateTime={thread.receivedAt}
                title={format.dateTime(receivedAt, "dateTimeMedium")}
                className="text-muted-foreground col-start-3 row-start-1 shrink-0 text-end text-xs font-normal"
              >
                {mailDateLabel(format, receivedAt, now)}
              </time>
            </ThreadLink>
          </li>
        );
      })}
    </ul>
  );
}
