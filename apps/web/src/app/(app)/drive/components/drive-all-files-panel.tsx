"use client";

import type {
  FileCollection,
  FileResource,
  WorkspaceLabel,
} from "@sokosumi/core-client";
import { isTranscribableRecording } from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  Captions,
  FileStack,
  FolderInput,
  Link2,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "use-debounce";
import {
  type CombineFile,
  DriveCombineDialog,
} from "@/app/drive/components/drive-combine-dialog";
import { DriveFileFilters } from "@/app/drive/components/drive-file-filters";
import { DriveFileRow } from "@/app/drive/components/drive-file-row";
import {
  DriveFileViewer,
  type DriveFileViewerFile,
} from "@/app/drive/components/drive-file-viewer";
import {
  childFolders,
  DriveFolderNav,
} from "@/app/drive/components/drive-folder-nav";
import { DriveFolderReadme } from "@/app/drive/components/drive-folder-readme";
import { DriveListSkeleton } from "@/app/drive/components/drive-list-skeleton";
import type { DriveShareItem } from "@/app/drive/components/drive-share-dialog";
import { PageSearchField } from "@/components/page-search-field";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChipRemoveButton } from "@/components/ui/chip-remove-button";
import { isDocumentFile } from "@/lib/documents/is-document";
import type { FilesViewMode } from "@/lib/ui-preferences/files-view-mode";
import { cn } from "@/lib/utils";
import {
  countActiveFileFilters,
  createFileCollection,
  decideSuggestion,
  deleteDriveUploads,
  deleteFileCollection,
  EMPTY_FILE_FILTERS,
  type FileSearchFilterState,
  type FileStore,
  fetchFileCollections,
  fetchFileSearchPage,
  fetchWorkspaceFolders,
  fetchWorkspaceLabels,
  updateFileCollection,
} from "@/lib/utils/file-search.client";

import {
  type DriveCatalogQueryParams,
  driveQueryKeys,
  invalidateDrive,
  splitDriveQueryKey,
} from "@/queries/drive";
import {
  useScopedInfiniteQuery,
  useScopedQuery,
} from "@/queries/scoped-queries";
import { foldLoadedFilePages } from "./drive-all-files-panel.utils";

import { DriveCollectionChip } from "./drive-collection-chip";

/**
 * All files: one search field over filenames, extracted text and confirmed
 * metadata, with filters, saved collections and bounded bulk editing.
 *
 * Three behaviours here are deliberate rather than incidental:
 *
 * - A superseded response never lands. Reads live in the Drive React Query
 *   cache keyed by store, query and filters, so a slow response for an earlier
 *   query or workspace cannot overwrite the active view.
 * - "Select all" means the result window the reader was shown, and the
 *   button says so. There is no selection of unseen matches.
 * - Counts describe this bounded window, never the corpus. When a retrieval
 *   budget was reached the list says more may match instead of inventing a
 *   total.
 */

const SEARCH_DEBOUNCE_MS = 250;

/**
 * One surface, two states: no query and no filter is browsing, anything else is
 * searching.
 *
 * Browsing shows the current folder — its folders and the files filed directly
 * in it. Searching shows results from the whole workspace and leaves the folder
 * out, so a query typed inside a folder is not silently limited to it. Clearing
 * the query returns to the folder the reader was in.
 */
function isBrowsing(query: string, filters: FileSearchFilterState): boolean {
  return (
    query.trim().length === 0 &&
    countActiveFileFilters({ ...filters, folder: "" }) === 0
  );
}

/** What the request should carry for the state the reader is in. */
function requestFor(query: string, filters: FileSearchFilterState) {
  const browsing = isBrowsing(query, filters);
  return {
    browsing,
    filters: browsing ? filters : { ...filters, folder: "" },
    sortBy: browsing
      ? ("name" as const)
      : query.trim()
        ? ("relevance" as const)
        : ("modified" as const),
    sortOrder: browsing ? ("asc" as const) : ("desc" as const),
  };
}

/** Types offered as one-tap chips; the popover still carries them all. */
const TYPE_CHIPS = ["document", "image", "data", "video", "audio"] as const;

