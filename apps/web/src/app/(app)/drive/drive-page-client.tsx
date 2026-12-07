"use client";

import type {
  DriveItem,
  DriveTasksListItem,
  FileResource,
} from "@sokosumi/core-client";
import {
  deleteDriveFilesDelete,
  deleteDriveFoldersDelete,
  patchDriveFilesMove,
  patchDriveFilesRename,
  patchDriveFoldersRename,
  postDriveFolders,
  postDriveTasksCopy,
} from "@sokosumi/core-client";
import { getExtensionFromUrl } from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  FileUp,
  Folder,
  FolderInput,
  FolderPlus,
  Folders,
  FolderUp,
  Link2,
  ListFilter,
  LockKeyhole,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Trash2,
  Upload,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import {
  parseAsArrayOf,
  parseAsBoolean,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";
import { type ReactElement, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useDebouncedCallback } from "use-debounce";
import { RoomFileDropZone } from "@/app/chat/components/room-file-drop-zone";
import { ListMobileCreateFab } from "@/app/components/list-mobile-create-fab";
import { LIST_MOBILE_CREATE_FAB_CLEARANCE } from "@/app/components/mobile-create-fab-geometry";
import { useSelectedScopeProject } from "@/app/components/project-scope/use-scope-projects";
import { focusChatgptImportReturn } from "@/app/drive/components/chatgpt-import-focus";
import { DriveAllFilesPanel } from "@/app/drive/components/drive-all-files-panel";
import { DriveChatgptImportDialog } from "@/app/drive/components/drive-chatgpt-import-dialog";
import { DriveCmoProjectBanner } from "@/app/drive/components/drive-cmo-project-banner";
import {
  DriveDataRoomDialog,
  type DriveDataRoomFolder,
} from "@/app/drive/components/drive-data-room-dialog";
import { contentUrl } from "@/app/drive/components/drive-file-preview";
import {
  DriveFileViewer,
  type DriveFileViewerFile,
} from "@/app/drive/components/drive-file-viewer";
import { DriveFolderDownloadButton } from "@/app/drive/components/drive-folder-download-button";
import {
  DriveFilePreview,
  DriveItemCard,
  DriveItemName,
  driveItemActivation,
  forcedDownloadUrl,
} from "@/app/drive/components/drive-item-card";
import { DriveLinkSheetDialog } from "@/app/drive/components/drive-link-sheet-dialog";
import { DriveListSkeleton } from "@/app/drive/components/drive-list-skeleton";
import { DriveRecentsPanel } from "@/app/drive/components/drive-recents-panel";
import { DriveRecentsTagFilter } from "@/app/drive/components/drive-recents-tag-filter";
import {
  DriveShareDialog,
  type DriveShareItem,
} from "@/app/drive/components/drive-share-dialog";
import {
  DriveSortControl,
  DriveSortMenuItems,
} from "@/app/drive/components/drive-sort-control";
import { DriveTasksFilters } from "@/app/drive/components/drive-tasks-filters";
import {
  DRIVE_FILE_TYPE_ICON_CLASS,
  driveItemIconWellClass,
  driveItemMetaDesktopClass,
  driveItemMetaMobileClass,
  driveItemsListClass,
  driveItemsPanelClass,
} from "@/app/drive/components/drive-view-layout";
import {
  type DrivePrimaryView,
  DriveViewTabs,
} from "@/app/drive/components/drive-view-tabs";
import { PROJECTS_LIST_CARD_MIN_H_CLASS } from "@/app/projects/constants";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FileTypeIcon } from "@/components/ui/file-icon";
import { Input } from "@/components/ui/input";
import { ListGridViewSwitch } from "@/components/ui/list-grid-view-switch";
import { getEnvPublicConfig } from "@/config/env.public";
import { useDriveOrganizationName } from "@/hooks/effects/use-drive-organization-name";
import { useDriveWorkspaceSwitchUrlReset } from "@/hooks/effects/use-drive-workspace-switch-url-reset";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useIsMobile } from "@/hooks/effects/use-mobile";
import { useSession } from "@/lib/auth/auth.client";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { isDocumentFile } from "@/lib/documents/is-document";
import {
  effectiveFilesViewMode,
  type FilesViewMode,
  serializeFilesViewModeCookie,
} from "@/lib/ui-preferences/files-view-mode";
import { cn } from "@/lib/utils";
import { dataRoomOf, fetchDataRooms } from "@/lib/utils/data-room.client";
import {
  driveStoreForActiveWorkspace,
  driveWorkspaceRootLabel,
  listDriveItems,
} from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  isDuplicateResourceError,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import {
  type DriveDropRead,
  type DriveUploadEntry,
  driveDropEntries,
  driveUploadEntries,
  planDriveFolderUpload,
} from "@/lib/utils/drive-folder-upload";
import { fetchDriveTasksPage } from "@/lib/utils/drive-tasks-list.client";
import {
  EMPTY_FILE_FILTERS,
  type FileSearchFilterState,
  type FileStore,
  fetchFileSearchPage,
  fetchWorkspaceFolders,
} from "@/lib/utils/file-search.client";
import {
  FILES_SORT_BY_VALUES,
  FILES_SORT_ORDER_VALUES,
  type FilesSortSelection,
  filesSortUrlValues,
  parseFilesSortSelection,
  toDriveListSortQuery,
} from "@/lib/utils/files-sort";
import { formatBytes } from "@/lib/utils/format-bytes";
import {
  driveQueryKeys,
  type InvalidateDriveOptions,
  invalidateDrive,
  splitDriveQueryKey,
} from "@/queries/drive";
import {
  useScopedInfiniteQuery,
  useScopedQuery,
} from "@/queries/scoped-queries";
import { driveNavParams } from "./drive-nav-params";

const filesSortByParser = parseAsStringLiteral([...FILES_SORT_BY_VALUES]);
const filesSortOrderParser = parseAsStringLiteral([...FILES_SORT_ORDER_VALUES]);

type ExploreItem =
  | ({ kind: "blob-file" | "blob-folder" } & DriveItem)
  | { kind: "tasks-root" }
  | ({
      kind: "task-project" | "task-no-project" | "task" | "task-file";
    } & DriveTasksListItem);

interface DrivePageClientProps {
  defaultFilesViewMode: FilesViewMode;
}

interface DrivePageWorkspaceProps {
  activeOrganizationId: string | null;
  defaultFilesViewMode: FilesViewMode;
}

export function DrivePageClient({
  defaultFilesViewMode,
}: DrivePageClientProps): ReactElement {
  const { data: session } = useSession();
  const isMobile = useIsMobile();
  // Unknown session is not personal. Hold the last known workspace so a
  // pending refetch cannot switch the list query to `{ scope: "me" }`.
  const workspaceFromSession = session
    ? (session.session.activeOrganizationId ?? null)
    : undefined;
  const workspaceIdRef = useRef(workspaceFromSession);
  if (workspaceFromSession !== undefined) {
    workspaceIdRef.current = workspaceFromSession;
  }
  const activeOrganizationId = workspaceIdRef.current;
  const router = useRouter();
  const searchParams = useSearchParams();
  const skeletonViewMode = effectiveFilesViewMode(
    defaultFilesViewMode,
    isMobile,
  );

  useDriveWorkspaceSwitchUrlReset(activeOrganizationId, router, searchParams);

  if (activeOrganizationId === undefined) {
    return (
      <div className={cn("w-full", LIST_MOBILE_CREATE_FAB_CLEARANCE)}>
        <DriveListSkeleton viewMode={skeletonViewMode} />
      </div>
    );
  }

  return (
    <DrivePageWorkspace
      activeOrganizationId={activeOrganizationId}
      defaultFilesViewMode={defaultFilesViewMode}
    />
  );
}

