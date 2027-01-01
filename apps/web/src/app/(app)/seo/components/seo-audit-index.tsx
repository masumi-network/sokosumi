"use client";

import type { SeoAuditSummary } from "@sokosumi/core-client";
import { usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Ellipsis,
  Loader2,
  Plus,
  SearchCheck,
} from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useNow, useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { useMemo, useRef, useState, useTransition } from "react";
import { PageEmpty } from "@/components/common/page-empty";
import { PageHeader } from "@/components/page-header";
import { PersonalGithubDialog } from "@/components/personal-github-dialog";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { StatusBadge } from "@/components/soko-bot/status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { setSeoAuditArchivedAction } from "@/lib/actions/seo/set-audit-archived";
import { cn } from "@/lib/utils";
import { previewSearchHits } from "@/lib/utils/page-search";
import { seoAuditHref, seoIndexHref, seoProjectHref } from "../seo-href";
import { SeoAuditForm } from "./seo-audit-form";
import { SeoAuditOnboarding } from "./seo-audit-onboarding";
import { seoAuditRowState } from "./seo-audit-status";
import { SeoDate } from "./seo-date";
import { SEO_MENU_ATTRIBUTE, SeoGithubMenuItem } from "./seo-github-suggestion";
import { seoStarting } from "./seo-setup-model";
import { SeoTooltip } from "./seo-shared";
import { loadSeoWorkspace } from "./seo-workspace-entry";
import { useCreateSeoAudit } from "./use-create-seo-audit";
import { useSeoAuditList } from "./use-seo-audit-list";

const AUDIT_ROW_CLASS = "flex min-w-0 items-center gap-3 p-4";
/** Enlarged text: a long label wraps inside the card instead of running past it. */
const AUDIT_WRAP_CLASS =
  "h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]";
const AUDIT_BADGE_CLASS = cn(AUDIT_WRAP_CLASS, "min-h-5 shrink py-0.5");
/** The dot before a meta part: as wide as the old gap, dot and gap, so the line reads as before. */
const AUDIT_META_DOT_CLASS = "w-5 shrink-0 text-center select-none";
/** A meta part shrinks with the column and its words break before the clip can cut them. */
const AUDIT_META_PART_CLASS = "flex min-w-0";
const AUDIT_META_TEXT_CLASS = "min-w-0 [overflow-wrap:anywhere]";

/** A link into a workspace warms its chunk on the way to a click, a tap or Enter. */
const SEO_WORKSPACE_INTENT = {
  onPointerEnter: loadSeoWorkspace,
  onTouchStart: loadSeoWorkspace,
  onFocus: loadSeoWorkspace,
};

