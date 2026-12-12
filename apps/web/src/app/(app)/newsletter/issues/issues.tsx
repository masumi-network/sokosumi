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
import { useMemo, useRef, useState, useTransition } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { PageSearchActions } from "@/components/page-search-actions";
import { PageSearchField } from "@/components/page-search-field";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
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
  projectId,
  issues,
  pagination,
  activeSubscribers,
  readOnly = false,
}: {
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
    <div className="flex flex-wrap justify-center gap-2">
      <DraftIssueButton projectId={projectId} />
      <Button
        ref={newButton}
        variant="primary"
        onClick={() => setDialogOpen(true)}
      >
        <Plus />
        {t("newIssue")}
      </Button>
    </div>
  );
  return (
    <section className="min-w-0 space-y-4">
      <div className="@container/page-toolbar flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1 sm:flex-1">
          <h3 className="text-base font-semibold">{t("title")}</h3>
          <Link
            className="text-muted-foreground inline-block py-1 text-sm underline underline-offset-4"
            href={newsletterHref("/newsletter/subscribers", projectId)}
          >
            {t("Readiness.audienceCount", { count: activeSubscribers })}
          </Link>
        </div>
        <PageSearchActions>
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
          {issues.length || searching ? newIssue : null}
        </PageSearchActions>
      </div>
      {!shownIssues.length ? (
        <div className={HOLDER_CLASS}>
          <EmptyState
            icon={Mail}
            title={searching ? undefined : t("emptyTitle")}
            description={
              searching ? tSearch("noMatches") : t("emptyDescription")
            }
            action={searching ? undefined : newIssue}
          />
        </div>
      ) : (
        <div className="relative">
          <SearchResultsLoadingBar loading={searchLoading} />
          <ul
            aria-label={t("title")}
            aria-busy={pending}
            className={cn(
              HOLDER_CLASS,
              "min-w-0 space-y-2",
              searchResultsClass(searchLoading),
            )}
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
              return (
                <li
                  key={issue.id}
                  className={cn(HOLDER_ITEM_CLASS, "min-w-0 space-y-3 p-4")}
                >
                  <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-start md:justify-between md:gap-6">
                    <div className="min-w-0 space-y-2">
                      <h4 className="text-base font-medium wrap-anywhere">
                        <Link
                          href={href}
                          className="underline-offset-4 hover:underline"
                        >
                          {issue.subject}
                        </Link>
                      </h4>
                      <IssueStatusBadge issue={issue} />
                      <IssueWhen issue={issue} />
                    </div>
                    {readOnly ? null : (
                      <div className="flex min-w-0 flex-wrap items-center gap-2 md:justify-end">
                        <Button
                          asChild
                          variant="outline"
                          className="h-auto min-h-10 max-w-full py-2 whitespace-normal"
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
                    )}
                  </div>
                  <IssueDeliveryOutcome issue={issue} projectId={projectId} />
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-muted-foreground text-sm tabular-nums">
          {t("results", { count: pagination.total })}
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
  );
}
