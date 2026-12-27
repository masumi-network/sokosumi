"use client";

import {
  type NewsletterSubscriber,
  type NewsletterSubscriberList,
  NewsletterSubscriberStatus,
  type PaginationMetadata,
} from "@sokosumi/core-client";
import { Plus, Upload, Users } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import {
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { PageEmpty } from "@/components/common/page-empty";
import {
  type ListColumn,
  ListRow,
  ListRowDetails,
  ListTable,
} from "@/components/list-table";
import { PageHeader } from "@/components/page-header";
import { PageSearchField } from "@/components/page-search-field";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getEnvPublicConfig } from "@/config/env.public";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useScheduledTimeout } from "@/hooks/effects/use-scheduled-timeout";
import { cn } from "@/lib/utils";
import { previewSearchHits } from "@/lib/utils/page-search";
import { AddFromContactsDialog } from "./add-from-contacts-dialog";
import { AddSubscriberDialog } from "./add-subscriber-dialog";
import { ImportSubscribersDialog } from "./import-subscribers-dialog";
import { subscriberSearchParams } from "./search-params";
import { SubscriberActions } from "./subscriber-actions";

const STATUSES = Object.values(NewsletterSubscriberStatus);

interface SubscribersProps {
  /** The page's heading. */
  title: string;
  tabs?: ReactNode;
  projectId: string;
  newsletterName: string;
  contactListId: string | null;
  data: NewsletterSubscriberList;
  pagination: PaginationMetadata;
  /** A CMO Project: CMO manages its subscribers, so they are only read. */
  readOnly?: boolean;
}

