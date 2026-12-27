"use client";
import type {
  Contact,
  ContactChannelSource,
  ContactKind,
  ContactList,
  ContactReplyState,
  ContactStage,
  ContactXFollowState,
  PostContactsStageUndoData,
} from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, GitMerge, Users } from "lucide-react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { parseAsString, parseAsStringLiteral, useQueryState } from "nuqs";
import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type ExternalToast, toast } from "sonner";
import { useDebounce } from "use-debounce";
import {
  CONTACT_CHANNEL_SOURCES,
  CONTACT_KINDS,
  CONTACT_REPLY_STATES,
  CONTACT_SORTS,
  CONTACT_STAGES,
  CONTACT_X_FOLLOWS,
  type ContactSort,
  contactEmails,
  contactQuery,
  coreErrorOf,
  defaultDirection,
  isContactPreset,
  matchesContactSearch,
  nextWeekFollowUp,
  replaceVisibleSelection,
  smartFilterOf,
} from "@/app/contacts/contacts-view";
import { FundraisingLink } from "@/app/fundraising/components/fundraising-link";
import { PageEmpty } from "@/components/common/page-empty";
import { ListTableSkeleton } from "@/components/list-page-skeleton";
import { PageSearchField } from "@/components/page-search-field";
import {
  SearchResultsLoadingBar,
  searchResultsClass,
} from "@/components/search-results-loading";
import { Button } from "@/components/ui/button";
import { getEnvPublicConfig } from "@/config/env.public";
import { contactsService } from "@/lib/services/contacts.client";
import type { ContactsSyncState } from "@/lib/soko-bot/connect-prompt";
import { cn } from "@/lib/utils";
import { AddContactDialog } from "./add-contact-dialog";
import {
  CompaniesBulkBar,
  CompaniesFilters,
  CompaniesSearch,
} from "./companies-toolbar";
import { CompaniesView } from "./companies-view";
import { CompanyHeader } from "./company-header";
import { ContactListDialog } from "./contact-list-dialog";
import { ContactPanel } from "./contact-panel";
import { ContactsEmptyState } from "./contacts-empty-state";
import { ContactsGrid } from "./contacts-grid";
import { ContactsList } from "./contacts-list";
import {
  type ContactFilterKey,
  type ContactFilters,
  ContactsBulkBar,
  ContactsFilterBar,
} from "./contacts-toolbar";
import { ContactsViewMenus } from "./contacts-views-bar";
import {
  ContactsWorkspaceHeader,
  SIDE_ROOM_HEADING_ID,
} from "./contacts-workspace-header";
import { DeleteListDialog } from "./delete-list-dialog";
import { DuplicatesDialog } from "./duplicates-dialog";
import { ImportContactsDialog } from "./import-contacts-dialog";
import { ImportLinkedInDialog } from "./import-linkedin-dialog";
import { ListOverview } from "./list-overview";
import { ListSuggestions } from "./list-suggestions";
import { MergeContactsDialog } from "./merge-contacts-dialog";
import { useCompaniesState } from "./use-companies-state";
import { useContactArchive } from "./use-contact-archive";
import {
  useContactUpdate,
  useImportanceUpdate,
  writeSavedContact,
} from "./use-contact-update";
import {
  CONTACT_DUPLICATES_KEY,
  CONTACT_LISTS_KEY,
  DUPLICATE_GROUP_LIMIT,
  refreshContacts,
  useContactDuplicates,
  useContactLists,
  useContactMap,
  useContactOrganizations,
  useContactRows,
  useQuietCount,
  useTeammates,
} from "./use-contacts-data";

// The map and its world outline load only when someone opens it.
const ContactsMap = dynamic(
  () => import("./contacts-map").then((module) => module.ContactsMap),
  { ssr: false },
);

type Dialog =
  | { kind: "add" }
  | { kind: "import" }
  | { kind: "linkedin" }
  | { kind: "list"; list?: ContactList }
  | { kind: "deleteList"; list: ContactList }
  | { kind: "duplicates" }
  /** `fromDuplicates` returns to the duplicates list when the merge ends. */
  | { kind: "merge"; contacts: Contact[]; fromDuplicates?: boolean };

type StageUndo = NonNullable<PostContactsStageUndoData["body"]>["contacts"];