export interface DriveAllFilesPanelProps {
  store: FileStore;
  viewMode: FilesViewMode;
  isMobile: boolean;
  /** The `q` the reader arrived with, from global search's "See all files". */
  initialQuery?: string;
  /**
   * The folder a `?folder=` deep link asked for, pre-applied as a facet.
   *
   * Those links used to open a folder browser that owned the whole page. They
   * still work, and now they narrow the catalog instead of replacing it.
   */
  initialFolder?: string;
  /**
   * The folder facet changed.
   *
   * The page head's folder actions — rename, move, delete — act on whichever
   * folder is narrowing the list, and they are the only surface left that can:
   * they used to live on the folder cards this catalog replaced. The page needs
   * to know which folder that is, and this is the whole of what it needs.
   */
  onFolderChange?: (folder: string) => void;
  /**
   * Controls for the folder the reader is standing in, shown beside the trail.
   * The page owns rename, move and delete, so it passes them in.
   */
  folderActions?: ReactNode;
  /** Listed with the root folders; see `DriveFolderNav`. */
  virtualFolder?: { label: string; onOpen: () => void };
  /** Folders that are data rooms, marked in the folder grid and trail. */
  dataRoomPaths?: readonly string[];
  /** Opens the link dialog for one uploaded file. */
  onShareFile?: (item: DriveShareItem) => void;
  /** Opens the move dialog for the ticked uploads. */
  onMoveFiles?: (files: { pathname: string; name: string }[]) => void;
  /**
   * The page's create controls (Upload, New folder), shown in an empty folder
   * or Workspace so the first step sits where the eye already is. The page
   * owns them because it owns the picker, the dialog and the target folder.
   */
  emptyActions?: ReactNode;
}

