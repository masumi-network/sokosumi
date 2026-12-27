"use client";

import {
  type NewsletterIssue,
  NewsletterIssueStatus,
  type PaginationMetadata,
} from "@sokosumi/core-client";
import { Mail, Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import {
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { PageEmpty } from "@/components/common/page-empty";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import { PageHeader } from "@/components/page-header";
import { PageSearchField } from "@/components/page-search-field";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Button } from "@/components/ui/button";
import { getEnvPublicConfig } from "@/config/env.public";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useScheduledTimeout } from "@/hooks/effects/use-scheduled-timeout";
import { cn } from "@/lib/utils";
import { previewSearchHits } from "@/lib/utils/page-search";
import { newsletterHref } from "../newsletter-tabs";
import { DraftIssueButton } from "./draft-issue-dialog";
import { IssueDeleteButton } from "./issue-delete-button";
import {
  IssueDeliveryOutcome,
  IssueStatusBadge,
  IssueWhen,
} from "./issue-delivery-status";
import { NewIssueDialog } from "./new-issue-dialog";
import { ISSUE_SEARCH_MAX_LENGTH, issueSearchParams } from "./search-params";

export function Issues({
  title,
  tabs,
  projectId,
  issues,
  pagination,
  activeSubscribers,
  readOnly = false,
}: {
  /** The page's heading. */
  title: string;
  tabs?: ReactNode;
  projectId: string;
  issues: NewsletterIssue[];
  pagination: PaginationMetadata;
  activeSubscribers: number;
  /** A CMO Project: CMO writes and sends its issues, so they are only read. */
  readOnly?: boolean;
}) {
  const t = useTranslations("App.Projects.Newsletter.Issues");
  const tSearch = useTranslations("App.PageSearch");
  const [dialogOpen, setDialogOpen] = useState(false);
  const newButton = useRef<HTMLButtonElement>(null);
  const [pending, startTransition] = useTransition();
  const [pendingPage, setPendingPage] = useState<"first" | "next" | null>(null);
  const [query, setQuery] = useQueryStates(issueSearchParams, {
    shallow: false,
    startTransition,
  });
  const commitSearch = useLatestRef((q: string) => {
    setPendingPage(null);
    void setQuery({ q, cursor: null });
  });
  const navKey = `${projectId}\0${query.q}\0${query.cursor ?? ""}`;
  const [prevNavKey, setPrevNavKey] = useState(navKey);
  const [searchValue, setSearchValue] = useState(query.q);
  if (prevNavKey !== navKey) {
    setPrevNavKey(navKey);
    setSearchValue(query.q);
  }
  // The search the shown rows answer: it moves only when the server sends rows.
  const [served, setServed] = useState({ issues, search: query.q });
  if (served.issues !== issues) setServed({ issues, search: query.q });
  const searchStale = searchValue.trim() !== served.search.trim();
  const searchLoading =
    searchValue.trim() !== query.q.trim() || (pending && pendingPage === null);
  const shownIssues = useMemo(
    () =>
      previewSearchHits(issues, searchValue, searchStale, (issue) => ({
        primary: [issue.subject],
      })),
    [issues, searchValue, searchStale],
  );
  const searchTimer = useScheduledTimeout(navKey);
  useEventListener("window", "popstate", () => {
    searchTimer.cancel();
    setSearchValue(query.q);
  });
  const searching = Boolean(searchValue.trim());
  const newIssue = readOnly ? null : (
    <>
      <DraftIssueButton projectId={projectId} />
      <Button
        ref={newButton}
        variant="primary"
        onClick={() => setDialogOpen(true)}
      >
        <Plus />
        {t("newIssue")}
      </Button>
    </>
  );
  // By what the server answered, so clearing a search does not flash it.
  const empty =
    !issues.length && !searching && !served.search.trim() && !query.cursor;
  const columns: ListColumn<"status" | "when">[] = [
    { id: "status", label: t("status"), className: "w-32 @xl/list:w-40" },
    {
      id: "when",
      label: t("when"),
      className: "hidden w-60 @3xl/list:table-cell",
    },
  ];
  return (
    <>
      <PageHeader
        title={title}
        tabs={tabs}
        actions={empty ? null : newIssue}
        search={
          empty ? null : (
            <PageSearchField
              inHeader
              value={searchValue}
              loading={searchLoading}
              placeholder={tSearch("issues")}
              maxLength={ISSUE_SEARCH_MAX_LENGTH}
              onValueChange={(q) => {
                setSearchValue(q);
                if (!q) {
                  searchTimer.cancel();
                  setPendingPage(null);
                  void setQuery({ q: "", cursor: null });
                  return;
                }
                searchTimer.schedule(
                  () => commitSearch.current(q),
                  getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
                );
              }}
            />
          )
        }
        filters={
          <Link
            className="text-muted-foreground inline-block py-1 text-sm underline underline-offset-4"
            href={newsletterHref("/newsletter/subscribers", projectId)}
          >
            {t("Readiness.audienceCount", { count: activeSubscribers })}
          </Link>
        }
      />
      <section aria-label={t("title")} className="min-w-0 space-y-4">
        {empty ? (
          <PageEmpty
            kind="first"
            icon={Mail}
            title={t("emptyTitle")}
            description={t("emptyDescription")}
            action={newIssue}
          />
        ) : !shownIssues.length && !searching && !served.search.trim() ? (
          // The last issue of a later page is gone: First page is below.
          <PageEmpty
            kind="none"
            title={t("emptyPageTitle")}
            description={t("emptyPageDescription")}
          />
        ) : !shownIssues.length ? (
          <PageEmpty
            kind="none"
            title={tSearch("noMatches")}
            description={tSearch("noMatchesDescription", {
              query: searchValue.trim() || served.search.trim(),
            })}
            action={
              <Button
                variant="outline"
                onClick={() => {
                  searchTimer.cancel();
                  setSearchValue("");
                  setPendingPage(null);
                  void setQuery({ q: "", cursor: null });
                }}
              >
                {tSearch("clear")}
              </Button>
            }
          />
        ) : (
          <div
            aria-busy={pending}
            className={cn(
              "relative min-w-0",
              searchResultsClass(searchLoading),
            )}
          >
            <SearchResultsLoadingBar loading={searchLoading} />
            <ListTable
              label={t("title")}
              title={t("subject")}
              columns={columns}
              actionsLabel={readOnly ? undefined : t("actions")}
              actionsClassName="w-12 @2xl/list:w-56"
            >
              {shownIssues.map((issue) => {
                const href = newsletterHref(
                  `/newsletter/issues/${encodeURIComponent(issue.id)}`,
                  projectId,
                );
                const nextAction =
                  issue.status === "NEEDS_APPROVAL" &&
                  issue.approvedAt &&
                  issue.approvedByUserId
                    ? "APPROVED"
                    : issue.status;
                const undelivered =
                  issue.status === "SENDING" ||
                  issue.status === "FAILED" ||
                  Boolean(issue.lastError);
                return (
                  <ListRow
                    key={issue.id}
                    columns={columns}
                    lead={<Mail className="text-muted-foreground size-4" />}
                    title={issue.subject}
                    href={href}
                    below={
                      <>
                        <div className="ps-7.5 pb-2 @3xl/list:hidden">
                          <IssueWhen issue={issue} />
                        </div>
                        {undelivered ? (
                          <div className="relative z-10 pb-3 ps-7.5">
                            <IssueDeliveryOutcome
                              issue={issue}
                              projectId={projectId}
                            />
                          </div>
                        ) : null}
                      </>
                    }
                    cells={{
                      status: <IssueStatusBadge issue={issue} />,
                      when: (
                        <div className="min-w-0 py-2 whitespace-normal">
                          <IssueWhen issue={issue} />
                        </div>
                      ),
                    }}
                    actions={
                      readOnly ? undefined : (
                        <div className="flex items-center gap-1">
                          {/* The same page the row opens, so a narrow list leaves it out. */}
                          <Button
                            asChild
                            size="sm"
                            variant="outline"
                            className="hidden @2xl/list:inline-flex"
                          >
                            <Link href={href}>
                              {t(`nextActions.${nextAction}`)}
                            </Link>
                          </Button>
                          {issue.status === NewsletterIssueStatus.DRAFT ? (
                            <IssueDeleteButton
                              projectId={projectId}
                              issue={issue}
                            />
                          ) : null}
                        </div>
                      )
                    }
                  />
                );
              })}
            </ListTable>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p
            role="status"
            className="text-muted-foreground text-sm tabular-nums"
          >
            {pagination.total > 0
              ? t("results", { count: pagination.total })
              : null}
          </p>
          {pagination.cursor || pagination.nextCursor ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!pagination.cursor || pending}
                loading={pending && pendingPage === "first"}
                onClick={() => {
                  searchTimer.cancel();
                  setSearchValue(query.q);
                  setPendingPage("first");
                  void setQuery({ cursor: null });
                }}
              >
                {t("firstPage")}
              </Button>
              <Button
                variant="outline"
                disabled={!pagination.nextCursor || pending}
                loading={pending && pendingPage === "next"}
                onClick={() => {
                  searchTimer.cancel();
                  setSearchValue(query.q);
                  setPendingPage("next");
                  void setQuery({ cursor: pagination.nextCursor });
                }}
              >
                {t("nextPage")}
              </Button>
            </div>
          ) : null}
        </div>
        {dialogOpen ? (
          <NewIssueDialog
            projectId={projectId}
            onClose={() => setDialogOpen(false)}
            onCloseAutoFocus={() => newButton.current?.focus()}
          />
        ) : null}
      </section>
    </>
  );
}