/** The Contacts tab: views and companies on top, the grid, and the person panel. */
export function ContactsWorkspace({
  sync,
}: {
  sync: ContactsSyncState | null;
}) {
  const t = useTranslations("App.Contacts");
  const tCompanies = useTranslations("App.Contacts.companies");
  const tp = useTranslations("App.PageSearch");
  const cache = useQueryClient();
  const update = useContactUpdate();
  const setImportance = useImportanceUpdate();
  const restore = useContactArchive({ restore: true });
  const [view, setView] = useQueryState(
    "list",
    parseAsString.withDefault("all"),
  );
  const [search, setSearch] = useQueryState("q", parseAsString.withDefault(""));
  const [company, setCompany] = useQueryState("company");
  const [companySearch, setCompanySearch] = useState("");
  const [debouncedCompanySearch] = useDebounce(
    companySearch.trim(),
    getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
  );
  const [stage, setStage] = useQueryState(
    "stage",
    parseAsStringLiteral(CONTACT_STAGES),
  );
  const [replyState, setReplyState] = useQueryState(
    "reply",
    parseAsStringLiteral(CONTACT_REPLY_STATES),
  );
  const [kind, setKind] = useQueryState(
    "kind",
    parseAsStringLiteral(CONTACT_KINDS),
  );
  const [knownBy, setKnownBy] = useQueryState("knownBy");
  const [source, setSource] = useQueryState(
    "source",
    parseAsStringLiteral(CONTACT_CHANNEL_SOURCES),
  );
  const [xFollow, setXFollow] = useQueryState(
    "x",
    parseAsStringLiteral(CONTACT_X_FOLLOWS),
  );
  const [sort, setSort] = useQueryState(
    "sort",
    parseAsStringLiteral(CONTACT_SORTS).withDefault("lastContactAt"),
  );
  const [direction, setDirection] = useQueryState(
    "dir",
    parseAsStringLiteral(["asc", "desc"] as const),
  );
  const [openId, setOpenId] = useQueryState("contact");
  const [urlLayout, setLayout] = useQueryState(
    "layout",
    parseAsStringLiteral(["map", "companies"] as const),
  );
  // The archive is a plain list: the live layouts never show archived people,
  // and a link that names both opens the archive.
  const archived = view === "archived";
  // Gone quiet is a to-do list: one plain list, like the archive.
  const quiet = view === "quiet";
  const layout = archived || quiet ? null : urlLayout;
  const [selectedIds, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  // Core searches once per pause in typing; meanwhile every keystroke filters
  // the rows already on screen, so the table answers as you type.
  const [debouncedSearch] = useDebounce(
    search,
    getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME,
  );

  const { teammates } = useTeammates();
  const lists = useContactLists();
  const duplicates = useContactDuplicates();
  const duplicateGroups = duplicates.data ?? [];
  const duplicatesCapped = duplicateGroups.length >= DUPLICATE_GROUP_LIMIT;
  const quietCount = useQuietCount().data ?? 0;
  const organizations = useContactOrganizations(debouncedCompanySearch);
  const filters: ContactFilters = {
    stage,
    replyState,
    kind,
    knownBy,
    source,
    xFollow,
  };
  const query = contactQuery({
    view,
    company,
    search: debouncedSearch,
    ...filters,
    sort,
    direction: direction ?? defaultDirection(sort),
  });
  const rows = useContactRows(query);
  const smartFilter = smartFilterOf(
    {
      view,
      company,
      search: debouncedSearch,
      ...filters,
      sort,
      direction: direction ?? defaultDirection(sort),
    },
    lists.data?.find((list) => list.id === view)?.kind,
  );
  // Started here, not in the lazy map, so it runs beside the rows request.
  useContactMap(query, layout === "map");
  const showCompanies = layout === "companies";
  const companies = useCompaniesState(showCompanies);
  const loaded = rows.data?.pages.flatMap((page) => page.contacts) ?? [];
  const searchPending = search !== debouncedSearch || rows.isPlaceholderData;
  // The field spins through any refetch; the results fade only while new rows are on the way.
  const searchLoading =
    search !== debouncedSearch || (rows.isFetching && !rows.isFetchingNextPage);
  const contacts =
    searchPending && search.trim()
      ? loaded.filter((contact) => matchesContactSearch(contact, search))
      : loaded;
  const total = rows.data?.pages[0]?.total ?? 0;
  const viewList = lists.data?.find((list) => list.id === view) ?? null;
  const filtered =
    !!search.trim() || !!company || Object.values(filters).some(Boolean);
  const setFilter: Record<
    ContactFilterKey,
    (value: string | null) => Promise<unknown>
  > = {
    stage: (value) => setStage(value as ContactStage | null),
    replyState: (value) => setReplyState(value as ContactReplyState | null),
    kind: (value) => setKind(value as ContactKind | null),
    knownBy: setKnownBy,
    source: (value) => setSource(value as ContactChannelSource | null),
    xFollow: (value) => setXFollow(value as ContactXFollowState | null),
  };
  function clearFilters() {
    void setSearch(null);
    void setCompany(null);
    for (const set of Object.values(setFilter)) void set(null);
  }
  const selection = new Set(selectedIds);
  const selectedContacts = contacts.filter((contact) =>
    selection.has(contact.id),
  );
  const selected = selectedContacts.map((contact) => contact.id);
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = rows;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  function changeView(next: string) {
    void setView(next === "all" ? null : next);
    if (next === "archived") void setLayout(null);
    setSelected([]);
  }
  function changeOrganization(next: string | null) {
    void setCompany(next);
    setSelected([]);
  }
  function handleSort(next: ContactSort) {
    if (next === sort)
      void setDirection(
        (direction ?? defaultDirection(sort)) === "asc" ? "desc" : "asc",
      );
    else {
      void setSort(next);
      void setDirection(null);
    }
  }
  function open(id: string) {
    if (!openId && document.activeElement instanceof HTMLElement)
      returnFocus.current = document.activeElement;
    void setOpenId(id);
  }
  function restoreFocus(event: Event) {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!target?.isConnected) return;
    event.preventDefault();
    target.focus();
  }

  async function bulk<T>(
    action: () => Promise<T>,
    done: string | ((result: T) => [string, ExternalToast?]),
  ) {
    try {
      const result = await action();
      if (typeof done === "string") toast.success(done);
      else toast.success(...done(result));
    } catch (error) {
      toast.error(coreErrorOf(error).message ?? t("errors.saveFailed"));
    } finally {
      await refreshContacts(cache);
    }
  }
  function undoToast(undo: StageUndo): ExternalToast {
    return {
      // Undo is the only way back for up to 500 contacts: it stays until the
      // reader uses or closes it, never on a timer.
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
      action: { label: t("bulk.undo"), onClick: () => void undoStage(undo) },
    };
  }
  async function undoStage(undo: StageUndo) {
    try {
      const { restored, skipped } = await contactsService.undoStage(undo);
      toast.success(
        skipped
          ? t("bulk.stageUndonePartly", {
              count: restored,
              total: undo.length,
            })
          : t("bulk.stageUndone", { count: restored }),
      );
    } catch (error) {
      // Core skips contacts already restored, so offering Undo again is safe.
      toast.error(
        coreErrorOf(error).message ?? t("errors.saveFailed"),
        undoToast(undo),
      );
    } finally {
      await refreshContacts(cache);
    }
  }
  async function handleCopyEmails() {
    const { emails, skipped } = contactEmails(selectedContacts);
    if (!emails.length) {
      toast.error(t("bulk.noEmails"));
      return;
    }
    try {
      await navigator.clipboard.writeText(emails.join(", "));
    } catch {
      toast.error(t("bulk.copyFailed"));
      return;
    }
    toast.success(t("bulk.copiedEmails", { count: emails.length }), {
      description: skipped
        ? t("bulk.skippedNoEmail", { count: skipped })
        : undefined,
    });
  }
  /** Plans a follow-up next week; only offered to people without one. */
  async function followUpNextWeek(contact: Contact) {
    const followUpAt = nextWeekFollowUp(new Date());
    let version = contact.version;
    const saved = await update(contact, { followUpAt }, {}, (result) => {
      version = result.version;
    });
    if (!saved) return;
    toast.success(t("quiet.followUpSet", { name: contact.name }), {
      // Long enough to reach Undo after reading the message.
      duration: 10_000,
      action: {
        label: t("bulk.undo"),
        onClick: () => void undoFollowUp(contact.id, version),
      },
    });
  }
  /**
   * Clears the follow-up on the version our own save returned, so Core
   * refuses it when a teammate changed the contact since. Saved before the
   * row changes back, so the button never comes back on a stale version.
   */
  async function undoFollowUp(id: string, version: number) {
    const fields = { followUpAt: null };
    try {
      writeSavedContact(
        cache,
        await contactsService.update(id, { ...fields, version }),
        fields,
      );
    } catch (error) {
      const { kind, message } = coreErrorOf(error);
      if (kind === "contact_version_conflict") {
        toast.error(t("errors.versionConflict"));
        await refreshContacts(cache, id);
      } else toast.error(message ?? t("errors.saveFailed"));
    }
  }
  async function markNotSame(group: Contact[]) {
    try {
      await contactsService.notDuplicates(group.map((contact) => contact.id));
      toast.success(t("notSame", { count: group.length }));
    } catch (error) {
      toast.error(coreErrorOf(error).message ?? t("errors.saveFailed"));
    } finally {
      await cache.invalidateQueries({ queryKey: CONTACT_DUPLICATES_KEY });
    }
  }

  async function deleteList(list: ContactList) {
    try {
      await contactsService.deleteList(list.id);
      if (view === list.id) changeView("all");
      await cache.invalidateQueries({ queryKey: CONTACT_LISTS_KEY });
      await refreshContacts(cache);
      setDialog(null);
    } catch (error) {
      toast.error(coreErrorOf(error).message ?? t("errors.saveFailed"));
    }
  }

  const workspaceEmpty =
    !rows.isPending &&
    !rows.error &&
    // Rows of a search just cleared are still the empty answer to it.
    !searchPending &&
    total === 0 &&
    view === "all" &&
    !filtered;
  // A restore leaves the cached list empty until it has refetched.
  const restoring =
    workspaceEmpty && rows.isFetching && !rows.isFetchedAfterMount;
  const resultsPending =
    restoring || rows.isPending || (searchPending && contacts.length === 0);
  // Rows and the map stand in the page's white box and scroll in it; every
  // other state brings its own box.
  const showsRows =
    !resultsPending &&
    !rows.error &&
    !workspaceEmpty &&
    (layout === "map" || contacts.length > 0);

  return (
    <div className="flex min-h-96 min-w-0 flex-1 basis-0 flex-col">
      <ContactsWorkspaceHeader
        count={
          showCompanies
            ? companies.companies.isPending
              ? null
              : tCompanies("count", { count: companies.total })
            : rows.isPending || workspaceEmpty
              ? null
              : t("count", { count: total })
        }
        search={
          showCompanies ? (
            <CompaniesSearch state={companies} />
          ) : (
            <PageSearchField
              inHeader
              aria-label={t("toolbar.search")}
              placeholder={t("toolbar.searchPlaceholder")}
              value={search}
              maxLength={200}
              loading={searchLoading}
              onValueChange={(value) => void setSearch(value || null)}
            />
          )
        }
        bulkBar={
          showCompanies ? (
            companies.selected.length ? (
              <CompaniesBulkBar state={companies} />
            ) : null
          ) : selected.length ? (
            <ContactsBulkBar
              count={selected.length}
              lists={lists.data ?? []}
              viewList={viewList?.kind === "manual" ? viewList : null}
              onSetStage={(next) =>
                void bulk(
                  async () => {
                    const result = await contactsService.setStage(
                      selected,
                      next,
                    );
                    // A stage filter or a smart list can drop the changed
                    // rows from view; keeping them selected would act on
                    // rows nobody sees.
                    setSelected([]);
                    return result;
                  },
                  ({ undo }) => [
                    t("bulk.stageSet", {
                      count: selected.length,
                      stage: t(`stages.${next}`),
                    }),
                    undo.length ? undoToast(undo) : undefined,
                  ],
                )
              }
              onAddToList={(list) =>
                void bulk(
                  () =>
                    contactsService.changeMembers(list.id, {
                      add: selected,
                    }),
                  t("bulk.addedToList", {
                    count: selected.length,
                    list: list.name,
                  }),
                )
              }
              onRemoveFromList={(list) =>
                void bulk(
                  async () => {
                    await contactsService.changeMembers(list.id, {
                      remove: selected,
                    });
                    if (view === list.id) setSelected([]);
                  },
                  t("bulk.removedFromList", {
                    count: selected.length,
                    list: list.name,
                  }),
                )
              }
              onCopyEmails={() => void handleCopyEmails()}
              onMerge={() =>
                setDialog({ kind: "merge", contacts: selectedContacts })
              }
              onClear={() => setSelected([])}
            />
          ) : null
        }
        filters={
          showCompanies ? (
            <CompaniesFilters state={companies} />
          ) : (
            <>
              {viewList?.name.trim().toLowerCase() === "investors" ? (
                <FundraisingLink className="h-10 md:h-8" />
              ) : null}
              {quietCount > 0 && !quiet && !archived ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-10 md:h-8"
                  onClick={() => {
                    // The button leaves with the view; land on its heading,
                    // as the archive does.
                    flushSync(() => changeView("quiet"));
                    document.getElementById(SIDE_ROOM_HEADING_ID)?.focus();
                  }}
                >
                  <Clock aria-hidden className="size-4" />
                  {t("quiet.open", { count: quietCount })}
                </Button>
              ) : null}
              {duplicateGroups.length ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-10 md:h-8"
                  onClick={() => setDialog({ kind: "duplicates" })}
                >
                  <GitMerge aria-hidden className="size-4" />
                  {t(duplicatesCapped ? "duplicatesMore" : "duplicates", {
                    count: duplicateGroups.length,
                  })}
                </Button>
              ) : null}
              <ContactsFilterBar
                filters={filters}
                onFilter={(key, value) => {
                  void setFilter[key](value);
                  setSelected([]);
                }}
                teammates={teammates}
                menus={
                  <ContactsViewMenus
                    view={view}
                    onViewChange={changeView}
                    lists={lists.data ?? []}
                    onNewList={() => setDialog({ kind: "list" })}
                    onEditList={(list) => setDialog({ kind: "list", list })}
                    onDeleteList={(list) =>
                      setDialog({ kind: "deleteList", list })
                    }
                    organization={company}
                    organizations={organizations.data ?? []}
                    onCompanySearch={setCompanySearch}
                    companySearchLoading={
                      companySearch.trim() !== debouncedCompanySearch ||
                      organizations.isPlaceholderData ||
                      (organizations.isPending && debouncedCompanySearch !== "")
                    }
                    onOrganizationChange={changeOrganization}
                  />
                }
              />
            </>
          )
        }
        // The header keeps its views while restoring, or "Back to contacts"
        // loses focus.
        first={workspaceEmpty && !showCompanies && !restoring}
        archived={archived}
        view={view}
        layout={layout}
        query={query}
        changeView={changeView}
        onLayout={(next) => {
          void setLayout(next);
          setSelected([]);
          companies.setSelected([]);
        }}
        onDialog={(kind) => setDialog({ kind })}
      />
      {showCompanies ? (
        <CompaniesView
          state={companies}
          onOpenCompany={(name) => {
            void setLayout(null);
            changeOrganization(name);
          }}
        />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 basis-0 flex-col gap-3">
          {quiet ? (
            <p className="text-muted-foreground text-sm">{t("quiet.hint")}</p>
          ) : null}
          {viewList?.description ? (
            <p className="text-muted-foreground truncate text-sm">
              {viewList.description}
            </p>
          ) : null}
          {viewList && layout !== "map" ? (
            <ListOverview
              query={query}
              onShowMap={() => {
                void setLayout("map");
                setSelected([]);
              }}
              onCompany={changeOrganization}
            />
          ) : null}
          {viewList?.kind === "manual" ? (
            <ListSuggestions key={viewList.id} list={viewList} />
          ) : null}
          {company ? (
            <CompanyHeader
              key={company}
              name={company}
              onOpenContact={(id) => void setOpenId(id)}
            />
          ) : null}
          <div className="relative flex min-h-0 min-w-0 flex-col">
            <SearchResultsLoadingBar loading={searchPending} />
            <div
              className={cn(
                "flex min-h-0 min-w-0 flex-col overflow-auto",
                showsRows && "border-border rounded-xl border",
                searchResultsClass(searchPending),
              )}
            >
              {resultsPending ? (
                <div role="status">
                  <span className="sr-only">{t("loading")}</span>
                  <ListTableSkeleton />
                </div>
              ) : rows.error ? (
                <PageEmpty
                  kind="error"
                  title={t("errors.loadTitle")}
                  description={
                    coreErrorOf(rows.error).message ?? t("errors.load")
                  }
                  action={
                    <Button
                      variant="outline"
                      onClick={() => void rows.refetch()}
                    >
                      {t("retry")}
                    </Button>
                  }
                />
              ) : workspaceEmpty ? (
                <ContactsEmptyState
                  sync={sync}
                  onAdd={() => setDialog({ kind: "add" })}
                  onImport={() => setDialog({ kind: "import" })}
                />
              ) : layout === "map" ? (
                <ContactsMap
                  query={query}
                  filtered={filtered}
                  onClearFilters={clearFilters}
                  onOpen={open}
                />
              ) : contacts.length === 0 ? (
                <PageEmpty
                  kind="none"
                  icon={filtered ? undefined : Users}
                  title={search.trim() ? tp("noMatches") : t("noMatchesTitle")}
                  description={
                    search.trim()
                      ? tp("noMatchesDescription", { query: search.trim() })
                      : filtered
                        ? t("noMatches")
                        : t(`emptyViews.${viewKey(view)}`)
                  }
                  action={
                    filtered ? (
                      <Button variant="outline" onClick={clearFilters}>
                        {t("clearFilters")}
                      </Button>
                    ) : undefined
                  }
                />
              ) : quiet ? (
                <ContactsList
                  contacts={contacts}
                  onOpen={open}
                  onFollowUp={(contact) => void followUpNextWeek(contact)}
                  hasMore={!!hasNextPage}
                  loadingMore={isFetchingNextPage}
                  onLoadMore={loadMore}
                  footer={t("showing", { shown: contacts.length, total })}
                />
              ) : archived ? (
                // Archived people are read-only: no editable grid, no bulk
                // actions, one Restore per row.
                <ContactsList
                  contacts={contacts}
                  onOpen={open}
                  onRestore={(contact) => void restore(contact, () => {})}
                  hasMore={!!hasNextPage}
                  loadingMore={isFetchingNextPage}
                  onLoadMore={loadMore}
                  footer={t("showing", { shown: contacts.length, total })}
                />
              ) : (
                <>
                  <div className="md:hidden">
                    <ContactsList
                      contacts={contacts}
                      onOpen={open}
                      hasMore={!!hasNextPage}
                      loadingMore={isFetchingNextPage}
                      onLoadMore={loadMore}
                      footer={t("showing", { shown: contacts.length, total })}
                    />
                  </div>
                  <div className="hidden md:block">
                    <ContactsGrid
                      contacts={contacts}
                      selected={selected}
                      onSelectedChange={(next) =>
                        setSelected((current) =>
                          replaceVisibleSelection(current, selected, next),
                        )
                      }
                      sort={sort}
                      direction={direction ?? defaultDirection(sort)}
                      onSort={handleSort}
                      onOpen={open}
                      onOrganization={changeOrganization}
                      onUpdate={update}
                      onImportance={setImportance}
                      hasMore={!!hasNextPage}
                      loadingMore={isFetchingNextPage}
                      onLoadMore={loadMore}
                      footer={t("showing", { shown: contacts.length, total })}
                      search={search}
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {openId ? (
        <ContactPanel
          key={openId}
          contactId={openId}
          lists={lists.data ?? []}
          teammates={teammates}
          onClose={() => void setOpenId(null)}
          onCloseAutoFocus={restoreFocus}
          onOpenContact={open}
          onMerge={(group) => setDialog({ kind: "merge", contacts: group })}
        />
      ) : null}
      {dialog?.kind === "add" ? (
        <AddContactDialog
          listId={viewList?.kind === "manual" ? viewList.id : undefined}
          onClose={() => setDialog(null)}
          onCreated={(id) => {
            setDialog(null);
            open(id);
          }}
          onOpenExisting={(id) => {
            setDialog(null);
            open(id);
          }}
        />
      ) : null}
      {dialog?.kind === "import" ? (
        <ImportContactsDialog onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "linkedin" ? (
        <ImportLinkedInDialog onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "list" ? (
        <ContactListDialog
          list={dialog.list}
          smartFilter={smartFilter}
          onClose={() => setDialog(null)}
          onSaved={(list) => {
            setDialog(null);
            void refreshContacts(cache);
            if (!dialog.list) changeView(list.id);
          }}
        />
      ) : null}
      {dialog?.kind === "duplicates" ? (
        <DuplicatesDialog
          groups={duplicateGroups}
          capped={duplicatesCapped}
          onMerge={(group) =>
            setDialog({ kind: "merge", contacts: group, fromDuplicates: true })
          }
          onNotSame={(group) => void markNotSame(group)}
          onOpenContact={(id) => {
            setDialog(null);
            open(id);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "merge" ? (
        <MergeContactsDialog
          contacts={dialog.contacts}
          onClose={() =>
            setDialog(dialog.fromDuplicates ? { kind: "duplicates" } : null)
          }
          onMerged={(winner) => {
            toast.success(t("merged", { name: winner.name }));
            setSelected([]);
            if (dialog.fromDuplicates) {
              setDialog({ kind: "duplicates" });
              return;
            }
            setDialog(null);
            open(winner.id);
          }}
        />
      ) : null}
      <DeleteListDialog
        list={dialog?.kind === "deleteList" ? dialog.list : null}
        onClose={() => setDialog(null)}
        onDelete={(list) => void deleteList(list)}
      />
    </div>
  );
}

function viewKey(view: string): string {
  return isContactPreset(view) ? view : "list";
}