export function SeoAuditIndex({
  audits: serverAudits,
  nextCursor: serverNextCursor,
  cursor = null,
  projectId,
  addOpen = false,
  archived = false,
  searching = false,
  query = "",
  truncated = false,
  searchField,
  githubSuggestion,
}: {
  audits: SeoAuditSummary[];
  nextCursor: string | null;
  cursor?: string | null;
  /** The header's Project scope; a new Audit links to it. */
  projectId: string | null;
  /** The link asked for a new Audit, so its form starts open. */
  addOpen?: boolean;
  archived?: boolean;
  searching?: boolean;
  /** The search term the server list was built for. */
  query?: string;
  /** The search found more matches than the list shows. */
  truncated?: boolean;
  searchField?: React.ReactNode;
  /** The GitHub connection suggestion, under the header. */
  githubSuggestion?: React.ReactNode;
}) {
  const t = useTranslations("App.Seo");
  const tSearch = useTranslations("App.PageSearch");
  // An Audit opens the workspace next: its chunk loads while the list is idle.
  usePreloadWhenIdle(loadSeoWorkspace);
  const { audits: listed, nextCursor } = useSeoAuditList(
    { audits: serverAudits, nextCursor: serverNextCursor },
    { projectId, archived, cursor, searching },
  );
  // The typed text leads the URL by the debounce; narrow the rows already loaded until the server list lands.
  const [typed, setTyped] = useQueryState("q", {
    defaultValue: "",
    shallow: false,
  });
  const stale = typed.trim() !== query.trim();
  const audits = useMemo(
    () =>
      previewSearchHits(listed, typed, stale, (audit) => ({
        primary: [audit.name],
      })),
    [listed, typed, stale],
  );
  // Not the preview: an empty preview must not read as a first run.
  const hasAudits = listed.length > 0 || Boolean(nextCursor);
  // The first run has nothing to search or open: its card holds the only form.
  const onboarding = !archived && !hasAudits && !searching && !cursor;
  const form = useCreateSeoAudit(
    projectId,
    !archived && addOpen && hasAudits,
    onboarding,
  );
  const [githubOpen, setGithubOpen] = useState(false);
  const [pending, startRestore] = useTransition();
  const createTrigger = useRef<HTMLButtonElement>(null);
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<
    "restoreFailed" | "restoreTaskScopeConflict" | null
  >(null);

  function handleRestore(audit: SeoAuditSummary) {
    setRestoreId(audit.id);
    setRestoreError(null);
    startRestore(async () => {
      try {
        const result = await setSeoAuditArchivedAction({
          auditId: audit.id,
          projectId,
          archived: false,
        });
        if (!result.ok) {
          setRestoreError(
            result.error.kind ===
              CORE_API_ERROR_KINDS.SEO_AUDIT_TASK_SCOPE_CONFLICT
              ? "restoreTaskScopeConflict"
              : "restoreFailed",
          );
        }
      } catch (error) {
        unstable_rethrow(error);
        setRestoreError("restoreFailed");
      }
    });
  }

  return (
    <div>
      <PageHeader
        title={t(archived ? "audits.archived" : "title")}
        actions={
          !archived && hasAudits ? (
            <>
              {projectId ? (
                <Button variant="outline" asChild>
                  <Link
                    href={seoProjectHref(projectId)}
                    {...SEO_WORKSPACE_INTENT}
                  >
                    {t("audits.projectWorkspace")}
                  </Link>
                </Button>
              ) : null}
              <Button ref={createTrigger} onClick={() => form.setOpen(true)}>
                <Plus className="size-4" />
                {t("audits.create")}
              </Button>
            </>
          ) : null
        }
        search={hasAudits || searching ? searchField : null}
        menu={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("audits.listOptions")}
                {...{ [SEO_MENU_ATTRIBUTE]: true }}
              >
                <Ellipsis aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <SeoGithubMenuItem onSelect={() => setGithubOpen(true)} />
              <DropdownMenuItem asChild>
                <Link href={seoIndexHref(projectId, { archived: !archived })}>
                  {archived ? (
                    <SearchCheck aria-hidden />
                  ) : (
                    <Archive aria-hidden />
                  )}
                  {t(archived ? "audits.showActive" : "audits.showArchived")}
                </Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      {githubOpen && (
        <PersonalGithubDialog onClose={() => setGithubOpen(false)} />
      )}
      {githubSuggestion}
      {/* Above the list, where the reader refines the search. The region stays mounted so a new note is read out.
            The count is the server's page: a row the refresh drops does not change what the search left out. */}
      <p
        role="status"
        className="text-muted-foreground pb-3 text-xs empty:sr-only"
      >
        {truncated && hasAudits
          ? t("audits.searchTruncated", { count: serverAudits.length })
          : null}
      </p>
      {hasAudits ? (
        <section
          aria-label={t(archived ? "audits.archived" : "audits.saved")}
          className={cn(
            "relative min-w-0 space-y-3",
            searchResultsClass(stale),
          )}
        >
          <SearchResultsLoadingBar loading={stale} />
          <ul className={HOLDER_CLASS} hidden={!audits.length}>
            {audits.map((audit) => {
              const description = (
                // The icon and the text move as one: an archived row keeps room for them, and only Restore goes
                // under them when the row is narrow. The room never passes the row, at any text size.
                <div
                  className={cn(
                    "flex flex-1 items-center gap-3",
                    archived ? "min-w-[min(100%,12rem)]" : "min-w-0",
                  )}
                >
                  <SearchCheck className="size-5 shrink-0" aria-hidden />
                  <div className="min-w-0 flex-1 space-y-2">
                    <h2 className="font-medium break-words">{audit.name}</h2>
                    {/* The newest check leads: it is why the reader comes back to an audit. */}
                    {audit.lastCheck || audit.hasActiveCheck ? (
                      <SeoAuditCheckStatus audit={audit} nested={!archived} />
                    ) : null}
                    {/* Each part leads with its dot, and the line starts one dot before the clip: the dot of a
                        part that opens a line, the first or a wrapped one, falls outside it and never dangles. */}
                    <p className="text-muted-foreground overflow-hidden text-xs">
                      <span className="-ms-5 flex flex-wrap">
                        <span className={AUDIT_META_PART_CLASS}>
                          <span aria-hidden className={AUDIT_META_DOT_CLASS}>
                            ·
                          </span>
                          <span className={AUDIT_META_TEXT_CLASS}>
                            {t("pages.count", { count: audit.pageCount })}
                          </span>
                        </span>
                        <span className={AUDIT_META_PART_CLASS}>
                          <span aria-hidden className={AUDIT_META_DOT_CLASS}>
                            ·
                          </span>
                          <span className={AUDIT_META_TEXT_CLASS}>
                            {t("audits.created")}{" "}
                            <SeoDate value={audit.createdAt} />
                          </span>
                        </span>
                      </span>
                    </p>
                  </div>
                </div>
              );
              return (
                <li key={audit.id}>
                  {archived ? (
                    <div className={cn(HOLDER_ITEM_CLASS, "space-y-2")}>
                      <div className={cn(AUDIT_ROW_CLASS, "flex-wrap")}>
                        {description}
                        <Button
                          variant="outline"
                          size="sm"
                          className={cn(AUDIT_WRAP_CLASS, "min-h-8")}
                          aria-label={t("audits.restoreLabel", {
                            name: audit.name,
                          })}
                          disabled={pending && restoreId !== audit.id}
                          loading={pending && restoreId === audit.id}
                          onClick={() => handleRestore(audit)}
                        >
                          <ArchiveRestore aria-hidden />
                          {t("audits.restore")}
                        </Button>
                      </div>
                      {restoreId === audit.id && restoreError ? (
                        <p
                          role="alert"
                          className="text-destructive px-4 pb-4 text-sm"
                        >
                          {t(`audits.${restoreError}`)}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <Link
                      href={seoAuditHref(audit.id, projectId)}
                      {...SEO_WORKSPACE_INTENT}
                      className={cn(
                        HOLDER_ITEM_CLASS,
                        HOLDER_ITEM_HOVER_CLASS,
                        AUDIT_ROW_CLASS,
                        "press focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      )}
                    >
                      {description}
                      {/* A chevron: the row opens a page in the app, not another site. */}
                      <ChevronRight className="size-4 shrink-0" aria-hidden />
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
          {listed.length > 0 && audits.length === 0 ? (
            <PageEmpty
              kind="none"
              title={tSearch("noMatches")}
              description={tSearch("noMatchesDescription", {
                query: typed.trim() || query,
              })}
              action={
                <Button variant="outline" onClick={() => void setTyped(null)}>
                  {tSearch("clear")}
                </Button>
              }
            />
          ) : null}
          {nextCursor ? (
            <div>
              <Button variant="outline" asChild>
                <Link
                  href={seoIndexHref(projectId, {
                    archived,
                    cursor: nextCursor,
                  })}
                >
                  {t("more")}
                </Link>
              </Button>
            </div>
          ) : null}
        </section>
      ) : searching ? (
        <PageEmpty
          kind="none"
          title={tSearch("noMatches")}
          description={tSearch("noMatchesDescription", {
            query: typed.trim() || query,
          })}
          action={
            <Button variant="outline" onClick={() => void setTyped(null)}>
              {tSearch("clear")}
            </Button>
          }
        />
      ) : cursor ? (
        <PageEmpty
          kind="none"
          title={t("audits.emptyCursorTitle")}
          description={t("audits.emptyCursorBody")}
          action={
            <Button asChild variant="outline">
              <Link href={seoIndexHref(projectId, { archived })}>
                {t(archived ? "audits.archived" : "audits.all")}
              </Link>
            </Button>
          }
        />
      ) : archived ? (
        <PageEmpty
          kind="first"
          icon={Archive}
          title={t("audits.archivedEmpty")}
          description={t("audits.archivedEmptyHelp")}
          action={
            <Button asChild variant="outline">
              <Link href={seoIndexHref(projectId, { archived: false })}>
                {t("audits.showActive")}
              </Link>
            </Button>
          }
        />
      ) : (
        <SeoAuditOnboarding form={form} projectId={projectId} />
      )}
      <Dialog
        open={form.open}
        onOpenChange={(open) => {
          if (!form.pending) form.setOpen(open);
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event) => {
            if (!createTrigger.current?.isConnected) return;
            event.preventDefault();
            createTrigger.current.focus();
          }}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain"
        >
          <DialogHeader className="text-start [&_[data-slot=dialog-title]]:pe-5">
            <DialogTitle>{t("audits.create")}</DialogTitle>
            <DialogDescription>{t("audits.createHelp")}</DialogDescription>
          </DialogHeader>
          <SeoAuditForm form={form} showCancel />
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The newest check of an audit: whether it runs, failed or when it last finished. */
const CHECK_CLOCK_TICK_MS = 60_000;

function SeoAuditCheckStatus({
  audit,
  nested = false,
}: {
  audit: SeoAuditSummary;
  nested?: boolean;
}) {
  const t = useTranslations("App.Seo");
  // A running check turns late after its time limit, so the hydration-safe clock ticks each minute.
  const now = useNow({ updateInterval: CHECK_CLOCK_TICK_MS });
  const state = seoAuditRowState(audit, now);
  const check = audit.lastCheck;
  // Waits for the reader: a still badge, not the pulse of work.
  if (state === "attention")
    return (
      <SeoTooltip content={t("tooltips.auditAttention")} nested={nested}>
        <span className="inline-flex">
          <StatusBadge tone="warning" className={AUDIT_BADGE_CLASS}>
            {t("setup.checkAttentionBadge")}
          </StatusBadge>
        </span>
      </SeoTooltip>
    );
  if (state === "queued" || state === "running") {
    return (
      <SeoTooltip
        content={t(
          state === "queued"
            ? "tooltips.auditWaiting"
            : "tooltips.auditRunning",
        )}
        nested={nested}
      >
        <span className="inline-flex">
          {state === "queued" && seoStarting(check, now) ? (
            <span className="inline-flex items-center gap-1.5 text-sm">
              <Loader2
                aria-hidden
                className="size-4 animate-spin motion-reduce:animate-none"
              />
              {t("analysis.starting")}
            </span>
          ) : (
            <StatusBadge
              tone={state === "queued" ? "neutral" : "working"}
              live={state === "running"}
              className={AUDIT_BADGE_CLASS}
            >
              {t(
                state === "queued" ? "runs.queued" : "setup.checkRunningBadge",
              )}
            </StatusBadge>
          )}
        </span>
      </SeoTooltip>
    );
  }
  if (state === "failed" || state === "late") {
    return (
      <SeoTooltip
        content={t(
          state === "failed" ? "tooltips.auditFailed" : "tooltips.auditLate",
        )}
        nested={nested}
      >
        <span className="inline-flex">
          <StatusBadge
            tone={state === "failed" ? "danger" : "warning"}
            className={AUDIT_BADGE_CLASS}
          >
            {t(state === "failed" ? "audits.checkFailed" : "audits.checkLate")}
          </StatusBadge>
        </span>
      </SeoTooltip>
    );
  }
  if (!check) return null;
  return (
    <p className={cn("text-sm", AUDIT_META_TEXT_CLASS)}>
      {t("audits.lastCheck", { kind: t(`analysis.${check.kind}`) })}{" "}
      <SeoDate value={check.updatedAt} />
    </p>
  );
}