function DrivePageWorkspace({
  activeOrganizationId,
  defaultFilesViewMode,
}: DrivePageWorkspaceProps): ReactElement {
  const t = useTranslations("App.Drive");
  const tDocuments = useTranslations("App.Documents");
  const formatter = useFormatter();
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [driveNavQuery, setDriveNavQuery] = useQueryStates({
    view: parseAsString,
    folder: parseAsString,
    projectId: parseAsString,
    taskId: parseAsString,
    assigneeId: parseAsString,
    sortBy: filesSortByParser,
    sortOrder: filesSortOrderParser,
    archived: parseAsBoolean.withDefault(false),
    tags: parseAsArrayOf(parseAsString).withDefault([]),
  });
  const [uploading, setUploading] = useState(false);
  const uploadBusyRef = useRef(false);
  /**
   * The empty state's New folder, which opened the dialog. The dialog has no
   * Radix trigger, so focus goes back here by hand; a created folder replaces
   * the empty state, so then it goes to the catalog's search field.
   */
  const folderDialogOpenerRef = useRef<HTMLElement | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [filesViewMode, setFilesViewMode] =
    useState<FilesViewMode>(defaultFilesViewMode);
  const isMobile = useIsMobile();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [shareItem, setShareItem] = useState<DriveShareItem | null>(null);
  const [dataRoomFolder, setDataRoomFolder] =
    useState<DriveDataRoomFolder | null>(null);
  const [itemToDelete, setItemToDelete] = useState<DriveItem | null>(null);
  /**
   * Which folder is narrowing the catalog, if any.
   *
   * Folder rename, move and delete used to live on the folder cards in the grid
   * the catalog replaced, and nowhere else in the product. They are in the page
   * head's actions menu now and they act on this — so the catalog reports its
   * facet up rather than the page reading the URL, which the reader changes from
   * inside the filter sheet without the URL being involved.
   *
   * Seeded from `?folder=` so a deep link arrives with the facet applied.
   */
  const [facetFolder, setFacetFolder] = useState(
    () => searchParams.get("folder") ?? "",
  );
  const [createFolderDialogOpen, setCreateFolderDialogOpen] = useState(false);
  const [linkSheetDialogOpen, setLinkSheetDialogOpen] = useState(false);
  const [chatgptImportOpen, setChatgptImportOpen] = useState(false);
  // The menu button that opened the ChatGPT import, focused again on close.
  const chatgptOpenerRef = useRef<HTMLButtonElement | null>(null);
  const uploadMenuButtonRef = useRef<HTMLButtonElement>(null);
  const moreActionsButtonRef = useRef<HTMLButtonElement>(null);
  const viewHeaderRef = useRef<HTMLDivElement>(null);
  function openChatgptImport(opener: HTMLButtonElement | null) {
    chatgptOpenerRef.current = opener;
    setChatgptImportOpen(true);
  }
  const [newFolderName, setNewFolderName] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [snapshotFolder, setSnapshotFolder] = useState<string | null>(null);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [itemToMove, setItemToMove] = useState<DriveItem | null>(null);
  /** Files ticked in the catalog, moved together. */
  const [filesToMove, setFilesToMove] = useState<
    { pathname: string; name: string }[]
  >([]);
  const [moveNewFolderName, setMoveNewFolderName] = useState("");
  const [selectedDestination, setSelectedDestination] = useState<string | null>(
    null,
  );
  const [movingItem, setMovingItem] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [uiWorkspaceId, setUiWorkspaceId] = useState(activeOrganizationId);
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);
  const [tasksFilterSheetOpen, setTasksFilterSheetOpen] = useState(false);
  const [taskFileToCopy, setTaskFileToCopy] =
    useState<DriveTasksListItem | null>(null);
  const [copying, setCopying] = useState(false);
  const [openProjectFile, setOpenProjectFile] =
    useState<DriveFileViewerFile | null>(null);

  const debouncedSetSearchQuery = useDebouncedCallback((value: string) => {
    setDebouncedSearchQuery(value);
  }, getEnvPublicConfig().NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME);

  if (uiWorkspaceId !== activeOrganizationId) {
    setUiWorkspaceId(activeOrganizationId);
    // Another workspace's folder cannot go on narrowing this one's catalog.
    setFacetFolder("");
    setDeleteDialogOpen(false);
    setItemToDelete(null);
    setCreateFolderDialogOpen(false);
    setNewFolderName("");
    setSnapshotFolder(null);
    setMoveDialogOpen(false);
    setItemToMove(null);
    setSelectedDestination(null);
    debouncedSetSearchQuery.cancel();
    setSearchQuery("");
    setDebouncedSearchQuery("");
    setCopyDialogOpen(false);
    setTaskFileToCopy(null);
    setOpenProjectFile(null);
  }

  const driveStore = driveStoreForActiveWorkspace(activeOrganizationId);
  const scope = driveStore.scope;
  const folderParam = driveNavQuery.folder ?? searchParams.get("folder") ?? "";
  /**
   * A `?folder=` the reader arrived at rather than applied: Back, Forward, or a
   * link pasted into a tab that is already open.
   *
   * The catalog follows the URL on its own, and the page head did not, so Back
   * out of a folder left the chip gone from the list and Delete folder still in
   * the menu, pointed at the folder that was no longer narrowing anything.
   * Found by driving a preview.
   *
   * After the workspace-switch reset above rather than before it: that reset
   * clears the facet deliberately, and the ref will already hold this value, so
   * the two cannot fight.
   */
  const previousFolderParamRef = useRef(folderParam);
  if (previousFolderParamRef.current !== folderParam) {
    previousFolderParamRef.current = folderParam;
    setFacetFolder(folderParam);
  }
  /**
   * The folder this page is scoped to: where an upload lands and where a new
   * folder is created.
   *
   * It is the applied facet, not a place the reader has navigated into. There is
   * no navigation left on this tab — `?folder=` seeds the facet and the filter
   * sheet changes it — so this follows the catalog rather than the URL.
   */
  const currentFolder = facetFolder;
  const viewParam = driveNavQuery.view ?? searchParams.get("view");
  const isTasksView = viewParam === "tasks";
  /**
   * One tab, and it is the catalog.
   *
   * `all` held the searchable catalog and `browse` held the folder tree, as two
   * tabs over the same files. Both URLs still land here — links to each
   * shipped, including global search's "See all files" and the file detail
   * page's back link — and `workspace` is the value the tab now writes.
   *
   * A bare `?folder=` still counts, so a folder deep link opens the Workspace
   * tab rather than silently falling through to Recents.
   */
  const isWorkspaceView =
    !isTasksView &&
    (viewParam === "workspace" ||
      viewParam === "all" ||
      viewParam === "browse" ||
      folderParam.length > 0);
  const projectIdParam = searchParams.get("projectId");
  const taskIdParam = searchParams.get("taskId");
  const assigneeIdParam = searchParams.get("assigneeId");
  const activeProjectId =
    isTasksView && !taskIdParam && projectIdParam && projectIdParam !== "null"
      ? projectIdParam
      : null;
  const selectedScopeProject = useSelectedScopeProject(activeProjectId);
  const canWriteProjectFolder =
    Boolean(activeProjectId) && !selectedScopeProject?.cmo;
  const canDropFiles = isWorkspaceView || canWriteProjectFolder;

  // The Workspace and Project folder pages take file drops. One that lands
  // beside them (sidebar, app header) must not make the browser open the file
  // and leave Files.
  const ignoreFileDrop = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    // The no-drop cursor: nothing happens here.
    event.dataTransfer.dropEffect = "none";
  };
  useEventListener(canDropFiles ? "window" : null, "dragover", ignoreFileDrop);
  useEventListener(canDropFiles ? "window" : null, "drop", ignoreFileDrop);
  /**
   * The Workspace tab is the catalog, and nothing else.
   *
   * It used to be the catalog *and* a folder grid, with the grid first and the
   * catalog below it: two navigation models on one screen, the search box
   * roughly mid-page, and the first file row below the fold on a list of ten
   * files. A folder is a facet inside the catalog now — `?folder=` pre-applies
   * it — so there is no root and no depth here, only one list.
   */
  const isRecentsView = !isTasksView && !isWorkspaceView;
  const primaryView: DrivePrimaryView =
    isWorkspaceView || isTasksView ? "workspace" : "recents";
  /**
   * One stable object for the All files panel.
   *
   * It used to be an inline literal, so its identity changed on every
   * render of this page — upload progress, the tasks-view search box, a
   * dialog opening. The panel memoises its search on the store, so each of
   * those re-ran the search and cleared the reader's bulk selection
   * mid-edit.
   */
  const allFilesOrganizationId =
    driveStore.scope === "org" ? driveStore.organizationId : null;
  const allFilesStore = useMemo<FileStore>(
    () =>
      allFilesOrganizationId
        ? { scope: "org", organizationId: allFilesOrganizationId }
        : { scope: "me" },
    [allFilesOrganizationId],
  );

  const dataRoomsQuery = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.dataRooms(allFilesStore)),
    queryFn: ({ signal }) => fetchDataRooms(allFilesStore, { signal }),
    enabled: isWorkspaceView,
  });

  const foldersQuery = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.folders(allFilesStore)),
    queryFn: ({ signal }) =>
      fetchWorkspaceFolders({ store: allFilesStore, signal }),
    enabled: moveDialogOpen,
  });
  const allFolders = foldersQuery.data ?? [];
  const loadingAllFolders = foldersQuery.isPending;
  const foldersUnavailable =
    foldersQuery.isPending || foldersQuery.isFetching || foldersQuery.isError;

  const filesSortSelection = parseFilesSortSelection(
    driveNavQuery.sortBy,
    driveNavQuery.sortOrder,
  );
  const filesSortQuery = toDriveListSortQuery(filesSortSelection);
  const layoutMode: FilesViewMode = effectiveFilesViewMode(
    filesViewMode,
    isMobile,
  );
  const previousIsTasksViewRef = useRef(isTasksView);
  if (previousIsTasksViewRef.current !== isTasksView) {
    previousIsTasksViewRef.current = isTasksView;
    debouncedSetSearchQuery.cancel();
    setSearchQuery("");
    setDebouncedSearchQuery("");
  }
  const isTasksSearchActive =
    isTasksView && debouncedSearchQuery.trim().length > 0;

  function handleSearchChange(value: string) {
    setSearchQuery(value);
    debouncedSetSearchQuery(value);
  }

  const isDriveStoreEnabled =
    driveStore.scope !== "org" || Boolean(driveStore.organizationId);
  const trimmedTasksSearchQuery = isTasksSearchActive
    ? debouncedSearchQuery.trim()
    : "";

  const tasksQuery = useScopedInfiniteQuery({
    ...splitDriveQueryKey(
      driveQueryKeys.tasks(driveStore, {
        projectId: projectIdParam,
        taskId: taskIdParam,
        assigneeId: assigneeIdParam,
        q: trimmedTasksSearchQuery,
        sortBy: filesSortQuery.sortBy,
        sortOrder: filesSortQuery.sortOrder,
      }),
    ),
    queryFn: ({ pageParam, signal }) =>
      fetchDriveTasksPage({
        scope,
        ...(scope === "org" && activeOrganizationId
          ? { organizationId: activeOrganizationId }
          : {}),
        ...(trimmedTasksSearchQuery
          ? { q: trimmedTasksSearchQuery }
          : taskIdParam
            ? { taskId: taskIdParam }
            : projectIdParam
              ? { projectId: projectIdParam }
              : {}),
        ...(assigneeIdParam ? { assigneeId: assigneeIdParam } : {}),
        ...filesSortQuery,
        ...(pageParam ? { cursor: pageParam } : {}),
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: isTasksView && isDriveStoreEnabled,
    // Task outputs are produced outside Drive, so returning to the Tasks view
    // keeps cached rows visible and refetches in the background like main.
    staleTime: 0,
  });

  const drillDownSelectionQuery = useScopedInfiniteQuery({
    ...splitDriveQueryKey(
      driveQueryKeys.tasks(driveStore, {
        projectId: projectIdParam,
        taskId: taskIdParam,
        assigneeId: assigneeIdParam,
        q: "",
        sortBy: filesSortQuery.sortBy,
        sortOrder: filesSortQuery.sortOrder,
      }),
    ),
    queryFn: ({ pageParam, signal }) =>
      fetchDriveTasksPage({
        scope,
        ...(scope === "org" && activeOrganizationId
          ? { organizationId: activeOrganizationId }
          : {}),
        ...(taskIdParam
          ? { taskId: taskIdParam }
          : projectIdParam
            ? { projectId: projectIdParam }
            : {}),
        ...(assigneeIdParam ? { assigneeId: assigneeIdParam } : {}),
        ...filesSortQuery,
        ...(pageParam ? { cursor: pageParam } : {}),
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    // Reads cached selectedProject / selectedTask from the unsearched
    // drill-down key during search without refetching warm entries, while
    // fetching once if selection or sort changes to an uncached key (and
    // still refetching on invalidateDrive).
    enabled:
      isTasksView &&
      isDriveStoreEnabled &&
      isTasksSearchActive &&
      Boolean(projectIdParam || taskIdParam),
    staleTime: Number.POSITIVE_INFINITY,
  });

  const firstTasksPage = isTasksSearchActive
    ? drillDownSelectionQuery.data?.pages[0]
    : tasksQuery.data?.pages[0];
  const selectedProject = firstTasksPage?.selectedProject ?? null;
  const selectedTask = firstTasksPage?.selectedTask ?? null;
  const effectiveProjectId =
    projectIdParam ??
    (taskIdParam && firstTasksPage && "selectedProject" in firstTasksPage
      ? (selectedProject?.id ?? "null")
      : null);

  const tasksItems = useMemo(() => {
    const pages = tasksQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const flattened: DriveTasksListItem[] = [];
    for (const page of pages) {
      for (const item of page.items) {
        const key = `${item.type}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        flattened.push(item);
      }
    }
    return flattened;
  }, [tasksQuery.data?.pages]);

  const projectFilesFilters = useMemo<FileSearchFilterState>(
    () => ({
      ...EMPTY_FILE_FILTERS,
      projectIds: activeProjectId ? [activeProjectId] : [],
      sourceKinds: ["DRIVE_UPLOAD"],
    }),
    [activeProjectId],
  );
  const projectFilesSortBy = trimmedTasksSearchQuery
    ? ("relevance" as const)
    : filesSortQuery.sortBy === "name" || filesSortQuery.sortBy === "type"
      ? ("name" as const)
      : ("modified" as const);
  const projectFilesSortOrder =
    filesSortQuery.sortOrder ??
    (projectFilesSortBy === "name" ? ("asc" as const) : ("desc" as const));

  const projectFilesQuery = useScopedInfiniteQuery({
    ...splitDriveQueryKey(
      driveQueryKeys.catalog(allFilesStore, {
        query: trimmedTasksSearchQuery,
        filters: projectFilesFilters,
        directOnly: false,
        sortBy: projectFilesSortBy,
        sortOrder: projectFilesSortOrder,
      }),
    ),
    queryFn: ({ pageParam, signal }) =>
      fetchFileSearchPage({
        store: allFilesStore,
        query: trimmedTasksSearchQuery,
        filters: projectFilesFilters,
        sortBy: projectFilesSortBy,
        sortOrder: projectFilesSortOrder,
        cursor: pageParam,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.search.hasMore
        ? (lastPage.search.nextCursor ?? undefined)
        : undefined,
    enabled:
      Boolean(activeProjectId) && !assigneeIdParam && isDriveStoreEnabled,
    staleTime: 0,
  });

  const projectFiles = useMemo(() => {
    if (!activeProjectId || assigneeIdParam) return [];
    const pages = projectFilesQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const flattened: FileResource[] = [];
    for (const page of pages) {
      for (const file of page.items) {
        if (seen.has(file.id)) continue;
        seen.add(file.id);
        flattened.push(file);
      }
    }
    return flattened;
  }, [activeProjectId, assigneeIdParam, projectFilesQuery.data?.pages]);

  const isRefreshingTasksPageOne =
    tasksQuery.isFetching && !tasksQuery.isFetchingNextPage;
  const hasProjectFiles = projectFiles.length > 0;
  const isTasksEmptyError =
    isTasksView &&
    tasksQuery.isError &&
    tasksItems.length === 0 &&
    !hasProjectFiles;
  // The catalog renders its own skeleton, so the Workspace tab never uses this.
  const loading =
    isTasksView &&
    isDriveStoreEnabled &&
    (tasksQuery.isPending ||
      (tasksItems.length === 0 && tasksQuery.isFetching) ||
      (Boolean(activeProjectId) &&
        !assigneeIdParam &&
        tasksItems.length === 0 &&
        projectFiles.length === 0 &&
        projectFilesQuery.isPending));

  function refreshDriveItems(options?: InvalidateDriveOptions) {
    void invalidateDrive(queryClient, driveStore, options);
  }

  const organizationName = useDriveOrganizationName(
    activeOrganizationId,
    session?.user?.id,
  );
  const storeRootLabel = driveWorkspaceRootLabel(driveStore, organizationName, {
    myDrive: t("myDrive"),
    organizationFallback: t("organizationDriveFallback"),
  });

  /**
   * Run one upload at a time, busy from the moment files arrive: reading a
   * dropped folder takes a while, and a second drop or pick in that window
   * would race the first.
   */
  async function runUpload(
    read: () => Promise<DriveDropRead> | DriveDropRead,
    options?: { atRoot?: boolean },
  ) {
    if (uploadBusyRef.current) return;
    uploadBusyRef.current = true;
    setUploading(true);
    setUploadProgress(0);
    try {
      const { entries, overflow } = await read();
      await uploadEntries(entries, overflow, options);
    } catch (err) {
      console.error("Failed to upload files", err);
      toast.error(t("uploadError"));
    } finally {
      uploadBusyRef.current = false;
      setUploading(false);
      setUploadProgress(0);
    }
  }

  /**
   * Upload picked or dropped files into the current folder, folders with
   * their subfolders. One file at a time, so a big folder does not open
   * hundreds of requests at once. `overflow` files were past the cap and
   * never read; they count as not uploaded.
   */
  async function uploadEntries(
    entries: DriveUploadEntry[],
    overflow: number,
    options?: { atRoot?: boolean },
  ) {
    // `atRoot`: the paths already name their folder from the store's root
    // (the ChatGPT import), wherever the reader is browsing.
    const targetFolder =
      canWriteProjectFolder || options?.atRoot ? "" : currentFolder;
    const targetProjectId =
      canWriteProjectFolder && activeProjectId ? activeProjectId : undefined;
    const plan = planDriveFolderUpload(entries, targetFolder);
    // Skipped on purpose (type, size, cap, name taken): the note explains these.
    let notUploaded = plan.skipped.length + overflow;
    const skippedNote = () =>
      notUploaded > 0
        ? { description: t("folderUploadSkipped", { count: notUploaded }) }
        : undefined;
    if (plan.uploads.length === 0) {
      if (notUploaded > 0) toast.error(t("uploadError"), skippedNote());
      else toast.error(t("folderUploadNothing"));
      return;
    }

    let uploaded = 0;
    let failed = 0;
    let duplicate = false;
    const total = plan.uploads.length;
    for (const [index, { file, folder }] of plan.uploads.entries()) {
      try {
        await uploadDriveFile(file, {
          ...driveStore,
          ...(folder ? { folder } : {}),
          ...(targetProjectId ? { projectId: targetProjectId } : {}),
          onUploadProgress: (progress) => {
            setUploadProgress(
              Math.round((index * 100 + progress.percentage) / total),
            );
          },
        });
        uploaded += 1;
      } catch (err) {
        // A same-named file already there is kept; anything else is a
        // failure the skip note would misexplain.
        if (isDriveFileUploadDuplicate(err)) {
          duplicate = true;
          notUploaded += 1;
        } else {
          console.error("Failed to upload file", err);
          failed += 1;
        }
      }
    }
    if (uploaded > 0) {
      refreshDriveItems();
      if (plan.rootFolder && !canWriteProjectFolder) {
        applyFolderFacet(plan.rootFolder);
      }
    }

    if (uploaded === 0 && entries.length === 1 && duplicate) {
      toast.error(t("uploadDuplicateError"));
      return;
    }
    if (failed > 0 || uploaded === 0) {
      toast.error(t("uploadError"), skippedNote());
    }
    if (uploaded === 0) return;
    if (plan.rootFolder) {
      toast.success(
        t("folderUploaded", {
          count: uploaded,
          folder: plan.rootFolder.split("/").at(-1) ?? "",
        }),
        failed > 0 ? undefined : skippedNote(),
      );
    } else if (entries.length > 1) {
      // One loose file shows up in the list; no toast needed.
      toast.success(
        t("filesUploaded", { count: uploaded }),
        failed > 0 ? undefined : skippedNote(),
      );
    }
  }

  function handlePickedFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const entries = driveUploadEntries(event.target.files ?? []);
    event.target.value = "";
    void runUpload(() => ({ entries, overflow: 0 }));
  }

  async function handleRename(item: DriveItem, newName: string) {
    if (!newName.trim()) {
      return;
    }

    try {
      if (item.type === "file") {
        await patchDriveFilesRename({
          client: getBrowserCoreClient(),
          body: {
            oldPathname: item.pathname,
            newFilename: newName.trim(),
          },
          throwOnError: true,
        });
      } else {
        await patchDriveFoldersRename({
          client: getBrowserCoreClient(),
          body: {
            /**
             * `item.name` is the folder's whole path.
             *
             * It used to be a single segment relative to the folder being
             * listed, and the listing is gone — the only folder these actions
             * ever hold now is the applied facet. The new path keeps the old
             * one's parent, so renaming `Media/Youtube` to `Shorts` produces
             * `Media/Shorts` rather than moving it to the root.
             */
            oldFolderPath: item.name,
            newFolderPath: `${item.name.slice(
              0,
              item.name.lastIndexOf("/") + 1,
            )}${newName.trim()}`,
            ...driveStore,
          },
          throwOnError: true,
        });
      }

      // The facet follows the folder it is narrowing to, or the catalog is
      // filtered to a path that no longer exists and reads as empty.
      if (item.type === "folder") {
        applyFolderFacet(
          `${item.name.slice(0, item.name.lastIndexOf("/") + 1)}${newName.trim()}`,
        );
      }
      refreshDriveItems();
    } catch (err) {
      console.error(`Failed to rename ${item.type}`, err);
      if (isDuplicateResourceError(err)) {
        toast.error(t("renameConflictError"));
      } else {
        toast.error(t("renameError"));
      }
    }
  }

  function openDeleteDialog(item: DriveItem) {
    setItemToDelete(item);
    setDeleteDialogOpen(true);
  }

  async function handleDeleteConfirm() {
    if (!itemToDelete) {
      return;
    }

    try {
      if (itemToDelete.type === "file") {
        await deleteDriveFilesDelete({
          client: getBrowserCoreClient(),
          body: {
            pathname: itemToDelete.pathname,
          },
          throwOnError: true,
        });
      } else {
        await deleteDriveFoldersDelete({
          client: getBrowserCoreClient(),
          body: {
            // The whole path, as above.
            folderPath: itemToDelete.name,
            ...driveStore,
          },
          throwOnError: true,
        });
      }

      const deletedPathname =
        itemToDelete.type === "file" ? itemToDelete.pathname : null;
      setDeleteDialogOpen(false);
      // A deleted folder cannot go on narrowing the catalog.
      if (itemToDelete.type === "folder") applyFolderFacet("");
      setItemToDelete(null);
      refreshDriveItems(
        deletedPathname ? { deletedIds: [deletedPathname] } : undefined,
      );
    } catch (err) {
      void invalidateDrive(queryClient, driveStore);
      console.error(`Failed to delete ${itemToDelete.type}`, err);
      toast.error(
        itemToDelete.type === "folder"
          ? t("deleteFolderError")
          : t("deleteError"),
      );
    }
  }

  function handleDownload(fileUrl: string, fileName: string) {
    const link = document.createElement("a");
    link.href = forcedDownloadUrl(fileUrl);
    link.download = fileName;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  /**
   * Back to the whole catalog, from the tasks trail.
   *
   * This was `navigateToBreadcrumb(index)` over a folder path. Folders are a
   * facet inside the catalog now and there is no trail to walk, so the only
   * crumb left is the root one the tasks view keeps at every depth — its tab is
   * the workspace tab, already selected, so nothing else leaves the tasks list.
   */
  function navigateToWorkspaceRoot() {
    const params = driveNavParams(searchParams);
    params.delete("folder");
    params.set("view", "workspace");
    params.delete("projectId");
    params.delete("taskId");
    params.delete("assigneeId");
    router.push(`/drive?${params.toString()}`);
  }

  function navigateToPrimaryView(view: DrivePrimaryView) {
    void setDriveNavQuery(
      {
        view: view === "recents" ? null : view,
        folder: null,
        projectId: null,
        taskId: null,
        assigneeId: null,
        archived: null,
        tags: null,
      },
      { history: "push" },
    );
  }

  function navigateToTasksRoot() {
    const params = driveNavParams(searchParams);
    params.set("view", "tasks");
    params.delete("folder");
    params.delete("projectId");
    params.delete("taskId");
    params.delete("assigneeId");
    router.push(`/drive?${params.toString()}`);
  }

  function navigateToProject(projectId: string) {
    const params = driveNavParams(searchParams);
    params.set("view", "tasks");
    params.set("projectId", projectId);
    params.delete("folder");
    params.delete("taskId");
    router.push(`/drive?${params.toString()}`);
  }

  function navigateToTask(taskId: string) {
    const params = driveNavParams(searchParams);
    params.set("view", "tasks");
    params.set("taskId", taskId);
    params.delete("folder");
    router.push(`/drive?${params.toString()}`);
  }

  /**
   * Point both the URL and the catalog at one folder.
   *
   * The URL because `?folder=` is a shareable deep link and the catalog reads it
   * on arrival; the state because the folder actions in the page head read that.
   * Setting one and not the other is how the menu comes to offer Delete on a
   * folder the list is no longer showing.
   */
  function applyFolderFacet(folder: string) {
    setFacetFolder(folder);
    void setDriveNavQuery(
      { folder: folder || null, view: "workspace" },
      { history: "replace" },
    );
  }

  /**
   * `Untitled.md` in the folder on screen, opened as a Document. When that
   * name is taken the number goes one past the highest `Untitled N.md` there,
   * found in one listing rather than by trying names until one is free.
   */
  async function createDocument() {
    const targetFolder = canWriteProjectFolder ? "" : currentFolder;
    const targetProjectId =
      canWriteProjectFolder && activeProjectId ? activeProjectId : undefined;
    try {
      const existing = await listDriveItems({
        ...driveStore,
        q: "Untitled",
        ...(targetFolder ? { folder: targetFolder } : {}),
      });
      let highest = 0;
      for (const item of existing) {
        const m = /^Untitled(?:[ _](\d+))?\.md$/.exec(
          item.name.split("/").at(-1) ?? "",
        );
        if (m) highest = Math.max(highest, Number(m[1] ?? 1));
      }
      const name = highest === 0 ? "Untitled.md" : `Untitled ${highest + 1}.md`;
      const result = await uploadDriveFile(
        new File(["\n"], name, { type: "text/markdown" }),
        {
          ...driveStore,
          ...(targetFolder ? { folder: targetFolder } : {}),
          ...(targetProjectId ? { projectId: targetProjectId } : {}),
        },
      );
      refreshDriveItems();
      if (result.resourceId) router.push(`/documents/${result.resourceId}`);
    } catch {
      toast.error(t("uploadError"));
    }
  }

  function openCreateFolderDialog() {
    setSnapshotFolder(currentFolder);
    setCreateFolderDialogOpen(true);
  }

  function closeCreateFolderDialog() {
    setCreateFolderDialogOpen(false);
    setNewFolderName("");
    setSnapshotFolder(null);
  }

  async function handleCreateFolder() {
    if (!newFolderName.trim()) {
      return;
    }

    setCreatingFolder(true);
    try {
      const targetFolder = snapshotFolder ?? currentFolder;
      const result = await postDriveFolders({
        client: getBrowserCoreClient(),
        body: {
          folderPath: targetFolder
            ? `${targetFolder}/${newFolderName.trim()}`
            : newFolderName.trim(),
          ...driveStore,
        },
        throwOnError: false,
      });

      // Check for error response
      if (result.error || !result.response?.ok) {
        const status = result.response?.status;
        // HTTP 409 = conflict (duplicate or reserved folder name)
        if (status === 409) {
          setCreateFolderDialogOpen(false);
          setNewFolderName("");
          setSnapshotFolder(null);
          toast.error(t("createFolderDuplicateError"));
        } else {
          toast.error(t("createFolderError"));
        }
        return;
      }

      setCreateFolderDialogOpen(false);
      setNewFolderName("");
      setSnapshotFolder(null);
      /**
       * And narrow the catalog to it, or the folder is unreachable.
       *
       * The facet list names folders that hold a file, because that is what the
       * catalog knows about. A folder created a second ago holds nothing, so it
       * could not be selected, could not be uploaded into, and could not be
       * renamed or deleted either: created and then invisible forever. Found by
       * driving a preview, not by a test.
       *
       * Applying it here closes the loop. The reader lands in the empty folder
       * they just made, Upload puts a file in it, and from then on the facet
       * list carries it like any other.
       */
      applyFolderFacet(
        targetFolder
          ? `${targetFolder}/${newFolderName.trim()}`
          : newFolderName.trim(),
      );
      refreshDriveItems();
    } catch (err) {
      console.error("Failed to create folder", err);
      toast.error(t("createFolderError"));
    } finally {
      setCreatingFolder(false);
    }
  }

  function openMoveDialog(item: DriveItem) {
    setItemToMove(item);
    setFilesToMove([]);
    setMoveNewFolderName("");
    setSelectedDestination(null);
    setMoveDialogOpen(true);
  }

  function openMoveFilesDialog(files: { pathname: string; name: string }[]) {
    setItemToMove(null);
    setFilesToMove(files);
    setMoveNewFolderName("");
    setSelectedDestination(null);
    setMoveDialogOpen(true);
  }

  /** Moving several ticked files: each on its own, failures reported once. */
  async function moveFiles(targetFolderPath: string): Promise<number> {
    const results = await Promise.allSettled(
      filesToMove.map((file) =>
        patchDriveFilesMove({
          client: getBrowserCoreClient(),
          body: {
            sourcePathname: file.pathname,
            targetFolderPath,
            itemType: "file",
          },
          throwOnError: true,
        }),
      ),
    );
    const failed = results.filter((result) => result.status === "rejected");
    const moved = results.length - failed.length;
    if (failed.length > 0)
      toast.error(t("moveFilesPartialError", { count: failed.length }));
    else toast.success(t("movedFiles", { count: filesToMove.length }));
    return moved;
  }

  async function handleMoveConfirm() {
    if (
      foldersQuery.isFetching ||
      selectedDestination === null ||
      !hasValidMoveDestination
    ) {
      return;
    }
    if (!itemToMove) {
      if (filesToMove.length === 0) return;
      setMovingItem(true);
      try {
        const moved = await moveFiles(selectedDestination);
        setMoveDialogOpen(false);
        setFilesToMove([]);
        setSelectedDestination(null);
        if (moved > 0) {
          refreshDriveItems();
        }
      } finally {
        setMovingItem(false);
      }
      return;
    }

    setMovingItem(true);
    try {
      await patchDriveFilesMove({
        client: getBrowserCoreClient(),
        body: {
          sourcePathname:
            itemToMove.type === "file" ? itemToMove.pathname : itemToMove.name,
          targetFolderPath: selectedDestination,
          itemType: itemToMove.type,
          ...(itemToMove.type === "folder" ? driveStore : {}),
        },
        throwOnError: true,
      });

      setMoveDialogOpen(false);
      setItemToMove(null);
      setSelectedDestination(null);
      refreshDriveItems();
    } catch (err) {
      console.error(`Failed to move ${itemToMove.type}`, err);
      toast.error(
        itemToMove.type === "folder"
          ? t("moveFolderError")
          : t("moveFileError"),
      );
    } finally {
      setMovingItem(false);
    }
  }

  function openCopyDialog(item: DriveTasksListItem) {
    if (item.type !== "task-file") {
      return;
    }
    setTaskFileToCopy(item);
    setCopyDialogOpen(true);
  }

  async function handleCopyConfirm() {
    if (!taskFileToCopy || taskFileToCopy.type !== "task-file") {
      return;
    }

    setCopying(true);
    try {
      await postDriveTasksCopy({
        client: getBrowserCoreClient(),
        body: {
          taskFileId: taskFileToCopy.id,
          scope: driveStore.scope,
          ...(driveStore.scope === "org"
            ? { organizationId: driveStore.organizationId }
            : {}),
        },
        throwOnError: true,
      });

      toast.success(t("copyToFilesSuccess"));
      setCopyDialogOpen(false);
      setTaskFileToCopy(null);
      refreshDriveItems();
    } catch (err) {
      console.error("Failed to copy file", err);
      if (isDuplicateResourceError(err)) {
        toast.error(t("copyToFilesDuplicateError"));
      } else {
        toast.error(t("copyToFilesError"));
      }
    } finally {
      setCopying(false);
    }
  }

  /**
   * The applied folder's ancestors, which are the places a move can go *up* to.
   *
   * Named for a breadcrumb it used to draw. The trail is gone; these are still
   * the destinations above the current one, and the move dialog still needs
   * them.
   */
  const facetAncestors = currentFolder ? currentFolder.split("/") : [];

  const availableDestinations = (() => {
    if (!itemToMove && filesToMove.length === 0) return [];

    const destinations: Array<{ path: string; label: string }> = [];

    // Only include Root if not already at root
    if (currentFolder !== "") {
      destinations.push({ path: "", label: t("rootFolder") });
    }

    facetAncestors.forEach((_, index) => {
      const ancestorPath = facetAncestors.slice(0, index + 1).join("/");
      // Skip currentFolder itself—can't move to where it already is
      if (ancestorPath === currentFolder) {
        return;
      }
      destinations.push({
        path: ancestorPath,
        label: facetAncestors.slice(0, index + 1).join(" / "),
      });
    });

    // Use allFolders (loaded on dialog open) instead of items (current folder only)
    // to enable cross-branch moves
    const foldersToShow = allFolders.filter((folderPath) => {
      if (destinations.some((dest) => dest.path === folderPath)) return false;
      if (!itemToMove) return true;
      const itemPath =
        itemToMove.type === "file" ? itemToMove.pathname : itemToMove.name;

      // Basic exclusion: don't show the item being moved
      if (folderPath === itemPath) {
        return false;
      }

      // For folders, exclude descendants to prevent moving into own subtree
      if (itemToMove.type === "folder") {
        if (folderPath.startsWith(`${itemToMove.name}/`)) {
          return false;
        }
      }

      return true;
    });

    foldersToShow.forEach((folderPath) => {
      destinations.push({
        path: folderPath,
        label: folderPath.split("/").join(" / "),
      });
    });

    return destinations;
  })();

  const isTypedMoveDestination = moveNewFolderName.trim().length > 0;
  const hasValidMoveDestination =
    selectedDestination !== null &&
    (isTypedMoveDestination ||
      (!foldersUnavailable &&
        availableDestinations.some(
          (dest) => dest.path === selectedDestination,
        )));

  const exploreItems: ExploreItem[] = (() => {
    if (isTasksView) {
      return tasksItems.map((item) => {
        if (item.type === "project") {
          return { kind: "task-project", ...item };
        }
        if (item.type === "no-project") {
          return { kind: "task-no-project", ...item };
        }
        if (item.type === "task") {
          return { kind: "task", ...item };
        }
        return { kind: "task-file", ...item };
      });
    }

    /**
     * Nothing. The Workspace tab is the catalog, and the catalog has its own
     * list — this one only ever serves the Tasks view above.
     */
    return [];
  })();

  const emptyState =
    !loading &&
    !isTasksEmptyError &&
    isTasksView &&
    exploreItems.length === 0 &&
    !hasProjectFiles;
  const hasItems = exploreItems.length > 0 || hasProjectFiles;

  const tasksBreadcrumbs = (() => {
    if (!isTasksView) {
      return [];
    }
    const crumbs: Array<{ label: string; onClick: () => void }> = [
      { label: t("tasksBreadcrumbLabel"), onClick: navigateToTasksRoot },
    ];
    if (effectiveProjectId) {
      const projectName =
        selectedProject?.id === effectiveProjectId
          ? selectedProject.name
          : effectiveProjectId === "null"
            ? t("noProject")
            : effectiveProjectId;
      crumbs.push({
        label: projectName,
        onClick: () => navigateToProject(effectiveProjectId),
      });
    }
    if (taskIdParam) {
      const taskName =
        selectedTask?.id === taskIdParam ? selectedTask.name : taskIdParam;
      crumbs.push({
        label: taskName,
        onClick: () => navigateToTask(taskIdParam),
      });
    }
    return crumbs;
  })();

  const fileInputRef = useRef<HTMLInputElement>(null);

  function openFilePicker() {
    fileInputRef.current?.click();
  }

  const folderInputRef = useRef<HTMLInputElement>(null);

  const driveTasksFilterLabels = {
    title: t("filterTitle"),
    searchPlaceholder: t("filterSearchPlaceholder"),
    emptyResults: t("filterEmptyResults"),
    all: t("filterAll"),
    coworkerLabel: t("filterCoworkerLabel"),
    projectLabel: t("filterProjectLabel"),
    taskLabel: t("filterTaskLabel"),
    noProjectLabel: t("noProject"),
    loadMore: t("loadMore"),
    retry: t("Files.retry"),
  };

  function handleFilesViewModeChange(next: FilesViewMode) {
    setFilesViewMode(next);
    document.cookie = serializeFilesViewModeCookie(next);
  }

  function handleFilesSortChange(next: FilesSortSelection | null) {
    void setDriveNavQuery(filesSortUrlValues(next), { history: "replace" });
  }

  const filesViewModeSwitch = (
    <ListGridViewSwitch
      className="hidden @2xl:flex"
      data-testid="files-view-mode-switch"
      value={filesViewMode}
      onChange={handleFilesViewModeChange}
      labels={{
        list: t("viewList"),
        grid: t("viewGrid"),
      }}
    />
  );

  /**
   * Always tasks. The only list this control orders is the Tasks view's; the
   * `"browse"` surface it used to switch to was the folder strip the catalog
   * replaced.
   */
  const filesSortSurface = "tasks" as const;
  const filesSortLabels = {
    sort: t("sortLabel"),
    name: t("sortByName"),
    date: t("sortByDate"),
    type: t("sortByType"),
    ascending: t("sortAscending"),
    descending: t("sortDescending"),
  };
  /**
   * Everything the folder grid used to carry, out in the open.
   *
   * Rename, move and delete lived on the folder cards and nowhere else, and
   * then in a "..." menu that hid them along with the way to the task outputs.
   * They act on the folder the reader is standing in, so they sit beside the
   * folder trail as labelled buttons and are absent at the root, where there is
   * no folder to act on.
   */
  const facetFolderItem: DriveItem | null = facetFolder
    ? { type: "folder", name: facetFolder, path: facetFolder, dataRoom: false }
    : null;
  const folderName = facetFolder.split("/").at(-1) ?? facetFolder;
  const facetFolderRoom = dataRoomOf(dataRoomsQuery.data ?? [], facetFolder);
  const folderActions = facetFolderItem ? (
    <>
      <Button
        type="button"
        size="sm"
        variant={facetFolderRoom ? "secondary" : "ghost"}
        className="gap-1.5"
        data-testid="files-data-room-folder"
        aria-label={t("dataRoomFolderAction", { name: folderName })}
        onClick={() =>
          setDataRoomFolder({
            path: facetFolder,
            name: folderName,
            room: facetFolderRoom,
          })
        }
      >
        <LockKeyhole className="size-4" aria-hidden />
        <span className="hidden @lg:inline">{t("dataRoomAction")}</span>
      </Button>
      {/* A room's files are reached by invitation, never by link. */}
      {facetFolderRoom ? null : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="gap-1.5"
          data-testid="files-share-folder"
          aria-label={t("shareFolderAction", { name: folderName })}
          onClick={() =>
            setShareItem({
              target: { kind: "folder", folderPath: facetFolder },
              name: folderName,
            })
          }
        >
          <Link2 className="size-4" aria-hidden />
          <span className="hidden @lg:inline">{t("shareAction")}</span>
        </Button>
      )}
      {/* A room has its own Download all for the people let in. */}
      {facetFolderRoom ? null : (
        <DriveFolderDownloadButton
          store={driveStore}
          folder={facetFolder}
          name={folderName}
        />
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="gap-1.5"
        data-testid="files-rename-folder"
        aria-label={t("renameFolderAction", { name: folderName })}
        onClick={() => {
          const next = window.prompt(t("folderName"), folderName)?.trim();
          if (next) void handleRename(facetFolderItem, next);
        }}
      >
        <Pencil className="size-4" aria-hidden />
        <span className="hidden @lg:inline">{t("renameFolderButton")}</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="gap-1.5"
        data-testid="files-move-folder"
        aria-label={t("moveFolderAction")}
        onClick={() => openMoveDialog(facetFolderItem)}
      >
        <FolderInput className="size-4" aria-hidden />
        <span className="hidden @lg:inline">{t("moveFolderAction")}</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-semantic-destructive-solid gap-1.5"
        data-testid="files-delete-folder"
        aria-label={t("deleteFolderAction")}
        onClick={() => openDeleteDialog(facetFolderItem)}
      >
        <Trash2 className="size-4" aria-hidden />
        <span className="hidden @lg:inline">{t("deleteFolderAction")}</span>
      </Button>
    </>
  ) : null;

  const recentsTagFilter = (
    <DriveRecentsTagFilter
      store={driveStore}
      selected={driveNavQuery.tags}
      onChange={(labelIds) =>
        void setDriveNavQuery({ tags: labelIds.length > 0 ? labelIds : null })
      }
    />
  );

  const filesSortControl = (
    <DriveSortControl
      value={filesSortSelection}
      onChange={handleFilesSortChange}
      surface={filesSortSurface}
      labels={filesSortLabels}
      className="hidden @2xl:block"
    />
  );

  return (
    // The whole Workspace page takes drops, header and empty space below a
    // short list included; `flex-1` stretches it to the bottom of the view
    // (the app shell's main column is a flex column).
    <RoomFileDropZone
      enabled={canDropFiles}
      className={cn(
        "@container w-full flex-1",
        LIST_MOBILE_CREATE_FAB_CLEARANCE,
      )}
      onDropTransfer={(dataTransfer) => {
        // runUpload calls this before its first await, still inside the
        // drop event, while the browser exposes the dropped entries.
        void runUpload(() => driveDropEntries(dataTransfer));
      }}
      label={t("dropToUpload")}
    >
      {/* Drive scopes to a Project only on the Tasks view. */}
      <DriveCmoProjectBanner
        projectId={
          isTasksView && effectiveProjectId !== "null"
            ? effectiveProjectId
            : null
        }
      />
      <div className="mb-4 flex flex-col gap-4 md:mb-6">
        <div
          data-testid="files-desktop-header"
          className="flex flex-col gap-3 @xl:flex-row @xl:items-center @xl:justify-between"
        >
          <div
            ref={viewHeaderRef}
            className="flex min-w-0 items-center gap-3 @xl:flex-1"
          >
            <DriveViewTabs
              activeView={primaryView}
              onViewChange={navigateToPrimaryView}
            />
            {/* Phone only: Tasks and New folder share one overflow menu beside
                the tabs. Upload stays the FAB, the thumb-reach create control
                every list uses. */}
            {!isTasksView && isWorkspaceView ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="size-11 shrink-0 @2xl:hidden"
                    aria-label={t("moreActions")}
                    data-testid="files-mobile-actions"
                    ref={moreActionsButtonRef}
                  >
                    <MoreHorizontal className="size-4" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={openCreateFolderDialog}
                    data-testid="files-mobile-create-folder"
                  >
                    <FolderPlus className="size-4" aria-hidden />
                    {t("createFolder")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={createDocument}>
                    <FileText className="size-4" aria-hidden />
                    {tDocuments("newDocument")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => setLinkSheetDialogOpen(true)}
                    data-testid="files-mobile-link-sheet"
                  >
                    <FileSpreadsheet className="size-4" aria-hidden />
                    {t("GoogleSheet.button")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      openChatgptImport(moreActionsButtonRef.current)
                    }
                    disabled={uploading}
                  >
                    <MessageSquareText className="size-4" aria-hidden />
                    {t("ChatgptImport.menuItem")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
            {isTasksView && (
              <>
                <div className="hidden items-center gap-2 @2xl:flex">
                  <PageSearchField
                    className="w-64 max-w-full"
                    inputClassName="h-8"
                    placeholder={t("tasksSearchPlaceholder")}
                    value={searchQuery}
                    onValueChange={handleSearchChange}
                  />
                </div>
                <div className="hidden @2xl:block">
                  <DriveTasksFilters
                    activeOrganizationId={activeOrganizationId}
                    assigneeId={assigneeIdParam}
                    projectId={effectiveProjectId}
                    taskId={taskIdParam}
                    selectedProject={selectedProject}
                    selectedTask={selectedTask}
                    labels={driveTasksFilterLabels}
                    hideMobileTrigger
                    sheetOpen={tasksFilterSheetOpen}
                    onSheetOpenChange={setTasksFilterSheetOpen}
                  />
                </div>
                {canWriteProjectFolder && (
                  <div className="hidden items-center gap-2 @2xl:flex">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={createDocument}
                    >
                      <FileText className="size-4" aria-hidden />
                      {tDocuments("newDocument")}
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild disabled={uploading}>
                        <Button
                          type="button"
                          disabled={uploading}
                          size="sm"
                          className="gap-1.5"
                        >
                          <Upload className="size-4" aria-hidden />
                          {uploading
                            ? t("uploadingProgress", {
                                progress: uploadProgress,
                              })
                            : t("uploadButton")}
                          <ChevronDown className="size-4" aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={openFilePicker}>
                          <FileUp className="size-4" aria-hidden />
                          {t("uploadFilesOption")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => folderInputRef.current?.click()}
                        >
                          <FolderUp className="size-4" aria-hidden />
                          {t("uploadFolderOption")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </>
            )}
            {!isTasksView && isWorkspaceView && (
              <div className="hidden items-center gap-1.5 @2xl:flex">
                {/* No search field here. The catalog's own is the first thing
                    on the page, directly under the tabs, and two search boxes
                    over one list is the duplication this tab was merged to
                    remove. */}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground gap-1.5"
                  onClick={openCreateFolderDialog}
                >
                  <FolderPlus className="size-4" aria-hidden />
                  {t("createFolder")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground gap-1.5"
                  onClick={createDocument}
                >
                  <FileText className="size-4" aria-hidden />
                  {tDocuments("newDocument")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground gap-1.5"
                  onClick={() => setLinkSheetDialogOpen(true)}
                >
                  <FileSpreadsheet className="size-4" aria-hidden />
                  {t("GoogleSheet.button")}
                </Button>
                {/* One Upload: files or a whole folder. A file input picks
                    one or the other, never both, so the menu asks first.
                    Dropping either on the list works too. */}
                <DropdownMenu>
                  {/* A real button: a label over a hidden input never gets
                      keyboard focus, so Tab skipped Upload. */}
                  <DropdownMenuTrigger asChild disabled={uploading}>
                    <Button
                      ref={uploadMenuButtonRef}
                      type="button"
                      disabled={uploading}
                      size="sm"
                      className="gap-1.5"
                    >
                      <Upload className="size-4" aria-hidden />
                      {uploading
                        ? t("uploadingProgress", { progress: uploadProgress })
                        : t("uploadButton")}
                      <ChevronDown className="size-4" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={openFilePicker}>
                      <FileUp className="size-4" aria-hidden />
                      {t("uploadFilesOption")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => folderInputRef.current?.click()}
                    >
                      <FolderUp className="size-4" aria-hidden />
                      {t("uploadFolderOption")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() =>
                        openChatgptImport(uploadMenuButtonRef.current)
                      }
                    >
                      <MessageSquareText className="size-4" aria-hidden />
                      {t("ChatgptImport.menuItem")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
            {!isTasksView && isRecentsView && (
              <div className="hidden items-center gap-2 @2xl:flex">
                <PageSearchField
                  className="w-64 max-w-full"
                  inputClassName="h-8"
                  placeholder={t("searchPlaceholder")}
                  value={searchQuery}
                  onValueChange={handleSearchChange}
                />
                {recentsTagFilter}
              </div>
            )}
            {/* Tasks only. The Workspace tab is the catalog, which orders by
                relevance or recency and is not what this control drives — it
                sorted the folder strip that used to sit above it. A sort control
                that does not reorder the list under it is exactly the kind of
                thing this tab was merged to remove. */}
            {isTasksView ? filesSortControl : null}
            {filesViewModeSwitch}
          </div>
        </div>

        {isTasksView ? (
          <nav
            className="app-scrollbar text-muted-foreground flex items-center gap-1 overflow-x-auto text-sm"
            aria-label={t("breadcrumbNavLabel")}
          >
            {/* Same root crumb as the browse trail. The tasks view keeps it at
            every depth: its tab is the workspace tab, which is already
            selected here, so this is the only control that leaves the tasks
            list for the file root. */}
            <button
              type="button"
              onClick={navigateToWorkspaceRoot}
              className="press hover:text-foreground whitespace-nowrap transition-colors"
              title={t("workspaceTab")}
            >
              {t("workspaceTab")}
            </button>
            {tasksBreadcrumbs.map((crumb, index) => (
              <span key={index} className="flex shrink-0 items-center gap-1">
                <ChevronRight className="size-4" aria-hidden />
                <button
                  type="button"
                  onClick={crumb.onClick}
                  className={cn(
                    "press hover:text-foreground whitespace-nowrap transition-colors",
                    index === tasksBreadcrumbs.length - 1 &&
                      "text-foreground font-medium",
                  )}
                  title={crumb.label}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </nav>
        ) : null}
      </div>

      {isTasksView && (
        <div
          className="mb-6 flex items-center gap-2 @2xl:hidden"
          data-testid="tasks-mobile-toolbar"
        >
          <PageSearchField
            className="min-w-0 flex-1"
            placeholder={t("tasksSearchPlaceholder")}
            value={searchQuery}
            onValueChange={handleSearchChange}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label={t("moreActions")}
                data-testid="tasks-mobile-actions"
                className="relative"
              >
                <MoreHorizontal className="size-4" aria-hidden />
                {assigneeIdParam !== null ||
                projectIdParam !== null ||
                taskIdParam !== null ? (
                  <span
                    aria-hidden
                    className="absolute top-1 right-1 size-1.5 rounded-full bg-foreground ring-2 ring-background"
                  />
                ) : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canWriteProjectFolder ? (
                <>
                  <DropdownMenuItem
                    onSelect={createDocument}
                    data-testid="tasks-mobile-new-document"
                  >
                    <FileText className="size-4" aria-hidden />
                    {tDocuments("newDocument")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <DriveSortMenuItems
                value={filesSortSelection}
                onChange={handleFilesSortChange}
                surface={filesSortSurface}
                labels={filesSortLabels}
                testIdPrefix="tasks-mobile-sort"
              />
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => setTasksFilterSheetOpen(true)}
                data-testid="tasks-mobile-filter"
              >
                <ListFilter className="size-4" aria-hidden />
                {t("filterTitle")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {!isTasksView && isRecentsView && (
        <div className="mb-6 flex items-center gap-2 @2xl:hidden">
          <PageSearchField
            // Fill the stacked row up to Tags on a tablet, as Projects does.
            className="min-w-0 flex-1 sm:max-w-none"
            placeholder={t("searchPlaceholder")}
            value={searchQuery}
            onValueChange={handleSearchChange}
          />
          {recentsTagFilter}
        </div>
      )}

      {isRecentsView ? (
        <DriveRecentsPanel
          driveStore={driveStore}
          searchQuery={debouncedSearchQuery}
          tagLabelIds={driveNavQuery.tags}
          viewMode={layoutMode}
          onOpenMoveDialog={openMoveDialog}
          onOpenDeleteDialog={openDeleteDialog}
          onShareFile={setShareItem}
          onRenameFile={handleRename}
          onOpenCopyDialog={(item) => {
            setTaskFileToCopy({
              type: "task-file",
              id: item.taskFileId,
              name: item.name,
              fileUrl: item.fileUrl,
              size: item.size,
              mimeType: null,
              updatedAt: item.activityAt,
            });
            setCopyDialogOpen(true);
          }}
          onUpload={openFilePicker}
          uploading={uploading}
          onOpenWorkspace={() => navigateToPrimaryView("workspace")}
        />
      ) : loading ? (
        <DriveListSkeleton viewMode={layoutMode} />
      ) : isTasksEmptyError ? (
        <div
          className={cn(
            "bg-card-background flex flex-col items-center justify-center overflow-hidden rounded-xl px-4 py-12 text-center text-sm",
            PROJECTS_LIST_CARD_MIN_H_CLASS,
          )}
          role="alert"
        >
          <p>{t("loadTasksError")}</p>
          <Button
            type="button"
            className="mt-3"
            variant="outline"
            size="sm"
            onClick={() => void tasksQuery.refetch()}
          >
            {t("Files.retry")}
          </Button>
        </div>
      ) : emptyState ? (
        <div
          className={cn(
            "bg-card-background flex flex-col items-center justify-center overflow-hidden rounded-xl px-4 py-12 text-center",
            PROJECTS_LIST_CARD_MIN_H_CLASS,
          )}
        >
          <div className="max-w-sm">
            <h2 className="text-foreground text-lg font-semibold">
              {isTasksView
                ? searchQuery
                  ? t("tasksNoMatchTitle")
                  : t("tasksEmptyTitle")
                : searchQuery
                  ? t("noMatchTitle")
                  : t("emptyTitle")}
            </h2>
            <p className="text-muted-foreground mt-2 text-sm">
              {isTasksView
                ? searchQuery
                  ? t("tasksNoMatchDescription")
                  : t("tasksEmptyDescription")
                : searchQuery
                  ? t("noMatchDescription")
                  : t("emptyDescription")}
            </p>
            {canWriteProjectFolder && !searchQuery ? (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="gap-1.5"
                  disabled={uploading}
                  onClick={openFilePicker}
                >
                  <Upload className="size-4" aria-hidden />
                  {t("uploadButton")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={createDocument}
                >
                  <FileText className="size-4" aria-hidden />
                  {tDocuments("newDocument")}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : hasItems ? (
        <div
          className={driveItemsPanelClass(layoutMode, { fillsThePage: true })}
          data-testid={
            layoutMode === "grid" ? "files-layout-grid" : "files-layout-list"
          }
        >
          <div className={driveItemsListClass(layoutMode)}>
            {exploreItems.map((item) => {
              if (item.kind === "tasks-root") {
                return (
                  <DriveItemCard
                    key="tasks-root"
                    viewMode={layoutMode}
                    activateLabel={t("tasksFolder")}
                    onActivate={navigateToTasksRoot}
                  >
                    <div className={driveItemIconWellClass(layoutMode)}>
                      <Folders className="text-foreground size-5" />
                    </div>
                    <DriveItemName
                      name={t("tasksFolder")}
                      className="min-w-0 flex-1"
                    />
                  </DriveItemCard>
                );
              }

              if (item.kind === "task-project" && item.type === "project") {
                return (
                  <DriveItemCard
                    key={`project-${item.id}`}
                    viewMode={layoutMode}
                    activateLabel={item.name}
                    onActivate={() => navigateToProject(item.id)}
                  >
                    <div className={driveItemIconWellClass(layoutMode)}>
                      <Folder className="text-muted-foreground size-5" />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <DriveItemName name={item.name} />
                      <div className={driveItemMetaMobileClass(layoutMode)}>
                        <span>
                          {formatter.dateTime(
                            new Date(item.latestFileUpdatedAt),
                            "dateTimeWithYear",
                          )}
                        </span>
                      </div>
                    </div>
                    <div className={driveItemMetaDesktopClass(layoutMode)}>
                      <span>
                        {formatter.dateTime(
                          new Date(item.latestFileUpdatedAt),
                          "dateTimeWithYear",
                        )}
                      </span>
                    </div>
                  </DriveItemCard>
                );
              }

              if (
                item.kind === "task-no-project" &&
                item.type === "no-project"
              ) {
                return (
                  <DriveItemCard
                    key="no-project"
                    viewMode={layoutMode}
                    activateLabel={t("noProject")}
                    onActivate={() => navigateToProject("null")}
                  >
                    <div className={driveItemIconWellClass(layoutMode)}>
                      <Folder className="text-muted-foreground size-5" />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <DriveItemName name={t("noProject")} />
                      <div className={driveItemMetaMobileClass(layoutMode)}>
                        <span>
                          {formatter.dateTime(
                            new Date(item.latestFileUpdatedAt),
                            "dateTimeWithYear",
                          )}
                        </span>
                      </div>
                    </div>
                    <div className={driveItemMetaDesktopClass(layoutMode)}>
                      <span>
                        {formatter.dateTime(
                          new Date(item.latestFileUpdatedAt),
                          "dateTimeWithYear",
                        )}
                      </span>
                    </div>
                  </DriveItemCard>
                );
              }

              if (item.kind === "task" && item.type === "task") {
                return (
                  <DriveItemCard
                    key={`task-${item.id}`}
                    viewMode={layoutMode}
                    activateLabel={item.name}
                    onActivate={() => navigateToTask(item.id)}
                  >
                    <div className={driveItemIconWellClass(layoutMode)}>
                      <Folder className="text-muted-foreground size-5" />
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <DriveItemName name={item.name} />
                      <div className={driveItemMetaMobileClass(layoutMode)}>
                        <span>
                          {formatter.dateTime(
                            new Date(item.latestFileUpdatedAt),
                            "dateTimeWithYear",
                          )}
                        </span>
                      </div>
                    </div>
                    <div className={driveItemMetaDesktopClass(layoutMode)}>
                      <span>
                        {formatter.dateTime(
                          new Date(item.latestFileUpdatedAt),
                          "dateTimeWithYear",
                        )}
                      </span>
                    </div>
                  </DriveItemCard>
                );
              }

              if (item.kind === "task-file" && item.type === "task-file") {
                const extension = getExtensionFromUrl(item.name);
                const searchContext =
                  item.taskName != null
                    ? [
                        item.taskName,
                        item.projectName ??
                          (item.projectId === null ? t("noProject") : null),
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : null;

                return (
                  <DriveFilePreview
                    key={`task-file-${item.id}`}
                    name={item.name}
                    fileUrl={item.fileUrl}
                    sizeBytes={item.size ?? null}
                    detailsHref={null}
                  >
                    {({ activate, nameEl, viewers }) => (
                      <DriveItemCard
                        viewMode={layoutMode}
                        {...driveItemActivation(activate, item.name)}
                        actions={
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-10 md:size-8"
                                aria-label={t("moreActions")}
                                data-testid="drive-item-more-actions"
                              >
                                <MoreHorizontal
                                  className="size-4"
                                  aria-hidden
                                />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onSelect={() => {
                                  handleDownload(item.fileUrl, item.name);
                                }}
                              >
                                <Download className="size-4" aria-hidden />
                                {t("downloadAction")}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={(e) => {
                                  e.preventDefault();
                                  openCopyDialog(item);
                                }}
                              >
                                <Copy className="size-4" aria-hidden />
                                {t("copyToFilesAction")}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        }
                      >
                        <div className={driveItemIconWellClass(layoutMode)}>
                          <div className={DRIVE_FILE_TYPE_ICON_CLASS}>
                            <FileTypeIcon extension={extension || "file"} />
                          </div>
                        </div>
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          {nameEl}
                          {searchContext && layoutMode !== "grid" ? (
                            <p className="text-muted-foreground line-clamp-1 text-xs">
                              {searchContext}
                            </p>
                          ) : null}
                          <div className={driveItemMetaMobileClass(layoutMode)}>
                            <span>
                              {item.size ? formatBytes(item.size) : "—"}
                            </span>
                            <span>
                              {formatter.dateTime(
                                new Date(item.updatedAt),
                                "dateTimeWithYear",
                              )}
                            </span>
                          </div>
                        </div>
                        <div className={driveItemMetaDesktopClass(layoutMode)}>
                          <span>
                            {item.size ? formatBytes(item.size) : "—"}
                          </span>
                          <span>
                            {formatter.dateTime(
                              new Date(item.updatedAt),
                              "dateTimeWithYear",
                            )}
                          </span>
                        </div>
                        {viewers}
                      </DriveItemCard>
                    )}
                  </DriveFilePreview>
                );
              }

              /**
               * Nothing else reaches here.
               *
               * `blob-file` and `blob-folder` were the folder grid that owned
               * the top of the Workspace tab. The catalog replaced it, and this
               * list now serves the Tasks view only.
               */
              return null;
            })}
            {projectFiles.map((file) => {
              const extension = getExtensionFromUrl(file.displayName);
              const isDoc = isDocumentFile(file);
              const driveFileItem: DriveItem | null = file.pathname
                ? {
                    type: "file",
                    name: file.displayName,
                    pathname: file.pathname,
                    fileUrl: contentUrl({
                      resourceId: file.id,
                      store: allFilesStore,
                    }),
                    size: file.sizeBytes ?? 0,
                    uploadedAt: file.updatedAt,
                    dataRoom: false,
                  }
                : null;
              const openFile = () => {
                if (isDoc) {
                  router.push(`/documents/${file.id}`);
                  return;
                }
                setOpenProjectFile({
                  id: file.id,
                  displayName: file.displayName,
                  mimeType: file.mimeType,
                  sizeBytes: file.sizeBytes,
                  pathname: file.pathname,
                });
              };

              return (
                <DriveItemCard
                  key={`project-file-${file.id}`}
                  viewMode={layoutMode}
                  {...driveItemActivation(openFile, file.displayName)}
                  actions={
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-10 md:size-8"
                          aria-label={t("moreActions")}
                          data-testid="drive-item-more-actions"
                        >
                          <MoreHorizontal className="size-4" aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() => {
                            handleDownload(
                              contentUrl({
                                resourceId: file.id,
                                store: allFilesStore,
                                download: true,
                              }),
                              file.displayName,
                            );
                          }}
                        >
                          <Download className="size-4" aria-hidden />
                          {t("downloadAction")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            setShareItem({
                              target: { kind: "file", resourceId: file.id },
                              name: file.displayName,
                            });
                          }}
                        >
                          <Link2 className="size-4" aria-hidden />
                          {t("shareAction")}
                        </DropdownMenuItem>
                        {canWriteProjectFolder && driveFileItem ? (
                          <>
                            <DropdownMenuItem
                              onSelect={() => {
                                const next = window
                                  .prompt(t("renameAction"), file.displayName)
                                  ?.trim();
                                if (next && next !== file.displayName) {
                                  void handleRename(driveFileItem, next);
                                }
                              }}
                            >
                              <Pencil className="size-4" aria-hidden />
                              {t("renameAction")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => openMoveDialog(driveFileItem)}
                            >
                              <FolderInput className="size-4" aria-hidden />
                              {t("moveAction")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-semantic-destructive-solid"
                              onSelect={() => openDeleteDialog(driveFileItem)}
                            >
                              <Trash2 className="size-4" aria-hidden />
                              {t("deleteAction")}
                            </DropdownMenuItem>
                          </>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  }
                >
                  <div className={driveItemIconWellClass(layoutMode)}>
                    <div className={DRIVE_FILE_TYPE_ICON_CLASS}>
                      <FileTypeIcon extension={extension || "file"} />
                    </div>
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <DriveItemName name={file.displayName} />
                    <div className={driveItemMetaMobileClass(layoutMode)}>
                      <span>
                        {file.sizeBytes ? formatBytes(file.sizeBytes) : "—"}
                      </span>
                      <span>
                        {formatter.dateTime(
                          new Date(file.updatedAt),
                          "dateTimeWithYear",
                        )}
                      </span>
                    </div>
                  </div>
                  <div className={driveItemMetaDesktopClass(layoutMode)}>
                    <span>
                      {file.sizeBytes ? formatBytes(file.sizeBytes) : "—"}
                    </span>
                    <span>
                      {formatter.dateTime(
                        new Date(file.updatedAt),
                        "dateTimeWithYear",
                      )}
                    </span>
                  </div>
                </DriveItemCard>
              );
            })}
            {activeProjectId && projectFilesQuery.hasNextPage ? (
              <div className="flex justify-center py-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={projectFilesQuery.isFetchingNextPage}
                  onClick={() =>
                    void projectFilesQuery.fetchNextPage({
                      cancelRefetch: false,
                    })
                  }
                >
                  {t("loadMore")}
                </Button>
              </div>
            ) : null}
            {isTasksView && tasksQuery.isError ? (
              <div
                className="flex items-center justify-center gap-2 py-4 text-sm"
                role="alert"
              >
                <span className="text-muted-foreground">
                  {tasksQuery.isFetchNextPageError
                    ? t("loadMoreTasksError")
                    : t("loadTasksError")}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={
                    tasksQuery.isFetchNextPageError
                      ? tasksQuery.isFetchingNextPage
                      : isRefreshingTasksPageOne
                  }
                  disabled={
                    tasksQuery.isFetchNextPageError && isRefreshingTasksPageOne
                  }
                  onClick={() =>
                    void (tasksQuery.isFetchNextPageError
                      ? tasksQuery.fetchNextPage({ cancelRefetch: false })
                      : tasksQuery.refetch())
                  }
                >
                  {t("Files.retry")}
                </Button>
              </div>
            ) : isTasksView && tasksQuery.hasNextPage ? (
              <div className="flex justify-center py-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={tasksQuery.isFetchingNextPage}
                  disabled={isRefreshingTasksPageOne}
                  onClick={() =>
                    void tasksQuery.fetchNextPage({ cancelRefetch: false })
                  }
                >
                  {t("loadMore")}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/**
       * The catalog. It is the Workspace tab, not a section of it.
       *
       * Every file in the workspace, searchable and filterable, with the search
       * box directly under the tabs and the first file row immediately below
       * it. It used to render *beneath* a folder grid that owned the top of the
       * page, so the reader met two navigation models stacked on one screen and
       * picked neither.
       *
       * Folders did not go: `?folder=` pre-applies one as a facet, and folder
       * create, rename, move and delete moved into the page head's actions
       * menu, which is the only place they ever lived outside the grid.
       */}
      {isWorkspaceView && !isTasksView ? (
        <DriveAllFilesPanel
          store={allFilesStore}
          viewMode={layoutMode}
          isMobile={isMobile}
          // Global search's "See all files" arrives with the query already
          // typed; dropping it made the reader type it a second time.
          initialQuery={searchParams.get("q") ?? ""}
          initialFolder={folderParam}
          onFolderChange={applyFolderFacet}
          folderActions={folderActions}
          virtualFolder={{
            label: t("tasksFolder"),
            onOpen: navigateToTasksRoot,
          }}
          dataRoomPaths={dataRoomsQuery.data?.map((room) => room.folderPath)}
          onShareFile={setShareItem}
          onMoveFiles={openMoveFilesDialog}
          // The header's Upload and New folder, again where an empty folder
          // leaves the eye. Same handlers, so they land in the folder shown.
          emptyActions={
            <>
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                disabled={uploading}
                onClick={openFilePicker}
              >
                <Upload className="size-4" aria-hidden />
                {t("uploadButton")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={(event) => {
                  folderDialogOpenerRef.current = event.currentTarget;
                  openCreateFolderDialog();
                }}
              >
                <FolderPlus className="size-4" aria-hidden />
                {t("emptyNewFolder")}
              </Button>
            </>
          }
        />
      ) : null}

      <DriveFileViewer
        file={openProjectFile}
        store={allFilesStore}
        onClose={() => setOpenProjectFile(null)}
      />

      <DriveShareDialog
        store={allFilesStore}
        item={shareItem}
        onOpenChange={(open) => {
          if (!open) setShareItem(null);
        }}
      />

      <DriveLinkSheetDialog
        open={linkSheetDialogOpen}
        store={driveStore}
        folder={currentFolder}
        onOpenChange={setLinkSheetDialogOpen}
      />

      <DriveChatgptImportDialog
        open={chatgptImportOpen}
        onOpenChange={setChatgptImportOpen}
        onCloseFocus={() =>
          focusChatgptImportReturn(
            chatgptOpenerRef.current,
            viewHeaderRef.current,
          )
        }
        onImport={(entries) =>
          void runUpload(() => ({ entries, overflow: 0 }), { atRoot: true })
        }
      />

      <DriveDataRoomDialog
        store={allFilesStore}
        folder={dataRoomFolder}
        onOpenChange={(open) => {
          if (!open) setDataRoomFolder(null);
        }}
      />

      {/* Outside any one view: Workspace's Upload menu, the phone FAB and
          empty Recents all open these pickers. */}
      <Input
        id="file-upload"
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handlePickedFiles}
        disabled={uploading}
      />
      {/* `webkitdirectory` is not in React's input types, but every
          current browser reads it and hands back the files with
          `webkitRelativePath` set. */}
      <Input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handlePickedFiles}
        disabled={uploading}
        {...{ webkitdirectory: "" }}
      />

      {((!isTasksView && isWorkspaceView) || canWriteProjectFolder) && (
        <ListMobileCreateFab
          ariaLabel={t("uploadFab")}
          onOpen={openFilePicker}
          icon={Upload}
          progress={uploading ? uploadProgress : undefined}
        />
      )}

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {itemToDelete?.type === "folder"
                ? t("deleteFolderDialogTitle")
                : t("deleteDialogTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {itemToDelete?.type === "folder"
                ? t("deleteFolderDialogDescription", {
                    folderName: itemToDelete.name,
                  })
                : t("deleteDialogDescription", {
                    fileName: itemToDelete?.name || "",
                  })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("deleteDialogCancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
              onClick={(event) => {
                event.preventDefault();
                void handleDeleteConfirm();
              }}
            >
              {t("deleteDialogConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={createFolderDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            closeCreateFolderDialog();
          }
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event) => {
            const opener = folderDialogOpenerRef.current;
            if (!opener) return;
            folderDialogOpenerRef.current = null;
            event.preventDefault();
            (opener.isConnected
              ? opener
              : document.querySelector<HTMLElement>('form[role="search"] input')
            )?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("createFolderDialogTitle")}</DialogTitle>
            <DialogDescription>
              {t("createFolderDialogDescription")}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder={t("folderName")}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreateFolder();
              }
            }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={closeCreateFolderDialog}>
              {t("cancelAction")}
            </Button>
            <Button
              onClick={() => void handleCreateFolder()}
              disabled={creatingFolder || !newFolderName.trim()}
            >
              {t("createFolderDialogConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={moveDialogOpen} onOpenChange={setMoveDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {itemToMove
                ? t("moveDialogTitle", { itemName: itemToMove.name })
                : filesToMove.length === 1
                  ? t("moveDialogTitle", { itemName: filesToMove[0].name })
                  : t("moveFilesDialogTitle", { count: filesToMove.length })}
            </DialogTitle>
            <DialogDescription>{t("moveDialogDescription")}</DialogDescription>
          </DialogHeader>
          <div className="app-scrollbar max-h-96 space-y-2 overflow-y-auto">
            {loadingAllFolders ? (
              <p className="text-muted-foreground text-sm">
                {t("loadingFolders")}
              </p>
            ) : (
              availableDestinations.map((dest) => (
                <button
                  key={dest.path}
                  type="button"
                  disabled={foldersUnavailable}
                  onClick={() => {
                    setMoveNewFolderName("");
                    setSelectedDestination(dest.path);
                  }}
                  className={cn(
                    "text-foreground press hover:bg-accent flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors disabled:pointer-events-none disabled:opacity-50",
                    selectedDestination === dest.path &&
                      "bg-muted border-foreground",
                  )}
                >
                  <Folder className="text-muted-foreground size-4 shrink-0" />
                  <span className="line-clamp-1 flex-1">{dest.label}</span>
                </button>
              ))
            )}
          </div>
          {/* A folder exists once something is in it, so moving into a new
              name creates it. */}
          <div className="flex items-center gap-2">
            <FolderPlus
              aria-hidden
              className="text-muted-foreground size-4 shrink-0"
            />
            <Input
              value={moveNewFolderName}
              aria-label={t("moveNewFolderLabel")}
              placeholder={t("moveNewFolderPlaceholder")}
              onChange={(event) => {
                const name = event.target.value;
                setMoveNewFolderName(name);
                const trimmed = name.trim().replaceAll("/", " ");
                setSelectedDestination(
                  trimmed
                    ? currentFolder
                      ? `${currentFolder}/${trimmed}`
                      : trimmed
                    : null,
                );
              }}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setMoveDialogOpen(false);
                setItemToMove(null);
                setSelectedDestination(null);
              }}
            >
              {t("cancelAction")}
            </Button>
            <Button
              onClick={() => void handleMoveConfirm()}
              disabled={
                movingItem ||
                foldersQuery.isFetching ||
                !hasValidMoveDestination
              }
            >
              {t("moveHere")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={copyDialogOpen}
        onOpenChange={(open) => {
          setCopyDialogOpen(open);
          if (!open) {
            setTaskFileToCopy(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("copyToFilesDialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("copyToFilesDialogDescription", {
                fileName:
                  taskFileToCopy?.type === "task-file"
                    ? taskFileToCopy.name
                    : "",
                workspace: storeRootLabel,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={copying}>
              {t("deleteDialogCancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              loading={copying}
              onClick={(event) => {
                event.preventDefault();
                void handleCopyConfirm();
              }}
            >
              {t("copyToFilesDialogConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </RoomFileDropZone>
  );
}