export function Subscribers({
  title,
  tabs,
  projectId,
  newsletterName,
  contactListId,
  data,
  pagination,
  readOnly = false,
}: SubscribersProps) {
  const t = useTranslations("App.Projects.Newsletter.Subscribers");
  const format = useFormatter();
  const [pending, startTransition] = useTransition();
  const [pendingAction, setPendingAction] = useState<
    "search" | "status" | "clear" | "first" | "next" | null
  >(null);
  const [query, setQuery] = useQueryStates(subscriberSearchParams, {
    shallow: false,
    startTransition,
  });
  const commitSearch = useLatestRef((search: string) => {
    setPendingAction("search");
    void setQuery({ search, cursor: null });
  });
  const navKey = `${projectId}\0${query.search}\0${query.status ?? ""}\0${query.cursor ?? ""}`;
  const [prevNavKey, setPrevNavKey] = useState(navKey);
  const [searchValue, setSearchValue] = useState(query.search);
  if (prevNavKey !== navKey) {
    setPrevNavKey(navKey);
    setSearchValue(query.search);
  }
  // The search the shown rows answer: it moves only when the server sends rows.
  const [served, setServed] = useState({ data, search: query.search });
  if (served.data !== data) setServed({ data, search: query.search });
  const searchStale = searchValue.trim() !== served.search.trim();
  const searchLoading =
    searchValue.trim() !== query.search.trim() ||
    (pending && (pendingAction === "search" || pendingAction === "clear"));
  const shownSubscribers = useMemo(
    () =>
      previewSearchHits(data.subscribers, searchValue, searchStale, (s) => ({
        primary: [s.email, s.name, s.contact?.name],
      })),
    [data.subscribers, searchValue, searchStale],
  );
  const searchTimer = useScheduledTimeout(navKey);
  useEventListener("window", "popstate", () => {
    searchTimer.cancel();
    setSearchValue(query.search);
  });
  const [dialog, setDialog] = useState<"add" | "import" | "contacts" | null>(
    null,
  );
  const addButton = useRef<HTMLButtonElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const contactsButton = useRef<HTMLButtonElement>(null);
  const total = Object.values(data.counts).reduce(
    (sum, count) => sum + count,
    0,
  );

  function renderName(subscriber: NewsletterSubscriber) {
    return subscriber.contact ? (
      <Link
        href={`/contacts?contact=${encodeURIComponent(subscriber.contact.id)}`}
        className="truncate rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
      >
        {subscriber.contact.name}
      </Link>
    ) : (
      <span className="truncate">{subscriber.name ?? t("noName")}</span>
    );
  }

  const columns: ListColumn<"name" | "status" | "source" | "subscribedAt">[] = [
    {
      id: "name",
      label: t("columns.name"),
      className: "hidden @2xl/list:table-cell",
    },
    {
      id: "status",
      label: t("columns.status"),
      className: "w-32 @4xl/list:w-40",
    },
    {
      id: "source",
      label: t("columns.source"),
      className: "hidden w-44 @4xl/list:table-cell",
    },
    {
      id: "subscribedAt",
      label: t("columns.subscribedAt"),
      className: "hidden w-36 @3xl/list:table-cell",
    },
  ];

  const actions = readOnly ? null : (
    <>
      <Button
        ref={contactsButton}
        variant="outline"
        onClick={() => setDialog("contacts")}
      >
        <Users />
        {t("fromContacts")}
      </Button>
      <Button
        ref={importButton}
        variant="outline"
        onClick={() => setDialog("import")}
      >
        <Upload />
        {t("import")}
      </Button>
      <Button
        ref={addButton}
        variant="primary"
        onClick={() => setDialog("add")}
      >
        <Plus />
        {t("add")}
      </Button>
    </>
  );

  const hasQuery = Boolean(query.search.trim() || query.status);
  // Nobody to find or filter yet.
  const empty = total === 0 && !hasQuery && !searchValue.trim();
  const clearFilters = (
    <Button
      variant="outline"
      disabled={pending}
      loading={pending && pendingAction === "clear"}
      onClick={() => {
        searchTimer.cancel();
        setSearchValue("");
        setPendingAction("clear");
        void setQuery({ search: "", status: null, cursor: null });
      }}
    >
      {t("clearFilters")}
    </Button>
  );

  return (
    <>
      <PageHeader
        title={title}
        tabs={tabs}
        actions={empty ? null : actions}
        search={
          empty ? null : (
            <PageSearchField
              id="subscriber-search"
              inHeader
              value={searchValue}
              loading={searchLoading}
              aria-label={t("search")}
              placeholder={t("searchPlaceholder")}
              maxLength={254}
              onValueChange={(search) => {
                setSearchValue(search);
                if (!search) {
                  searchTimer.cancel();
                  setPendingAction("search");
                  void setQuery({ search: "", cursor: null });
                  return;
                }
                searchTimer.schedule(
                  () => commitSearch.current(search),
                  getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
                );
              }}
            />
          )
        }
        filters={
          <>
            {contactListId ? (
              <Link
                href={`/contacts?list=${encodeURIComponent(contactListId)}`}
                className="text-muted-foreground rounded-sm text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
              >
                {t("openContactList")}
              </Link>
            ) : null}
            {empty ? null : (
              <>
                <Label htmlFor="subscriber-status" className="sr-only">
                  {t("filterStatus")}
                </Label>
                <Select
                  value={query.status ?? "all"}
                  disabled={pending}
                  onValueChange={(value) => {
                    searchTimer.cancel();
                    setSearchValue(query.search);
                    setPendingAction("status");
                    void setQuery({
                      status:
                        STATUSES.find((status) => status === value) ?? null,
                      cursor: null,
                    });
                  }}
                >
                  <SelectTrigger
                    id="subscriber-status"
                    className="min-w-44"
                    aria-busy={pending && pendingAction === "status"}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("allStatuses")}</SelectItem>
                    {STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>
                        {t(`statuses.${status}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {hasQuery && shownSubscribers.length ? clearFilters : null}
              </>
            )}
          </>
        }
      />
      <section aria-label={t("title")} className="min-w-0 space-y-6">
        <dl
          className={cn(HOLDER_CLASS, "grid grid-cols-2 gap-2 lg:grid-cols-4")}
        >
          {STATUSES.map((status) => (
            <div
              key={status}
              className={cn(HOLDER_ITEM_CLASS, "min-w-0 space-y-1 px-4 py-3")}
            >
              <dt className="text-muted-foreground text-sm wrap-anywhere">
                {t(`statuses.${status}`)}
              </dt>
              <dd className="text-2xl font-semibold tabular-nums">
                {format.number(data.counts[status])}
              </dd>
            </div>
          ))}
        </dl>
        {empty ? (
          <PageEmpty
            kind="first"
            icon={Users}
            title={t("emptyTitle")}
            description={t("emptyDescription")}
            action={actions}
          />
        ) : (
          <>
            {!shownSubscribers.length ? (
              <PageEmpty
                kind="none"
                title={t("results", { count: 0 })}
                description={t("noMatchesHint")}
                action={clearFilters}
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
                  title={t("columns.email")}
                  columns={columns}
                  actionsLabel={readOnly ? undefined : t("columns.actions")}
                >
                  {shownSubscribers.map((subscriber) => {
                    const subscribedAt = format.dateTime(
                      new Date(subscriber.createdAt),
                      { dateStyle: "medium" },
                    );
                    return (
                      <ListRow
                        key={subscriber.id}
                        columns={columns}
                        title={
                          <span title={subscriber.email}>
                            {subscriber.email}
                          </span>
                        }
                        cells={{
                          name: renderName(subscriber),
                          status: (
                            <Badge variant="secondary">
                              {t(`statuses.${subscriber.status}`)}
                            </Badge>
                          ),
                          source: t(`sources.${subscriber.source}`),
                          subscribedAt,
                        }}
                        below={
                          // The columns a narrow list has no room for.
                          <ListRowDetails
                            className="-mt-1 mb-2 @4xl/list:hidden"
                            items={[
                              {
                                id: "name",
                                value: renderName(subscriber),
                                className: "@2xl/list:hidden",
                              },
                              {
                                id: "subscribedAt",
                                value: subscribedAt,
                                className: "@3xl/list:hidden",
                              },
                              {
                                id: "source",
                                value: t(`sources.${subscriber.source}`),
                                className: "@4xl/list:hidden",
                              },
                            ]}
                          />
                        }
                        actions={
                          readOnly ? undefined : (
                            <SubscriberActions
                              projectId={projectId}
                              subscriber={subscriber}
                            />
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
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={!pagination.cursor || pending}
                  loading={pending && pendingAction === "first"}
                  onClick={() => {
                    searchTimer.cancel();
                    setSearchValue(query.search);
                    setPendingAction("first");
                    void setQuery({ cursor: null });
                  }}
                >
                  {t("firstPage")}
                </Button>
                <Button
                  variant="outline"
                  disabled={!pagination.nextCursor || pending}
                  loading={pending && pendingAction === "next"}
                  onClick={() => {
                    searchTimer.cancel();
                    setSearchValue(query.search);
                    setPendingAction("next");
                    void setQuery({ cursor: pagination.nextCursor });
                  }}
                >
                  {t("nextPage")}
                </Button>
              </div>
            </div>
          </>
        )}
        {dialog === "add" ? (
          <AddSubscriberDialog
            projectId={projectId}
            newsletterName={newsletterName}
            onClose={() => setDialog(null)}
            onCloseAutoFocus={() => addButton.current?.focus()}
          />
        ) : null}
        {dialog === "import" ? (
          <ImportSubscribersDialog
            projectId={projectId}
            newsletterName={newsletterName}
            onClose={() => setDialog(null)}
            onCloseAutoFocus={() => importButton.current?.focus()}
          />
        ) : null}
        {dialog === "contacts" ? (
          <AddFromContactsDialog
            projectId={projectId}
            newsletterName={newsletterName}
            onClose={() => setDialog(null)}
            onCloseAutoFocus={() => contactsButton.current?.focus()}
          />
        ) : null}
      </section>
    </>
  );
}