export function DriveAllFilesPanel({
  store,
  viewMode,
  isMobile,
  initialQuery = "",
  initialFolder = "",
  onFolderChange,
  folderActions,
  virtualFolder,
  dataRoomPaths,
  onShareFile,
  onMoveFiles,
  emptyActions,
}: DriveAllFilesPanelProps) {
  const t = useTranslations("App.Drive.Files");
  const queryClient = useQueryClient();

  // "See all files" in global search navigates to `/drive?view=all&q=…`.
  // The panel used to start empty and drop it, so the reader arrived at an
  // unfiltered list and had to retype what they had just typed.
  const [query, setQuery] = useState(initialQuery);
  const [appliedQuery, setAppliedQuery] = useState(initialQuery);
  const [filters, setFilters] = useState<FileSearchFilterState>({
    ...EMPTY_FILE_FILTERS,
    folder: initialFolder,
  });
  const [collectionBusy, setCollectionBusy] = useState(false);
  /** The collection whose new name has not saved yet. */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(
    null,
  );
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  /**
   * The file the reader opened in the viewer, if any.
   *
   * The name and type ride along with the id, so the viewer can choose how to
   * show it on the first frame.
   */
  const [openFile, setOpenFile] = useState<DriveFileViewerFile | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [combine, setCombine] = useState<{
    kind: "pdf" | "document";
    files: CombineFile[];
  } | null>(null);
  const combineButtonRef = useRef<HTMLButtonElement>(null);

  /**
   * The one way filters change, so a folder change cannot reach the list
   * without the page head hearing about it.
   *
   * Four things set filters — the filter sheet's Apply, a facet chip's X, Clear
   * filters, and loading a collection — and the folder actions in the page head
   * have to follow all four, not the one that was remembered.
   */
  const applyFilters = useCallback(
    (next: FileSearchFilterState) => {
      setFilters((current) => {
        if (current.folder !== next.folder) onFolderChange?.(next.folder);
        return next;
      });
    },
    [onFolderChange],
  );

  const lastSelectedIndexRef = useRef<number | null>(null);

  /**
   * A stable identity for the active store, used to reset local selection
   * state when the workspace changes.
   *
   * Not rendered. It used to also be written into an `sr-only` span with
   * a `data-testid`, which hides it from sight and not from assistive
   * technology — so a screen reader read the organisation id aloud as
   * part of the All files panel. Nothing in the repository ever
   * referenced that test id: it was a hook that shipped without its test.
   */
  const storeKey = `${store.scope}:${store.organizationId ?? ""}`;

  /**
   * A folder arriving from outside: a deep link, Back, or the page head having
   * just renamed or deleted the folder this list is narrowed to.
   *
   * `setFilters` and not `applyFilters`: the page is where this came from, so
   * telling it again would be an echo.
   */
  const [prevInitialFolder, setPrevInitialFolder] = useState(initialFolder);
  if (prevInitialFolder !== initialFolder) {
    setPrevInitialFolder(initialFolder);
    if (filters.folder !== initialFolder) {
      setFilters({ ...filters, folder: initialFolder });
    }
  }

  // Switching workspace is a different scope: drop selection and active
  // collection rather than letting one store's selection carry into another.
  const [prevStoreKey, setPrevStoreKey] = useState(storeKey);
  if (prevStoreKey !== storeKey) {
    setPrevStoreKey(storeKey);
    setSelectedIds([]);
    setActiveCollectionId(null);
  }

  const [prevSearchScope, setPrevSearchScope] = useState({
    appliedQuery,
    filters,
  });
  if (
    prevSearchScope.appliedQuery !== appliedQuery ||
    prevSearchScope.filters !== filters
  ) {
    setPrevSearchScope({ appliedQuery, filters });
    if (selectedIds.length > 0) {
      setSelectedIds([]);
    }
  }

  const debouncedSearch = useDebouncedCallback((value: string) => {
    setAppliedQuery(value);
  }, SEARCH_DEBOUNCE_MS);

  const request = requestFor(appliedQuery, filters);
  const catalogParams: DriveCatalogQueryParams = {
    query: appliedQuery.trim(),
    filters: request.filters,
    directOnly: request.browsing,
    sortBy: request.sortBy,
    sortOrder: request.sortOrder,
  };

  const searchQuery = useScopedInfiniteQuery({
    ...splitDriveQueryKey(driveQueryKeys.catalog(store, catalogParams)),
    queryFn: ({ pageParam, signal }) =>
      fetchFileSearchPage({
        store,
        query: catalogParams.query,
        filters: catalogParams.filters,
        directOnly: catalogParams.directOnly,
        sortBy: catalogParams.sortBy,
        sortOrder: catalogParams.sortOrder,
        cursor: pageParam,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.search.hasMore
        ? (lastPage.search.nextCursor ?? undefined)
        : undefined,
  });

  const foldersQuery = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.folders(store)),
    queryFn: ({ signal }) => fetchWorkspaceFolders({ store, signal }),
  });
  const folders = foldersQuery.data ?? [];

  /**
   * Two loads, reported separately, because they fail separately.
   *
   * These used to share a `Promise.all` and one `catch` that set
   * `collectionsState: "failed"`. So a labels outage was reported to the
   * reader as "collections unavailable", and Retry — which re-fetched
   * collections only — made the message disappear while the vocabulary was
   * still empty. The filter sheet then offered no categories and no tags,
   * and the reader had just been shown that everything recovered. A retry
   * that appears to work while half the data is still missing is worse
   * than an error that stays on screen.
   */
  const labelsQuery = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.labels(store)),
    queryFn: ({ signal }) => fetchWorkspaceLabels({ store, signal }),
  });
  const labels: WorkspaceLabel[] = labelsQuery.data ?? [];

  const collectionsQuery = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.collections(store)),
    queryFn: ({ signal }) => fetchFileCollections({ store, signal }),
  });
  const collections: FileCollection[] = collectionsQuery.data ?? [];

  const { items, meta, restarted } = foldLoadedFilePages(
    searchQuery.data?.pages ?? [],
  );
  const isEmptyError = searchQuery.isError && items.length === 0;
  const isLoadingList =
    searchQuery.isPending || (items.length === 0 && searchQuery.isFetching);
  const isRefreshingPageOne =
    searchQuery.isFetching && !searchQuery.isFetchingNextPage;

  const visibleItemIds = new Set(items.map((item) => item.id));
  const activeSelectedIds = selectedIds.filter((id) => visibleItemIds.has(id));

  function toggleRow(index: number, id: string, shiftKey: boolean) {
    setSelectedIds((current) => {
      const visible = current.filter((entry) => visibleItemIds.has(entry));
      if (
        shiftKey &&
        visible.length > 0 &&
        lastSelectedIndexRef.current !== null
      ) {
        const [from, to] = [lastSelectedIndexRef.current, index].sort(
          (a, b) => a - b,
        );
        const range = items.slice(from, to + 1).map((item) => item.id);
        return [...new Set([...visible, ...range])];
      }
      return visible.includes(id)
        ? visible.filter((entry) => entry !== id)
        : [...visible, id];
    });
    lastSelectedIndexRef.current = index;
  }

  /** What a collection stores: the filters, plus the query that shaped them. */
  function currentDefinition(
    applied: FileSearchFilterState = filters,
  ): Record<string, unknown> {
    return { ...applied, query: appliedQuery };
  }

  /**
   * Take one label off one row, and offer the way back in the same breath.
   *
   * A dismissal is two writes: the label is rejected, and a tombstone bars the
   * model from proposing it again. The only code that ever cleared that
   * tombstone was the manual metadata edit, which is gone — so without the
   * Undo below, a misclick here was permanent and silent. The toast is the
   * only place the reader is still looking when it matters.
   */
  async function dismissLabel(item: FileResource, labelId: string) {
    let restore: (() => Promise<void>) | null = null;
    try {
      const updated = await decideSuggestion({
        store,
        resourceId: item.id,
        suggestionId: labelId,
        decision: "reject",
        expectedMetadataRevision: item.metadataRevision,
      });
      restore = async () => {
        await decideSuggestion({
          store,
          resourceId: item.id,
          suggestionId: labelId,
          decision: "restore",
          // The revision the dismissal produced, not the one it consumed.
          expectedMetadataRevision: updated.metadataRevision,
        });
        void invalidateDrive(queryClient, store);
      };
      void invalidateDrive(queryClient, store);
    } catch {
      toast.error(t("tagRemoveFailed"));
      return;
    }

    toast.success(t("tagRemoved"), {
      action: {
        label: t("undo"),
        onClick: () => {
          void restore?.().catch(() => toast.error(t("tagRestoreFailed")));
        },
      },
    });
  }

  async function saveCollection(applied: FileSearchFilterState = filters) {
    const name = window.prompt(t("collectionNamePrompt"))?.trim();
    if (!name) return;

    setCollectionBusy(true);
    try {
      // The same `store` the list uses. Saving into one scope and listing
      // from another is how an author cannot see what they just saved.
      const created = await createFileCollection({
        store,
        name,
        // Passed in, not read back from state: the filter footer applies its
        // draft and saves in one gesture, and `filters` has not caught up yet.
        definition: currentDefinition(applied),
      });
      setActiveCollectionId(created.id);
      void invalidateDrive(queryClient, store);
      toast.success(t("collectionSaved", { name }));
    } catch {
      toast.error(t("collectionSaveFailed"));
    } finally {
      setCollectionBusy(false);
    }
  }

  async function resaveCollection(collection: FileCollection) {
    setCollectionBusy(true);
    try {
      await updateFileCollection({
        store,
        collectionId: collection.id,
        definition: currentDefinition(),
      });
      void invalidateDrive(queryClient, store);
      toast.success(t("collectionUpdated", { name: collection.name }));
    } catch {
      toast.error(t("collectionSaveFailed"));
    } finally {
      setCollectionBusy(false);
    }
  }

  async function renameCollection(collection: FileCollection) {
    const name = window
      .prompt(t("collectionNamePrompt"), collection.name)
      ?.trim();
    if (!name || name === collection.name) return;

    // Still busy during the save, so two renames cannot pass each other.
    setCollectionBusy(true);
    setRenamingId(collection.id);
    try {
      await updateFileCollection({
        store,
        collectionId: collection.id,
        name,
      });
      void invalidateDrive(queryClient, store);
    } catch {
      toast.error(t("collectionRenameFailed", { name: collection.name }));
    } finally {
      setRenamingId(null);
      setCollectionBusy(false);
    }
  }

  async function removeCollection(collection: FileCollection) {
    setCollectionBusy(true);
    try {
      await deleteFileCollection({ store, collectionId: collection.id });
      if (activeCollectionId === collection.id) {
        setActiveCollectionId(null);
      }
      void invalidateDrive(queryClient, store);
    } catch {
      toast.error(t("collectionDeleteFailed", { name: collection.name }));
    } finally {
      setCollectionBusy(false);
    }
  }

  // The folder is the trail's job, not a filter chip's, so it does not count.
  const activeFilterCount = countActiveFileFilters({ ...filters, folder: "" });
  const labelName = (id: string) =>
    labels.find((label) => label.id === id)?.displayName ?? id;

  /**
   * What is narrowing the list right now, each with the way to turn it off.
   *
   * One line, and absent entirely when nothing is applied. The page used to
   * carry a collections shelf, a result-window count and a bulk control in
   * this space whether or not the reader had done anything, so the first file
   * row sat below the fold on a list of ten files.
   */
  // Only uploads can be deleted here: task outputs belong to their task.
  const deletableSelection = items.filter(
    (item) => activeSelectedIds.includes(item.id) && item.pathname !== null,
  );

  // Combine is offered only when every selected row is an uploaded PDF, so
  // the dialog never has to explain what it left out.
  const combinableCount =
    deletableSelection.length === activeSelectedIds.length &&
    deletableSelection.length >= 2 &&
    deletableSelection.length <= 20;
  const combinable =
    combinableCount &&
    deletableSelection.every((item) => item.mimeType === "application/pdf");
  // Same rule for Documents: every selected row a Markdown or text upload.
  const combinableDocuments =
    combinableCount && deletableSelection.every(isDocumentFile);
  const combineSelection = (kind: "pdf" | "document") =>
    setCombine({
      kind,
      files: deletableSelection.flatMap((item) =>
        item.pathname
          ? [{ pathname: item.pathname, name: item.displayName }]
          : [],
      ),
    });

  async function deleteSelected() {
    const targets = deletableSelection;
    if (targets.length === 0) return;

    setBulkBusy(true);
    try {
      const failedPathnames = await deleteDriveUploads(
        targets.flatMap((item) => (item.pathname ? [item.pathname] : [])),
      );
      const failedSet = new Set(failedPathnames);
      const failedIds = targets
        .filter((item) => failedSet.has(item.pathname ?? ""))
        .map((item) => item.id);
      const deletedTargets = targets.filter(
        (item) => !failedSet.has(item.pathname ?? ""),
      );

      setConfirmDeleteOpen(false);
      // Core can remove a blob and then fail, so invalidate after every
      // non-empty attempt; drop confirmed deletes from loaded lists at once.
      const deletedIds = deletedTargets.flatMap((item) =>
        item.pathname ? [item.id, item.pathname] : [item.id],
      );
      void invalidateDrive(
        queryClient,
        store,
        deletedIds.length > 0 ? { deletedIds } : undefined,
      );

      if (failedIds.length === 0) {
        setSelectedIds([]);
        toast.success(t("bulkDeleted", { count: deletedTargets.length }));
      } else {
        // The failed rows stay selected, so trying again is one click.
        setSelectedIds(failedIds);
        toast.warning(
          t("bulkDeletePartial", {
            deleted: deletedTargets.length,
            failed: failedIds.length,
          }),
        );
      }
    } finally {
      setBulkBusy(false);
    }
  }

  const appliedFacets: { key: string; label: string; remove: () => void }[] = [
    // On a phone the type chips live in the Filters sheet, so the applied
    // types show here instead.
    ...(isMobile ? filters.typeFamilies : []).map((family) => ({
      key: `type:${family}`,
      label: t(`type.${family}`),
      remove: () =>
        setFilters((current) => ({
          ...current,
          typeFamilies: current.typeFamilies.filter(
            (entry) => entry !== family,
          ),
        })),
    })),
    ...filters.categoryLabelIds.map((id) => ({
      key: `category:${id}`,
      label: labelName(id),
      remove: () =>
        setFilters((current) => ({
          ...current,
          categoryLabelIds: current.categoryLabelIds.filter(
            (entry) => entry !== id,
          ),
        })),
    })),
    ...filters.tagLabelIds.map((id) => ({
      key: `tag:${id}`,
      label: labelName(id),
      remove: () =>
        setFilters((current) => ({
          ...current,
          tagLabelIds: current.tagLabelIds.filter((entry) => entry !== id),
        })),
    })),
    ...filters.sourceKinds.map((kind) => ({
      key: `source:${kind}`,
      label: t(`source.${kind}` as "source.DRIVE_UPLOAD"),
      remove: () =>
        setFilters((current) => ({
          ...current,
          sourceKinds: current.sourceKinds.filter((entry) => entry !== kind),
        })),
    })),
    ...filters.extractionStates.map((state) => ({
      key: `status:${state}`,
      label: t(`status.${state}` as "status.INDEXED"),
      remove: () =>
        setFilters((current) => ({
          ...current,
          extractionStates: current.extractionStates.filter(
            (entry) => entry !== state,
          ),
        })),
    })),
  ];

  const [onlySelected] =
    activeSelectedIds.length === 1 && deletableSelection.length === 1
      ? deletableSelection
      : [];
  const transcribable =
    onlySelected?.pathname &&
    isTranscribableRecording(onlySelected.mimeType, onlySelected.displayName)
      ? onlySelected
      : null;

  const browsing = request.browsing;
  const selectionCount = activeSelectedIds.length;

  return (
    <div className="flex flex-col gap-4" data-testid="drive-all-files">
      <DriveFileViewer
        file={openFile}
        store={store}
        onClose={() => setOpenFile(null)}
      />

      <form
        role="search"
        className="flex flex-wrap items-center justify-between gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          debouncedSearch.cancel();
          setAppliedQuery(query);
        }}
      >
        <PageSearchField
          className="min-w-0 flex-1 @3xl:max-w-xs"
          inputClassName="h-8"
          enterKeyHint="search"
          value={query}
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchLabel")}
          clearLabel={t("searchClear")}
          maxLength={1000}
          data-testid="drive-all-files-search"
          // The browser's own clear control is inconsistent and hidden in
          // some engines; ours is always the same and always there.
          onValueChange={(next) => {
            setQuery(next);
            if (!next) {
              debouncedSearch.cancel();
              setAppliedQuery("");
            } else {
              debouncedSearch(next);
            }
          }}
        />

        {/**
         * The types, one tap each — sitting inline with search and Filter so
         * the workspace toolbar stays one calm row instead of stacking strips.
         */}
        <div
          className={cn(
            "flex flex-wrap items-center gap-0.5",
            isMobile && "hidden",
          )}
          role="group"
          aria-label={t("filterType")}
          data-testid="drive-all-files-types"
        >
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={cn(
              "h-8 rounded-md px-2.5 text-xs",
              filters.typeFamilies.length === 0
                ? "bg-quinary text-foreground font-medium"
                : "text-muted-foreground hover:text-foreground",
            )}
            aria-pressed={filters.typeFamilies.length === 0}
            onClick={() => applyFilters({ ...filters, typeFamilies: [] })}
          >
            {t("typeAll")}
          </Button>
          {TYPE_CHIPS.map((family) => {
            const pressed = filters.typeFamilies.includes(family);
            return (
              <Button
                key={family}
                type="button"
                size="sm"
                variant="ghost"
                className={cn(
                  "h-8 rounded-md px-2.5 text-xs",
                  pressed
                    ? "bg-quinary text-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )}
                aria-pressed={pressed}
                onClick={() =>
                  applyFilters({
                    ...filters,
                    typeFamilies: pressed
                      ? filters.typeFamilies.filter((entry) => entry !== family)
                      : [...filters.typeFamilies, family],
                  })
                }
              >
                {t(`type.${family}`)}
              </Button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {isMobile ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11 gap-2"
              onClick={() => setFilterSheetOpen(true)}
            >
              <SlidersHorizontal className="size-4" />
              {activeFilterCount > 0
                ? t("filterButtonWithCount", { count: activeFilterCount })
                : t("filterButton")}
            </Button>
          ) : null}

          <DriveFileFilters
            filters={filters}
            labels={labels}
            onApply={applyFilters}
            onSaveCollection={(applied) => void saveCollection(applied)}
            hasQuery={appliedQuery.trim().length > 0}
            saveDisabled={collectionBusy}
            sheetOpen={filterSheetOpen}
            onSheetOpenChange={setFilterSheetOpen}
            hideDesktopTrigger={isMobile}
          />
        </div>

        {labelsQuery.isError ? (
          // Named for what actually failed, with a retry that retries it.
          <span className="text-muted-foreground flex basis-full items-center gap-2 text-xs">
            {t("labelsUnavailable")}
            <button
              type="button"
              className="underline underline-offset-2"
              onClick={() => void labelsQuery.refetch()}
            >
              {t("retry")}
            </button>
          </span>
        ) : null}
      </form>

      {browsing ? (
        <DriveFolderNav
          folders={folders}
          current={filters.folder}
          onSelect={(folder) => applyFilters({ ...filters, folder })}
          actions={filters.folder ? folderActions : null}
          virtualFolder={virtualFolder}
          roomPaths={dataRoomPaths}
          roomHint={t(
            store.scope === "org" ? "dataRoomAccessOrg" : "dataRoomAccess",
          )}
        />
      ) : null}

      {browsing ? (
        <DriveFolderReadme
          store={store}
          folder={filters.folder}
          onOpen={(file) =>
            setOpenFile({
              id: file.id,
              displayName: file.displayName,
              mimeType: file.mimeType,
              sizeBytes: file.sizeBytes,
              pathname: file.pathname,
            })
          }
        />
      ) : null}

      {appliedFacets.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2"
          data-testid="drive-all-files-facets"
        >
          {appliedFacets.map((facet) => (
            <Badge
              key={facet.key}
              variant="secondary"
              className="gap-1 overflow-visible py-0 pe-0"
            >
              <span className="truncate" title={facet.label}>
                {facet.label}
              </span>
              <ChipRemoveButton
                aria-label={t("removeTag", { name: facet.label })}
                onClick={facet.remove}
              />
            </Badge>
          ))}
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              applyFilters({ ...EMPTY_FILE_FILTERS, folder: filters.folder })
            }
          >
            {t("filterClear")}
          </Button>
        </div>
      ) : null}

      {/**
       * The saved-collections shelf, when there is a collection to show.
       *
       * It used to render unconditionally, so a reader who had never saved
       * anything — every reader, in a database with zero collections — got a
       * bookmark icon and "No saved collections yet" between the search box
       * and their files. An empty shelf is not a feature discovery surface, it
       * is a row of pixels in the way. Saving moved into the filter footer,
       * where the thing being saved is assembled.
       *
       * A failed load still says so: "you have none" and "we could not tell"
       * look identical otherwise, and only one of them is worth retrying.
       */}
      {collectionsQuery.isError || collections.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Bookmark className="text-muted-foreground size-4" aria-hidden />

          {collectionsQuery.isError ? (
            <span className="text-muted-foreground flex items-center gap-2 text-xs">
              {t("collectionsUnavailable")}
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => void collectionsQuery.refetch()}
              >
                {t("retry")}
              </button>
            </span>
          ) : (
            collections.map((collection) => (
              <DriveCollectionChip
                key={collection.id}
                collection={collection}
                active={activeCollectionId === collection.id}
                disabled={collectionBusy}
                saving={renamingId === collection.id}
                onOpen={() => {
                  const definition = collection.definition as Partial<
                    FileSearchFilterState & { query?: string }
                  >;
                  applyFilters({ ...EMPTY_FILE_FILTERS, ...definition });
                  setQuery(definition.query ?? "");
                  setAppliedQuery(definition.query ?? "");
                  setActiveCollectionId(collection.id);
                }}
                onResave={() => void resaveCollection(collection)}
                onRename={() => void renameCollection(collection)}
                onDelete={() => void removeCollection(collection)}
              />
            ))
          )}
        </div>
      ) : null}

      {/**
       * What the list is, in the reader's words, and only when there is
       * something to say.
       *
       * This said "Showing 10 of 10 in this result window" to a reader who had
       * not searched for anything. "Result window" is our word for our
       * pagination; a count of everything they own is not news. So: a count of
       * matches when they asked a question, the truncation warning only when
       * retrieval actually hit a budget, and silence otherwise. It stays an
       * `aria-live` region either way, because a screen reader has no other way
       * to learn that a list it is standing in just changed.
       */}
      <p
        className="text-muted-foreground text-xs empty:hidden"
        aria-live="polite"
        data-testid="drive-all-files-status"
      >
        {isLoadingList
          ? t("statusLoading")
          : isEmptyError
            ? ""
            : meta
              ? [
                  appliedQuery.trim().length > 0 || activeFilterCount > 0
                    ? t("statusMatches", { count: items.length })
                    : null,
                  meta.truncated ? t("statusTruncated") : null,
                  meta.indexCoverage.processing > 0
                    ? t("statusProcessing", {
                        count: meta.indexCoverage.processing,
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" \u00b7 ")
              : ""}
      </p>

      {selectionCount > 0 ? (
        <div className="bg-card-background flex flex-wrap items-center gap-2 rounded-lg border p-2">
          {/* Ghost buttons' inset, so wrapped rows share one left edge. */}
          <span className="px-2.5 text-sm font-medium">
            {t("bulkSelected", { count: selectionCount })}
          </span>
          {onMoveFiles && deletableSelection.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={bulkBusy}
              onClick={() =>
                onMoveFiles(
                  deletableSelection.flatMap((item) =>
                    item.pathname
                      ? [{ pathname: item.pathname, name: item.displayName }]
                      : [],
                  ),
                )
              }
            >
              <FolderInput aria-hidden className="size-4" />
              {t("bulkMove")}
            </Button>
          ) : null}
          {combinable ? (
            <Button
              ref={combineButtonRef}
              size="sm"
              variant="ghost"
              disabled={bulkBusy}
              onClick={() => combineSelection("pdf")}
            >
              <FileStack aria-hidden className="size-4" />
              {t("bulkCombinePdf")}
            </Button>
          ) : null}
          {combinableDocuments ? (
            <Button
              ref={combineButtonRef}
              size="sm"
              variant="ghost"
              disabled={bulkBusy}
              onClick={() => combineSelection("document")}
            >
              <FileStack aria-hidden className="size-4" />
              {t("bulkCombineDocuments")}
            </Button>
          ) : null}
          {transcribable ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setOpenFile({
                  id: transcribable.id,
                  displayName: transcribable.displayName,
                  mimeType: transcribable.mimeType,
                  sizeBytes: transcribable.sizeBytes,
                  pathname: transcribable.pathname,
                })
              }
            >
              <Captions aria-hidden className="size-4" />
              {t("bulkTranscribe")}
            </Button>
          ) : null}
          {onShareFile &&
          activeSelectedIds.length === 1 &&
          deletableSelection.length === 1 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const [file] = deletableSelection;
                onShareFile({
                  target: { kind: "file", resourceId: file.id },
                  name: file.displayName,
                });
              }}
            >
              <Link2 aria-hidden className="size-4" />
              {t("bulkShare")}
            </Button>
          ) : null}
          {deletableSelection.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-semantic-destructive"
              disabled={bulkBusy}
              onClick={() => setConfirmDeleteOpen(true)}
            >
              <Trash2 aria-hidden className="size-4" />
              {t("bulkDelete")}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSelectedIds([]);
            }}
          >
            {t("bulkClear")}
          </Button>
        </div>
      ) : null}

      <DriveCombineDialog
        kind={combine?.kind ?? "pdf"}
        files={combine?.files ?? null}
        onCreated={() => {
          setSelectedIds([]);
          void invalidateDrive(queryClient, store);
        }}
        onOpenChange={(open) => {
          if (open) return;
          setCombine(null);
        }}
        onCloseFocus={() => combineButtonRef.current?.focus()}
      />

      <AlertDialog
        open={confirmDeleteOpen}
        onOpenChange={(open) => {
          if (!bulkBusy) setConfirmDeleteOpen(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("bulkDeleteTitle", { count: deletableSelection.length })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deletableSelection.length < activeSelectedIds.length
                ? t("bulkDeleteDescriptionSkipsTaskFiles")
                : t("bulkDeleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkBusy}>
              {t("bulkDeleteCancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
              loading={bulkBusy}
              onClick={(event) => {
                event.preventDefault();
                void deleteSelected();
              }}
            >
              {t("bulkDelete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {isLoadingList ? (
        <DriveListSkeleton viewMode={viewMode} />
      ) : isEmptyError ? (
        <div
          className="bg-card-background rounded-lg border p-6 text-center text-sm"
          role="alert"
        >
          <p>{t("searchError")}</p>
          <Button
            className="mt-3"
            variant="outline"
            onClick={() => void searchQuery.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : items.length === 0 &&
        browsing &&
        childFolders(folders, filters.folder).length >
          0 ? null : items.length === 0 ? (
        <div className="bg-card-background motion-safe:animate-in motion-safe:fade-in-0 duration-200 rounded-lg border p-10 text-center">
          <p className="text-sm font-medium">
            {appliedQuery || activeFilterCount > 0
              ? t("noMatchesTitle")
              : filters.folder
                ? t("folderEmptyTitle")
                : t("emptyTitle")}
          </p>
          <p className="text-muted-foreground mt-1 text-sm">
            {appliedQuery || activeFilterCount > 0
              ? t("noMatchesDescription")
              : t("emptyDescription")}
          </p>
          {activeFilterCount > 0 ? (
            <Button
              className="mt-3"
              variant="outline"
              onClick={() => applyFilters({ ...EMPTY_FILE_FILTERS })}
            >
              {t("filterClear")}
            </Button>
          ) : appliedQuery || !emptyActions ? null : (
            <div
              className="mt-4 flex flex-wrap justify-center gap-2"
              data-testid="drive-empty-actions"
            >
              {emptyActions}
            </div>
          )}
        </div>
      ) : (
        <>
          {/**
           * No "Select this page" strip above the list.
           *
           * It was a bulk control offered before there was a selection to act
           * on, in the space between the search box and the first file. A
           * selection starts by ticking a row; the bulk bar then offers the
           * rest of the window, which is the only point at which "all of them"
           * means anything.
           */}
          <div
            className={cn(
              "bg-card-background rounded-xl",
              viewMode === "grid" ? "p-3" : "p-1.5",
            )}
          >
            <ul
              className={cn(
                viewMode === "grid"
                  ? "grid grid-cols-1 gap-3 @xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4"
                  : "divide-border bg-background divide-y overflow-hidden rounded-lg border border-border",
              )}
            >
              {items.map((item, index) => (
                <DriveFileRow
                  key={item.id}
                  item={item}
                  viewMode={viewMode}
                  selected={activeSelectedIds.includes(item.id)}
                  hasSelection={selectionCount > 0}
                  onToggle={(shiftKey) => toggleRow(index, item.id, shiftKey)}
                  onOpen={
                    // A Markdown or text file opens as a Document: the row's own
                    // link goes there, so no sheet.
                    isDocumentFile(item)
                      ? undefined
                      : () =>
                          setOpenFile({
                            id: item.id,
                            displayName: item.displayName,
                            mimeType: item.mimeType,
                            sizeBytes: item.sizeBytes,
                            pathname: item.pathname,
                          })
                  }
                  onDismissLabel={(label) => void dismissLabel(item, label.id)}
                />
              ))}
            </ul>
          </div>

          {restarted ? (
            /**
             * Beside Load more, because that is where the surprise
             * happens. Deliberately plain: nothing about the reader's
             * files changed, only our bookmark into them, so this is not
             * an error and does not say so.
             */
            <p
              className="text-muted-foreground text-center text-xs"
              data-testid="drive-all-files-restarted"
            >
              {t("statusRestarted")}
            </p>
          ) : null}

          {searchQuery.isError ? (
            <div
              className="flex items-center justify-center gap-2 text-sm"
              role="alert"
            >
              <span className="text-muted-foreground">{t("searchError")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={
                  searchQuery.isFetchNextPageError
                    ? searchQuery.isFetchingNextPage
                    : isRefreshingPageOne
                }
                disabled={
                  searchQuery.isFetchNextPageError && isRefreshingPageOne
                }
                onClick={() =>
                  void (searchQuery.isFetchNextPageError
                    ? searchQuery.fetchNextPage({ cancelRefetch: false })
                    : searchQuery.refetch())
                }
              >
                {t("retry")}
              </Button>
            </div>
          ) : searchQuery.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              className="self-center"
              loading={searchQuery.isFetchingNextPage}
              disabled={isRefreshingPageOne}
              onClick={() =>
                void searchQuery.fetchNextPage({ cancelRefetch: false })
              }
            >
              {t("loadMore")}
            </Button>
          ) : meta?.truncated ? (
            <p className="text-muted-foreground text-center text-xs">
              {t("statusTruncated")}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
