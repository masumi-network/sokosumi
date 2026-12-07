import { expectConsole } from "@sokosumi/utils/test-console";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const useSessionMock = vi.fn();
const listDriveItemsMock = vi.fn();
const deleteDriveFilesDeleteMock = vi.fn();
const deleteDriveFoldersDeleteMock = vi.fn();
const patchDriveFilesRenameMock = vi.fn();
const patchDriveFoldersRenameMock = vi.fn();
const patchDriveFilesMoveMock = vi.fn();
const postDriveFoldersMock = vi.fn();
const postDriveTasksCopyMock = vi.fn();
const getProjectsByIdMock = vi.fn();
const getTasksByIdMock = vi.fn();
const getUsersByIdOrganizationsMock = vi.fn();
const replaceMock = vi.fn();
const pushMock = vi.fn();
const useIsMobileMock = vi.fn(() => false);

let searchParams = new URLSearchParams();

vi.mock("@/hooks/effects/use-mobile", () => ({
  useIsMobile: () => useIsMobileMock(),
  useIsMobileMedia: () => useIsMobileMock(),
  MOBILE_BREAKPOINT: 768,
}));

vi.mock("@/config/env.public", () => ({
  getEnvPublicConfig: () => ({ NEXT_PUBLIC_KEYBOARD_INPUT_DEBOUNCE_TIME: 0 }),
}));

function translate(key: string) {
  return key;
}

const formatDateTime = () => "Aug 25, 2026";
const formatNumber = (value: number) => String(value);

vi.mock("next-intl", () => ({
  useTimeZone: () => "UTC",
  useTranslations: () => translate,
  useFormatter: () => ({
    dateTime: formatDateTime,
    number: formatNumber,
  }),
  useLocale: () => "en",
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuLabel: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
    ...props
  }: {
    children: ReactNode;
    onSelect?: (event: { preventDefault: () => void }) => void;
    disabled?: boolean;
  } & Record<string, unknown>) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onSelect?.({ preventDefault: () => undefined })}
      {...props}
    >
      {children}
    </button>
  ),
  DropdownMenuCheckboxItem: ({
    children,
    checked,
    onCheckedChange,
    onSelect,
    ...props
  }: {
    children: ReactNode;
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    onSelect?: (event: { preventDefault: () => void }) => void;
  } & Record<string, unknown>) => (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={() => {
        onCheckedChange?.(true);
        onSelect?.({ preventDefault: () => undefined });
      }}
      {...props}
    >
      {children}
    </button>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: replaceMock,
    push: pushMock,
  }),
  useSearchParams: () => searchParams,
  usePathname: () => "/drive",
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/lib/auth/auth.client", () => ({
  useSession: (...args: unknown[]) => useSessionMock(...args),
}));

vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => ({ id: "browser-core-client" }),
}));

vi.mock("@sokosumi/core-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/core-client")>()),
  deleteDriveFilesDelete: (...args: unknown[]) =>
    deleteDriveFilesDeleteMock(...args),
  deleteDriveFoldersDelete: (...args: unknown[]) =>
    deleteDriveFoldersDeleteMock(...args),
  getUsersByIdOrganizations: (...args: unknown[]) =>
    getUsersByIdOrganizationsMock(...args),
  patchDriveFilesMove: (...args: unknown[]) => patchDriveFilesMoveMock(...args),
  patchDriveFilesRename: (...args: unknown[]) =>
    patchDriveFilesRenameMock(...args),
  patchDriveFoldersRename: (...args: unknown[]) =>
    patchDriveFoldersRenameMock(...args),
  postDriveFolders: (...args: unknown[]) => postDriveFoldersMock(...args),
  postDriveTasksCopy: (...args: unknown[]) => postDriveTasksCopyMock(...args),
  getProjectsById: (...args: unknown[]) => getProjectsByIdMock(...args),
  getTasksById: (...args: unknown[]) => getTasksByIdMock(...args),
}));

vi.mock("@/lib/utils/drive-file-list.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/utils/drive-file-list.client")>();
  return {
    ...actual,
    listDriveItems: (...args: unknown[]) => listDriveItemsMock(...args),
  };
});

const fetchWorkspaceFoldersMock = vi.fn();
const fetchWorkspaceLabelsMock = vi.fn();
const fetchFileSearchPageMock = vi.fn();
const useSelectedScopeProjectMock = vi.fn();

vi.mock("@/lib/utils/file-search.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/utils/file-search.client")>();
  return {
    ...actual,
    fetchFileSearchPage: (...args: unknown[]) =>
      fetchFileSearchPageMock(...args),
    fetchWorkspaceFolders: (...args: unknown[]) =>
      fetchWorkspaceFoldersMock(...args),
    fetchWorkspaceLabels: (...args: unknown[]) =>
      fetchWorkspaceLabelsMock(...args),
  };
});

vi.mock("@/app/components/project-scope/use-scope-projects", () => ({
  useSelectedScopeProject: (...args: unknown[]) =>
    useSelectedScopeProjectMock(...args),
}));

const fetchDataRoomsMock = vi.fn();
const fetchDataRoomMock = vi.fn();
const updateDataRoomMock = vi.fn();
const inviteToDataRoomMock = vi.fn();

vi.mock("@/lib/utils/data-room.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/data-room.client")>()),
  fetchDataRooms: (...args: unknown[]) => fetchDataRoomsMock(...args),
  fetchDataRoom: (...args: unknown[]) => fetchDataRoomMock(...args),
  updateDataRoom: (...args: unknown[]) => updateDataRoomMock(...args),
  inviteToDataRoom: (...args: unknown[]) => inviteToDataRoomMock(...args),
}));

const fetchDriveTasksPageMock = vi.fn();
const fetchDriveRecentsPageMock = vi.fn();

vi.mock("@/lib/utils/drive-tasks-list.client", () => ({
  fetchDriveTasksPage: (...args: unknown[]) => fetchDriveTasksPageMock(...args),
}));

vi.mock("@/lib/utils/drive-recents-list.client", () => ({
  fetchDriveRecentsPage: (...args: unknown[]) =>
    fetchDriveRecentsPageMock(...args),
}));

vi.mock("@/app/drive/components/drive-cmo-project-banner", () => ({
  DriveCmoProjectBanner: () => null,
}));

vi.mock("@/app/drive/components/drive-tasks-filters", () => ({
  DriveTasksFilters: ({
    projectId,
    taskId,
    selectedProject,
    selectedTask,
    hideMobileTrigger,
    sheetOpen,
    onSheetOpenChange,
  }: {
    projectId?: string | null;
    taskId?: string | null;
    selectedProject?: { id: string; name: string } | null;
    selectedTask?: { id: string; name: string } | null;
    hideMobileTrigger?: boolean;
    sheetOpen?: boolean;
    onSheetOpenChange?: (open: boolean) => void;
  }) => {
    const { createPortal } = require("react-dom") as typeof import("react-dom");
    return (
      <div
        data-testid="drive-tasks-filters-stub"
        data-project-id={projectId ?? ""}
        data-task-id={taskId ?? ""}
        data-selected-project={selectedProject?.name ?? ""}
        data-selected-task={selectedTask?.name ?? ""}
      >
        {!hideMobileTrigger ? (
          <button
            type="button"
            aria-label="filterTitle"
            onClick={() => onSheetOpenChange?.(true)}
          >
            filterTitle
          </button>
        ) : null}
        {sheetOpen
          ? createPortal(
              <div role="dialog" aria-label="filterTitle">
                filter sheet
              </div>,
              document.body,
            )
          : null}
      </div>
    );
  },
}));

const listDataTablesMock = vi.fn();

vi.mock("@/lib/services/data-table.client", () => ({
  dataTableService: {
    list: (...args: unknown[]) => listDataTablesMock(...args),
  },
}));

/**
 * Stands in for the shared `FilterDropdownMenu` the real control wraps, the
 * way `drive-tasks-filters` is stubbed above: these tests are about where the
 * control lives and what it drives, not about the dropdown's internals.
 */
vi.mock("@/app/drive/components/drive-tables-filters", () => ({
  DriveTablesFilters: ({
    archived,
    onArchivedChange,
  }: {
    archived: boolean;
    onArchivedChange: (archived: boolean) => void;
  }) => (
    <button
      type="button"
      data-testid="tables-archived-filter"
      data-archived={archived ? "true" : "false"}
      onClick={() => onArchivedChange(!archived)}
    >
      filterStatusLabel
    </button>
  ),
}));

/**
 * The catalog panel, stubbed.
 *
 * It renders at the Workspace root now, and these cases are about the page
 * shell — which tab is selected, which controls sit in the header row, what the
 * folder listing does. The real panel fetches through the generated client and
 * imports enough of the app that the worker aborts before it mounts
 * (`drive-all-files-panel.a11y.test.ts` documents the same measurement), so a
 * marker is what the shell needs to assert against.
 */
vi.mock("@/app/drive/components/drive-all-files-panel", () => ({
  DriveAllFilesPanel: ({
    initialQuery,
    initialFolder,
    onFolderChange,
    folderActions,
    virtualFolder,
    onMoveFiles,
    dataRoomPaths,
    emptyActions,
  }: {
    emptyActions?: React.ReactNode;
    initialQuery?: string;
    initialFolder?: string;
    onFolderChange?: (folder: string) => void;
    folderActions?: React.ReactNode;
    virtualFolder?: { label: string; onOpen: () => void };
    onMoveFiles?: (files: { pathname: string; name: string }[]) => void;
    dataRoomPaths?: readonly string[];
  }) => (
    <div
      data-testid="drive-all-files"
      data-room-paths={dataRoomPaths?.join("|") ?? ""}
      data-initial-query={initialQuery ?? ""}
      data-initial-folder={initialFolder ?? ""}
    >
      {/* The seam the real panel uses to tell the page head which folder is
          narrowing the list, so the folder actions there act on it. */}
      <button
        type="button"
        data-testid="drive-all-files-apply-folder"
        onClick={() => onFolderChange?.("Reports")}
      >
        facet
      </button>
      {/* The page's own folder controls, which the real panel seats beside
          the folder trail. */}
      {folderActions}
      {/* Two ticked uploads, handed to the page's move dialog. */}
      <button
        type="button"
        data-testid="drive-all-files-move"
        onClick={() =>
          onMoveFiles?.([
            { pathname: "drive/users/u1/deck.pdf", name: "deck.pdf" },
            { pathname: "drive/users/u1/notes.md", name: "notes.md" },
          ])
        }
      >
        move
      </button>
      {/* The page's create controls, which the real panel shows only in an
          empty catalog. */}
      <div data-testid="drive-all-files-empty">{emptyActions}</div>
      {virtualFolder ? (
        <button
          type="button"
          data-testid="drive-virtual-folder"
          onClick={virtualFolder.onOpen}
        >
          {virtualFolder.label}
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("@/components/ui/image-viewer", () => ({
  ImageViewer: ({
    images,
    activeSrc,
  }: {
    images: { src: string; alt: string }[];
    activeSrc: string | null;
  }) => {
    const active = images.find((image) => image.src === activeSrc);
    return active ? <div role="dialog" aria-label={active.alt} /> : null;
  },
}));

const uploadDriveFileMock = vi.fn();

vi.mock("@/lib/utils/drive-file-upload.client", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/utils/drive-file-upload.client")
  >()),
  uploadDriveFile: (...args: unknown[]) => uploadDriveFileMock(...args),
}));

vi.mock("@/components/ui/document-viewer", () => ({
  DocumentViewer: ({ open, fileName }: { open: boolean; fileName: string }) =>
    open ? <div role="dialog" aria-label={fileName} /> : null,
}));

import { toast } from "sonner";
import { DataRoomClient } from "@/app/company/data-rooms/[id]/data-room-client";
import { DrivePageClient } from "@/app/drive/drive-page-client";
import { DriveFilePicker } from "@/components/drive/drive-file-picker";
import {
  FILES_VIEW_MODE_COOKIE_NAME,
  type FilesViewMode,
  parseFilesViewMode,
} from "@/lib/ui-preferences/files-view-mode";
import { DriveFileUploadError } from "@/lib/utils/drive-file-upload.client";
import { driveQueryKeys } from "@/queries/drive";

function filesViewModeFromDocumentCookie(): FilesViewMode {
  const value = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${FILES_VIEW_MODE_COOKIE_NAME}=`))
    ?.slice(`${FILES_VIEW_MODE_COOKIE_NAME}=`.length);

  return parseFilesViewMode(value) ?? "list";
}

function createDriveQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 60_000,
        gcTime: Number.POSITIVE_INFINITY,
      },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
}

let queryClient = createDriveQueryClient();

function driveTree(defaultFilesViewMode: FilesViewMode = "list") {
  return (
    <NuqsTestingAdapter searchParams={searchParams} hasMemory>
      <QueryClientProvider client={queryClient}>
        <DrivePageClient defaultFilesViewMode={defaultFilesViewMode} />
      </QueryClientProvider>
    </NuqsTestingAdapter>
  );
}

function renderDrive(defaultFilesViewMode?: FilesViewMode) {
  return render(driveTree(defaultFilesViewMode));
}

function reportsFolder() {
  return {
    type: "folder" as const,
    name: "Reports",
    path: "Reports",
  };
}

function sessionFor(activeOrganizationId: string | null) {
  return {
    data: {
      user: { id: "user_1" },
      session: { activeOrganizationId },
    },
  };
}

function pendingSession() {
  return { data: null, isPending: true };
}

function listedStore() {
  const options = fetchDataRoomsMock.mock.calls.at(-1)?.[0] as {
    scope: string;
    organizationId?: string;
  };
  return options;
}

beforeEach(() => {
  fetchWorkspaceLabelsMock.mockResolvedValue([]);
  fetchDataRoomsMock.mockResolvedValue([]);
  fetchWorkspaceFoldersMock.mockResolvedValue([]);
  fetchFileSearchPageMock.mockResolvedValue({
    items: [],
    search: {
      hasMore: false,
      nextCursor: null,
      truncated: false,
      totalEstimate: 0,
      catalogIncomplete: false,
    },
  });
  useSelectedScopeProjectMock.mockReturnValue(null);
});

describe("DrivePage workspace remount", () => {
  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams("view=browse");
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    listDriveItemsMock.mockReset();
    patchDriveFoldersRenameMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);

    fetchDriveTasksPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });

    listDriveItemsMock.mockResolvedValue([reportsFolder()]);
    patchDriveFoldersRenameMock.mockResolvedValue({});
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: {
        data: [
          { id: "org_a", name: "Org A" },
          { id: "org_b", name: "Org B" },
        ],
      },
    });
  });

  it("stops offering folder actions on another workspace's folder", async () => {
    /**
     * The folder actions in the page head act on whichever folder is narrowing
     * the catalog. A workspace switch is a different corpus, so that folder is
     * not one of its folders — offering Delete on it would delete nothing, or
     * something else.
     */
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    useSessionMock.mockReturnValue(sessionFor("org_a"));

    const { rerender } = renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-delete-folder")).toBeInTheDocument();
    });

    useSessionMock.mockReturnValue(sessionFor("org_b"));
    rerender(driveTree());

    await waitFor(() => {
      expect(screen.queryByTestId("files-delete-folder")).toBeNull();
    });
    expect(patchDriveFoldersRenameMock).not.toHaveBeenCalled();
  });

  it("drops the folder query when the active organization changes", async () => {
    searchParams = new URLSearchParams("view=browse&folder=Reports");
    useSessionMock.mockReturnValue(sessionFor("org_a"));

    const { rerender } = renderDrive();

    await waitFor(() => {
      expect(fetchDataRoomsMock).toHaveBeenCalled();
    });
    expect(replaceMock).not.toHaveBeenCalled();

    useSessionMock.mockReturnValue(sessionFor("org_b"));
    rerender(driveTree());

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/drive");
    });
  });

  it("does not mount personal drive while the session is pending", async () => {
    useSessionMock.mockReturnValue(pendingSession());

    const { rerender } = renderDrive();

    expect(fetchDataRoomsMock).not.toHaveBeenCalled();

    useSessionMock.mockReturnValue(sessionFor("org_a"));
    rerender(driveTree());

    await waitFor(() => {
      expect(fetchDataRoomsMock).toHaveBeenCalled();
    });

    expect(listedStore()).toMatchObject({
      scope: "org",
      organizationId: "org_a",
    });
    expect(fetchDataRoomsMock).toHaveBeenCalledTimes(1);
  });

  it("does not remount as personal when the session briefly goes pending", async () => {
    useSessionMock.mockReturnValue(sessionFor("org_a"));

    const { rerender } = await act(async () => renderDrive());

    await waitFor(() => {
      expect(fetchDataRoomsMock).toHaveBeenCalled();
    });
    const callsAfterFirstLoad = fetchDataRoomsMock.mock.calls.length;

    useSessionMock.mockReturnValue(pendingSession());
    await act(async () => rerender(driveTree()));
    useSessionMock.mockReturnValue(sessionFor("org_a"));
    await act(async () => rerender(driveTree()));

    expect(fetchDataRoomsMock).toHaveBeenCalledTimes(callsAfterFirstLoad);
    expect(
      fetchDataRoomsMock.mock.calls.every(
        ([options]) =>
          (options as { scope: string }).scope === "org" &&
          (options as { organizationId?: string }).organizationId === "org_a",
      ),
    ).toBe(true);
  });

  it("does not refetch the same workspace after a refresh remount", async () => {
    useSessionMock.mockReturnValue(sessionFor("org_a"));

    const { rerender, unmount } = renderDrive();

    await waitFor(() => {
      expect(fetchDataRoomsMock).toHaveBeenCalledTimes(1);
    });

    useSessionMock.mockReturnValue(sessionFor("org_b"));
    rerender(driveTree());

    await waitFor(() => {
      expect(fetchDataRoomsMock).toHaveBeenCalledTimes(2);
    });
    expect(listedStore()).toMatchObject({
      scope: "org",
      organizationId: "org_b",
    });

    unmount();
    useSessionMock.mockReturnValue(sessionFor("org_b"));
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    expect(fetchDataRoomsMock).toHaveBeenCalledTimes(2);
    expect(
      fetchDataRoomsMock.mock.calls.filter(
        ([options]) =>
          (options as { organizationId?: string }).organizationId === "org_b",
      ),
    ).toHaveLength(1);
  });

  it("ignores a stale move-folder list after the workspace changes", async () => {
    const user = userEvent.setup();
    let resolveOrgAFolders: ((paths: string[]) => void) | undefined;
    listDriveItemsMock.mockResolvedValue([reportsFolder()]);
    fetchWorkspaceFoldersMock
      .mockImplementationOnce(
        () =>
          new Promise<string[]>((resolve) => {
            resolveOrgAFolders = resolve;
          }),
      )
      .mockResolvedValue(["OrgBOnly"]);

    // With a folder applied, so the page head offers the folder actions the
    // folder cards used to carry.
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    useSessionMock.mockReturnValue(sessionFor("org_a"));
    const { rerender } = renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-move-folder")).toBeInTheDocument();
    });
    // The head acts on the folder the deep link applied.
    expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
      "data-initial-folder",
      "Reports",
    );

    await user.click(screen.getByTestId("files-move-folder"));
    expect(screen.getByText("loadingFolders")).toBeVisible();

    useSessionMock.mockReturnValue(sessionFor("org_b"));
    rerender(driveTree());

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    /**
     * The facet was cleared by the workspace switch, so the page head has no
     * folder to act on. Applying one again through the catalog's own seam is
     * how the reader gets back there, and the dialog it opens is the one the
     * staleness is measured against.
     */
    await user.click(screen.getByTestId("drive-all-files-apply-folder"));
    await waitFor(() => {
      expect(screen.getByTestId("files-move-folder")).toBeInTheDocument();
    });
    await user.click(screen.getByTestId("files-move-folder"));

    await waitFor(() => {
      expect(screen.getByText("OrgBOnly")).toBeVisible();
    });

    await act(async () => {
      resolveOrgAFolders?.(["OrgAOnly"]);
    });

    expect(screen.queryByText("OrgAOnly")).not.toBeInTheDocument();
    expect(screen.getByText("OrgBOnly")).toBeVisible();
  });
});

describe("DrivePage move dialog", () => {
  it("offers nested folders as destinations", async () => {
    const user = userEvent.setup();
    queryClient = createDriveQueryClient();
    listDriveItemsMock.mockResolvedValue([reportsFolder()]);
    fetchWorkspaceFoldersMock.mockResolvedValue([
      "Reports",
      "Clients",
      "Clients/Acme",
    ]);
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    useSessionMock.mockReturnValue(sessionFor("org_a"));
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-move-folder")).toBeInTheDocument();
    });
    await user.click(screen.getByTestId("files-move-folder"));

    await waitFor(() => {
      expect(screen.getByText("Clients / Acme")).toBeVisible();
    });
  });

  it("shares the Drive folders cache key and disables destinations and submit while refetching", async () => {
    const user = userEvent.setup();
    queryClient = createDriveQueryClient();
    const store = { scope: "org" as const, organizationId: "org_a" };
    const refetchDeferred = Promise.withResolvers<string[]>();
    fetchWorkspaceFoldersMock.mockReset();
    fetchWorkspaceFoldersMock.mockResolvedValue([]);
    fetchWorkspaceFoldersMock.mockImplementationOnce(
      () => refetchDeferred.promise,
    );
    // Pre-seed the shared Drive folders cache (as the catalog facet populates).
    queryClient.setQueryData(driveQueryKeys.folders(store), [
      "Reports",
      "Clients",
    ]);
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    useSessionMock.mockReturnValue(sessionFor("org_a"));
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-move-folder")).toBeInTheDocument();
    });
    await user.click(screen.getByTestId("files-move-folder"));

    const clientsButton = await screen.findByRole("button", {
      name: "Clients",
    });
    expect(clientsButton).toBeVisible();
    // Stale time is 60s in this harness, so the shared cache avoids a duplicate fetch.
    expect(fetchWorkspaceFoldersMock).not.toHaveBeenCalled();

    await user.click(clientsButton);
    expect(screen.getByRole("button", { name: "moveHere" })).toBeEnabled();

    // While folders refetch after invalidation, cached destinations stay visible
    // but disabled (no loading text replacing them), and Submit is disabled.
    const invalidation = queryClient.invalidateQueries({
      queryKey: driveQueryKeys.prefix(store),
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Clients" })).toBeDisabled();
    });
    expect(screen.getByRole("button", { name: "Clients" })).toBeVisible();
    expect(screen.queryByText("loadingFolders")).toBeNull();
    expect(screen.getByRole("button", { name: "moveHere" })).toBeDisabled();

    await act(async () => {
      refetchDeferred.resolve(["Reports", "Archive"]);
      await invalidation;
    });

    const archiveButton = await screen.findByRole("button", {
      name: "Archive",
    });
    expect(archiveButton).toBeVisible();
    expect(archiveButton).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Clients" })).toBeNull();
    // Fresh response dropped Clients, so Submit stays disabled until a valid destination is chosen.
    expect(screen.getByRole("button", { name: "moveHere" })).toBeDisabled();
    await user.click(archiveButton);
    expect(screen.getByRole("button", { name: "moveHere" })).toBeEnabled();
    expect(fetchWorkspaceFoldersMock).toHaveBeenCalledTimes(1);
  });

  it("keeps destinations and submit disabled after a held-then-failed folders refresh while allowing a typed new folder", async () => {
    const user = userEvent.setup();
    queryClient = createDriveQueryClient();
    const store = { scope: "org" as const, organizationId: "org_a" };
    const failedRefetch = Promise.withResolvers<string[]>();
    fetchWorkspaceFoldersMock.mockReset();
    fetchWorkspaceFoldersMock.mockResolvedValue(["Reports", "Archive"]);
    fetchWorkspaceFoldersMock.mockImplementationOnce(
      () => failedRefetch.promise,
    );
    queryClient.setQueryData(driveQueryKeys.folders(store), [
      "Reports",
      "Clients",
    ]);
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    useSessionMock.mockReturnValue(sessionFor("org_a"));
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-move-folder")).toBeInTheDocument();
    });
    await user.click(screen.getByTestId("files-move-folder"));

    const clientsButton = await screen.findByRole("button", {
      name: "Clients",
    });
    await user.click(clientsButton);
    expect(screen.getByRole("button", { name: "moveHere" })).toBeEnabled();

    const failedInvalidation = queryClient.invalidateQueries({
      queryKey: driveQueryKeys.prefix(store),
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Clients" })).toBeDisabled();
    });
    expect(screen.getByRole("button", { name: "Clients" })).toBeVisible();
    expect(screen.queryByText("loadingFolders")).toBeNull();
    expect(screen.getByRole("button", { name: "moveHere" })).toBeDisabled();

    await act(async () => {
      failedRefetch.reject(new Error("folders refresh failed"));
      await failedInvalidation;
    });

    // After a failed refresh, listed destinations stay visible & disabled and Submit stays disabled.
    expect(screen.getByRole("button", { name: "Clients" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Clients" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "rootFolder" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "moveHere" })).toBeDisabled();

    // A typed new folder stays allowed after the failed refresh.
    const newFolderInput = screen.getByLabelText("moveNewFolderLabel");
    await user.type(newFolderInput, "Inbox");
    expect(screen.getByRole("button", { name: "moveHere" })).toBeEnabled();
    await user.clear(newFolderInput);
    expect(screen.getByRole("button", { name: "moveHere" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clients" })).toBeDisabled();

    // A subsequent successful read re-enables listed destinations.
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: driveQueryKeys.prefix(store),
      });
    });

    const archiveButton = await screen.findByRole("button", {
      name: "Archive",
    });
    expect(archiveButton).toBeEnabled();
    await user.click(archiveButton);
    expect(screen.getByRole("button", { name: "moveHere" })).toBeEnabled();
  });
});

describe("DrivePage tasks mobile toolbar", () => {
  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams("view=tasks");
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    listDriveItemsMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);

    fetchDriveTasksPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: {
        data: [{ id: "org_a", name: "Org A" }],
      },
    });
    useSessionMock.mockReturnValue(sessionFor("org_a"));
  });

  it("keeps recents and browse tabs visible in tasks view", async () => {
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalled();
    });

    expect(screen.getByRole("tab", { name: "recentsTab" })).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "workspaceTab" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    });
  });

  it("places the tasks actions menu beside the mobile search input", async () => {
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalled();
    });

    const mobileToolbar = screen.getByTestId("tasks-mobile-toolbar");
    expect(
      within(mobileToolbar).getByPlaceholderText("tasksSearchPlaceholder"),
    ).toBeVisible();
    expect(
      within(mobileToolbar).getByTestId("tasks-mobile-actions"),
    ).toBeVisible();
  });

  it("tasks mobile actions menu exposes sort and opens filter drawer", async () => {
    const user = userEvent.setup();

    renderDrive();

    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalled();
    });

    await user.click(screen.getByTestId("tasks-mobile-actions"));
    expect(screen.getByTestId("tasks-mobile-sort-name")).toBeVisible();
    expect(screen.getByTestId("tasks-mobile-filter")).toHaveTextContent(
      "filterTitle",
    );

    await user.click(screen.getByTestId("tasks-mobile-filter"));
    expect(screen.getByRole("dialog", { name: "filterTitle" })).toBeVisible();
  });
});

describe("DrivePage tasks view cache", () => {
  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams("view=tasks");
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    postDriveTasksCopyMock.mockReset();
    getProjectsByIdMock.mockReset();
    getTasksByIdMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);

    fetchDriveTasksPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    postDriveTasksCopyMock.mockResolvedValue({ data: {} });
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: { data: [{ id: "org_a", name: "Org A" }] },
    });
    useSessionMock.mockReturnValue(sessionFor("org_a"));
  });

  it("reads breadcrumb and filter names from the single drill-down response without extra breadcrumb queries or name lookups", async () => {
    searchParams = new URLSearchParams(
      "view=tasks&projectId=proj-p2&taskId=task-p2",
    );
    fetchDriveTasksPageMock.mockResolvedValueOnce({
      items: [
        {
          type: "task-file",
          id: "tf-1",
          name: "mockup-v2.pdf",
          fileUrl: "https://example.com/mockup-v2.pdf",
          size: 1024,
          mimeType: "application/pdf",
          updatedAt: new Date("2026-08-25T10:00:00.000Z"),
        },
      ],
      nextCursor: null,
      selectedProject: { id: "proj-p2", name: "Page 2 Project" },
      selectedTask: { id: "task-p2", name: "Page 2 Task" },
    });

    renderDrive();

    expect(await screen.findByText("mockup-v2.pdf")).toBeVisible();
    const nav = screen.getByRole("navigation", { name: "breadcrumbNavLabel" });
    expect(
      within(nav).getByRole("button", { name: "Page 2 Project" }),
    ).toBeVisible();
    expect(
      within(nav).getByRole("button", { name: "Page 2 Task" }),
    ).toBeVisible();
    expect(screen.getByTestId("drive-tasks-filters-stub")).toHaveAttribute(
      "data-selected-project",
      "Page 2 Project",
    );
    expect(screen.getByTestId("drive-tasks-filters-stub")).toHaveAttribute(
      "data-selected-task",
      "Page 2 Task",
    );
    expect(fetchDriveTasksPageMock).toHaveBeenCalledTimes(1);
    expect(getProjectsByIdMock).not.toHaveBeenCalled();
    expect(getTasksByIdMock).not.toHaveBeenCalled();
  });

  it("derives the parent project breadcrumb and filter selection on a cold task-only deep link", async () => {
    searchParams = new URLSearchParams("view=tasks&taskId=task-p2");
    fetchDriveTasksPageMock.mockResolvedValueOnce({
      items: [
        {
          type: "task-file",
          id: "tf-1",
          name: "solo-output.pdf",
          fileUrl: "https://example.com/solo-output.pdf",
          size: 512,
          mimeType: "application/pdf",
          updatedAt: new Date("2026-08-25T10:00:00.000Z"),
        },
      ],
      nextCursor: null,
      selectedProject: { id: "proj-p2", name: "Page 2 Project" },
      selectedTask: { id: "task-p2", name: "Page 2 Task" },
    });

    renderDrive();

    expect(await screen.findByText("solo-output.pdf")).toBeVisible();
    const nav = screen.getByRole("navigation", { name: "breadcrumbNavLabel" });
    expect(
      within(nav).getByRole("button", { name: "Page 2 Project" }),
    ).toBeVisible();
    expect(
      within(nav).getByRole("button", { name: "Page 2 Task" }),
    ).toBeVisible();
    const filterStub = screen.getByTestId("drive-tasks-filters-stub");
    expect(filterStub).toHaveAttribute("data-project-id", "proj-p2");
    expect(filterStub).toHaveAttribute(
      "data-selected-project",
      "Page 2 Project",
    );
    expect(filterStub).toHaveAttribute("data-selected-task", "Page 2 Task");
    expect(fetchDriveTasksPageMock).toHaveBeenCalledTimes(1);
  });

  it("keeps page-2 breadcrumb and filter names during a search that returns no rows without extra fetches", async () => {
    searchParams = new URLSearchParams(
      "view=tasks&projectId=proj-p2&taskId=task-p2",
    );
    fetchDriveTasksPageMock
      .mockResolvedValueOnce({
        items: [
          {
            type: "task-file",
            id: "tf-1",
            name: "mockup-v2.pdf",
            fileUrl: "https://example.com/mockup-v2.pdf",
            size: 1024,
            mimeType: "application/pdf",
            updatedAt: new Date("2026-08-25T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
        selectedProject: { id: "proj-p2", name: "Page 2 Project" },
        selectedTask: { id: "task-p2", name: "Page 2 Task" },
      })
      .mockResolvedValueOnce({
        items: [],
        nextCursor: null,
      });

    renderDrive();

    expect(await screen.findByText("mockup-v2.pdf")).toBeVisible();
    const nav = screen.getByRole("navigation", { name: "breadcrumbNavLabel" });
    expect(
      within(nav).getByRole("button", { name: "Page 2 Project" }),
    ).toBeVisible();
    expect(
      within(nav).getByRole("button", { name: "Page 2 Task" }),
    ).toBeVisible();

    const [searchInput] = screen.getAllByPlaceholderText(
      "tasksSearchPlaceholder",
    );
    fireEvent.change(searchInput!, { target: { value: "nonexistent" } });

    expect(await screen.findByText("tasksNoMatchTitle")).toBeVisible();
    expect(
      within(nav).getByRole("button", { name: "Page 2 Project" }),
    ).toBeVisible();
    expect(
      within(nav).getByRole("button", { name: "Page 2 Task" }),
    ).toBeVisible();
    const filterStub = screen.getByTestId("drive-tasks-filters-stub");
    expect(filterStub).toHaveAttribute(
      "data-selected-project",
      "Page 2 Project",
    );
    expect(filterStub).toHaveAttribute("data-selected-task", "Page 2 Task");
    expect(fetchDriveTasksPageMock).toHaveBeenCalledTimes(2);
    expect(fetchDriveTasksPageMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: "nonexistent" }),
    );
  });

  it("fetches the new task name once when selection changes during an empty search", async () => {
    searchParams = new URLSearchParams(
      "view=tasks&projectId=proj-p2&taskId=task-a",
    );
    fetchDriveTasksPageMock.mockImplementation(
      async (params: { q?: string; taskId?: string }) => {
        if (params.q) {
          return { items: [], nextCursor: null };
        }
        if (params.taskId === "task-a") {
          return {
            items: [
              {
                type: "task-file",
                id: "tf-a",
                name: "task-a-file.pdf",
                fileUrl: "https://example.com/task-a-file.pdf",
                size: 1024,
                mimeType: "application/pdf",
                updatedAt: new Date("2026-08-25T10:00:00.000Z"),
              },
            ],
            nextCursor: null,
            selectedProject: { id: "proj-p2", name: "Page 2 Project" },
            selectedTask: { id: "task-a", name: "Task A" },
          };
        }
        if (params.taskId === "task-b") {
          return {
            items: [],
            nextCursor: null,
            selectedProject: { id: "proj-p2", name: "Page 2 Project" },
            selectedTask: { id: "task-b", name: "Task B" },
          };
        }
        return { items: [], nextCursor: null };
      },
    );

    const { rerender } = renderDrive();

    expect(await screen.findByText("task-a-file.pdf")).toBeVisible();
    const nav = screen.getByRole("navigation", { name: "breadcrumbNavLabel" });
    expect(within(nav).getByRole("button", { name: "Task A" })).toBeVisible();

    const [searchInput] = screen.getAllByPlaceholderText(
      "tasksSearchPlaceholder",
    );
    fireEvent.change(searchInput!, { target: { value: "nonexistent" } });

    expect(await screen.findByText("tasksNoMatchTitle")).toBeVisible();
    expect(within(nav).getByRole("button", { name: "Task A" })).toBeVisible();
    expect(fetchDriveTasksPageMock).toHaveBeenCalledTimes(2);

    searchParams = new URLSearchParams(
      "view=tasks&projectId=proj-p2&taskId=task-b",
    );
    rerender(driveTree());

    expect(
      await within(nav).findByRole("button", { name: "Task B" }),
    ).toBeVisible();
    expect(
      within(nav).getByRole("button", { name: "Page 2 Project" }),
    ).toBeVisible();
    const filterStub = screen.getByTestId("drive-tasks-filters-stub");
    expect(filterStub).toHaveAttribute(
      "data-selected-project",
      "Page 2 Project",
    );
    expect(filterStub).toHaveAttribute("data-selected-task", "Task B");
    const unsearchedTaskBCalls = fetchDriveTasksPageMock.mock.calls.filter(
      ([args]) => !args?.q && args?.taskId === "task-b",
    );
    expect(unsearchedTaskBCalls).toHaveLength(1);
    const unsearchedTaskACalls = fetchDriveTasksPageMock.mock.calls.filter(
      ([args]) => !args?.q && args?.taskId === "task-a",
    );
    expect(unsearchedTaskACalls).toHaveLength(1);
  });

  it("refetches on return to Drive tasks view while keeping cached rows visible", async () => {
    const refetchDeferred = Promise.withResolvers<{
      items: unknown[];
      nextCursor: string | null;
    }>();

    fetchDriveTasksPageMock
      .mockResolvedValueOnce({
        items: [
          {
            type: "project",
            id: "proj-1",
            name: "Alpha",
            latestFileUpdatedAt: new Date("2026-08-25T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
      })
      .mockImplementationOnce(() => refetchDeferred.promise);

    const { unmount } = renderDrive();
    expect(await screen.findByText("Alpha")).toBeVisible();

    unmount();
    renderDrive();

    expect(screen.getByText("Alpha")).toBeVisible();
    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      refetchDeferred.resolve({
        items: [
          {
            type: "project",
            id: "proj-1",
            name: "Alpha",
            latestFileUpdatedAt: new Date("2026-08-25T10:00:00.000Z"),
          },
          {
            type: "project",
            id: "proj-2",
            name: "Beta",
            latestFileUpdatedAt: new Date("2026-08-26T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
      });
      await refetchDeferred.promise;
    });

    expect(await screen.findByText("Beta")).toBeVisible();
  });

  it("disables Load more while Copy to Files refreshes page one and shows Retry when Load more or refresh fails", async () => {
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=tasks&taskId=task-1");

    const file1 = {
      type: "task-file" as const,
      id: "tf-1",
      name: "mockup-v2.pdf",
      fileUrl: "https://example.com/mockup-v2.pdf",
      size: 1024,
      mimeType: "application/pdf",
      updatedAt: new Date("2026-08-25T10:00:00.000Z"),
    };
    const file2 = {
      type: "task-file" as const,
      id: "tf-2",
      name: "spec.pdf",
      fileUrl: "https://example.com/spec.pdf",
      size: 2048,
      mimeType: "application/pdf",
      updatedAt: new Date("2026-08-24T10:00:00.000Z"),
    };

    const copyRefreshDeferred = Promise.withResolvers<{
      items: unknown[];
      nextCursor: string | null;
    }>();

    fetchDriveTasksPageMock
      .mockResolvedValueOnce({ items: [file1], nextCursor: "cursor-2" })
      .mockImplementationOnce(() => copyRefreshDeferred.promise)
      .mockRejectedValueOnce(new Error("page 2 failed"))
      .mockResolvedValueOnce({ items: [file2], nextCursor: null })
      .mockRejectedValueOnce(new Error("page 1 refresh failed"))
      .mockResolvedValueOnce({ items: [file1, file2], nextCursor: null });

    renderDrive();

    expect(await screen.findByText("mockup-v2.pdf")).toBeVisible();
    expect(screen.getByRole("button", { name: "loadMore" })).toBeEnabled();

    // Production write flow: Copy to Files invalidates the Drive cache.
    await user.click(screen.getByRole("button", { name: "copyToFilesAction" }));
    await user.click(
      await screen.findByRole("button", { name: "copyToFilesDialogConfirm" }),
    );

    await waitFor(() => {
      expect(postDriveTasksCopyMock).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "loadMore" })).toBeDisabled();
    });
    expect(screen.getByText("mockup-v2.pdf")).toBeVisible();

    await act(async () => {
      copyRefreshDeferred.resolve({ items: [file1], nextCursor: "cursor-2" });
      await copyRefreshDeferred.promise;
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "loadMore" })).toBeEnabled();
    });

    // Next page fails: loaded page stays visible, Retry replaces Load more.
    await user.click(screen.getByRole("button", { name: "loadMore" }));
    const retryNext = await screen.findByRole("button", {
      name: "Files.retry",
    });
    expect(screen.getByText("mockup-v2.pdf")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("loadMoreTasksError");
    expect(screen.queryByRole("button", { name: "loadMore" })).toBeNull();

    await user.click(retryNext);
    expect(await screen.findByText("spec.pdf")).toBeVisible();
    expect(screen.getByText("mockup-v2.pdf")).toBeVisible();

    // Failed page-one refresh after another write keeps loaded rows and shows Retry.
    await user.click(
      screen.getAllByRole("button", { name: "copyToFilesAction" })[0]!,
    );
    await user.click(
      await screen.findByRole("button", { name: "copyToFilesDialogConfirm" }),
    );

    const retryRefresh = await screen.findByRole("button", {
      name: "Files.retry",
    });
    expect(screen.getByRole("alert")).toHaveTextContent("loadTasksError");
    expect(screen.getByText("mockup-v2.pdf")).toBeVisible();
    expect(screen.getByText("spec.pdf")).toBeVisible();

    await user.click(retryRefresh);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Files.retry" })).toBeNull();
    });
    expect(screen.getByText("mockup-v2.pdf")).toBeVisible();
    expect(screen.getByText("spec.pdf")).toBeVisible();
  });

  it("never renders a late workspace A tasks response under workspace B", async () => {
    const orgADeferred = Promise.withResolvers<{
      items: unknown[];
      nextCursor: string | null;
    }>();

    fetchDriveTasksPageMock
      .mockImplementationOnce(() => orgADeferred.promise)
      .mockResolvedValueOnce({
        items: [
          {
            type: "project",
            id: "proj-b",
            name: "Org B Project",
            latestFileUpdatedAt: new Date("2026-08-25T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
      });

    const { rerender } = renderDrive();
    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalledTimes(1);
    });

    useSessionMock.mockReturnValue(sessionFor("org_b"));
    rerender(driveTree());

    expect(await screen.findByText("Org B Project")).toBeVisible();

    await act(async () => {
      orgADeferred.resolve({
        items: [
          {
            type: "project",
            id: "proj-a",
            name: "Org A Project",
            latestFileUpdatedAt: new Date("2026-08-25T10:00:00.000Z"),
          },
        ],
        nextCursor: null,
      });
      await orgADeferred.promise;
    });

    expect(screen.queryByText("Org A Project")).toBeNull();
    expect(screen.getByText("Org B Project")).toBeVisible();
  });
});

describe("DrivePage recents view", () => {
  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams();
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    listDriveItemsMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);

    fetchDriveTasksPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: {
        data: [{ id: "org_a", name: "Org A" }],
      },
    });
    useSessionMock.mockReturnValue(sessionFor("org_a"));
  });

  it("loads recents by default and shows search without browse actions", async () => {
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalled();
    });

    expect(listDriveItemsMock).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "recentsTab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("recentsEmptyTitle")).toBeVisible();
    expect(screen.getAllByPlaceholderText("searchPlaceholder")).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: "createFolder" }),
    ).not.toBeInTheDocument();
  });

  it("empty Recents uploads through the picker and opens Workspace", async () => {
    const user = userEvent.setup();
    listDriveItemsMock.mockResolvedValue([]);
    uploadDriveFileMock.mockReset();
    uploadDriveFileMock.mockResolvedValue({ pathname: "a", fileUrl: null });
    const { container } = renderDrive();
    const upload = await screen.findByRole("button", { name: "uploadButton" });
    const input = container.querySelector<HTMLInputElement>("#file-upload")!;
    const pick = vi.spyOn(input, "click");
    await user.click(upload);
    expect(pick).toHaveBeenCalledOnce();

    fetchDriveRecentsPageMock.mockClear();
    const file = new File(["x"], "notes.txt", { type: "text/plain" });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalled();
    });
    expect(uploadDriveFileMock.mock.calls[0][0]).toBe(file);

    await user.click(
      screen.getByRole("button", { name: "recentsEmptyOpenWorkspace" }),
    );
    expect(screen.getByRole("tab", { name: "workspaceTab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("a filtered empty Recents offers no upload", async () => {
    const user = userEvent.setup();
    renderDrive();
    await screen.findByRole("button", { name: "uploadButton" });
    const [searchInput] = screen.getAllByPlaceholderText("searchPlaceholder");
    await user.type(searchInput, "nothing");
    await screen.findByText("noMatchTitle");
    expect(
      screen.queryByRole("button", { name: "uploadButton" }),
    ).not.toBeInTheDocument();
  });

  it("lists a recently changed table that opens its editor", async () => {
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [
        {
          kind: "table",
          tableId: "table_1",
          name: "Leads",
          activityAt: "2026-08-21T12:00:00.000Z",
          projectId: null,
        },
      ],
      nextCursor: null,
    });
    renderDrive();

    const link = await screen.findByRole("link", { name: /Leads/ });
    expect(link).toHaveAttribute("href", "/tables/table_1");
    expect(within(link).getAllByText("tableKind").length).toBeGreaterThan(0);
  });

  it("passes search query to recents fetch", async () => {
    const user = userEvent.setup();
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalled();
    });

    fetchDriveRecentsPageMock.mockClear();
    const [searchInput] = screen.getAllByPlaceholderText("searchPlaceholder");
    await user.type(searchInput, "report");

    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalledWith(
        expect.objectContaining({ q: "report" }),
      );
    });
  });

  it("opens browse for legacy folder links without view=browse", async () => {
    searchParams = new URLSearchParams("folder=Reports");

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    expect(fetchDriveRecentsPageMock).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "workspaceTab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("switches to browse when the browse tab is selected", async () => {
    const user = userEvent.setup();

    renderDrive();

    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalled();
    });

    await user.click(screen.getByRole("tab", { name: "workspaceTab" }));

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
  });

  it("invalidates Drive cache after rename, move, and delete from recents without a reload token", async () => {
    const user = userEvent.setup();
    const orgA = { scope: "org" as const, organizationId: "org_a" };
    const recentsFile = (
      name: string,
      pathname = `drive/orgs/org_a/${name}`,
    ) => ({
      kind: "drive-file" as const,
      name,
      fileUrl: `https://example.com/${pathname}`,
      pathname,
      size: 100,
      activityAt: "2026-08-28T10:00:00.000Z",
      resourceId: "res_1",
      category: null,
      tags: [],
      dataRoom: false,
    });

    patchDriveFilesRenameMock.mockReset();
    patchDriveFilesRenameMock.mockResolvedValue({});
    patchDriveFilesMoveMock.mockReset();
    patchDriveFilesMoveMock.mockResolvedValue({});
    deleteDriveFilesDeleteMock.mockReset();
    deleteDriveFilesDeleteMock.mockResolvedValue({});
    fetchWorkspaceFoldersMock.mockReset();
    fetchWorkspaceFoldersMock.mockResolvedValue(["Archive"]);

    const deleteRefetch = Promise.withResolvers<{
      items: unknown[];
      nextCursor: string | null;
    }>();

    fetchDriveRecentsPageMock
      .mockResolvedValueOnce({
        items: [recentsFile("notes.txt")],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        items: [recentsFile("renamed.txt")],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        items: [
          recentsFile("renamed.txt", "drive/orgs/org_a/Archive/renamed.txt"),
        ],
        nextCursor: null,
      })
      .mockImplementationOnce(() => deleteRefetch.promise);

    // Seed a cached catalog query to verify recents writes invalidate the shared prefix.
    const catalogKey = driveQueryKeys.folders(orgA);
    queryClient.setQueryData(catalogKey, ["Archive"]);

    renderDrive();

    expect(await screen.findByText("notes.txt")).toBeVisible();

    // Rename from recents invalidates shared Drive cache and updates recents.
    await user.click(screen.getByRole("button", { name: "renameAction" }));
    const renameInput = screen.getByDisplayValue("notes.txt");
    await user.clear(renameInput);
    await user.type(renameInput, "renamed.txt{Enter}");

    expect(await screen.findByText("renamed.txt")).toBeVisible();
    expect(patchDriveFilesRenameMock).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(catalogKey)?.isInvalidated).toBe(true);

    // Move from recents invalidates shared Drive cache and refetches recents.
    await user.click(screen.getByRole("button", { name: "moveAction" }));
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    await user.click(screen.getByRole("button", { name: "moveHere" }));

    await waitFor(() => {
      expect(patchDriveFilesMoveMock).toHaveBeenCalledTimes(1);
      expect(fetchDriveRecentsPageMock).toHaveBeenCalledTimes(3);
    });

    // Delete from recents drops the row immediately before the refetch returns.
    await user.click(screen.getByRole("button", { name: "deleteAction" }));
    await user.click(
      await screen.findByRole("button", { name: "deleteDialogConfirm" }),
    );

    await waitFor(() => {
      expect(deleteDriveFilesDeleteMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("renamed.txt")).toBeNull();
    });

    await act(async () => {
      deleteRefetch.resolve({ items: [], nextCursor: null });
      await deleteRefetch.promise;
    });
    expect(await screen.findByText("recentsEmptyTitle")).toBeVisible();
  });
});

describe("DrivePage files view mode", () => {
  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams();
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    listDriveItemsMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);
    document.cookie = "files_view_mode=; path=/; max-age=0";

    fetchDriveTasksPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [
        {
          kind: "drive-file",
          name: "notes.txt",
          fileUrl: "https://example.com/notes.txt",
          pathname: "notes.txt",
          size: 12,
          activityAt: "2026-08-28T10:00:00.000Z",
          resourceId: null,
          category: null,
          tags: [],
        },
      ],
      nextCursor: null,
    });
    listDriveItemsMock.mockResolvedValue([
      {
        type: "file" as const,
        name: "report.pdf",
        pathname: "report.pdf",
        fileUrl: "https://example.com/report.pdf",
        size: 100,
        uploadedAt: "2026-08-28T09:00:00.000Z",
      },
    ]);
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: {
        data: [{ id: "org_a", name: "Org A" }],
      },
    });
    useSessionMock.mockReturnValue(sessionFor("org_a"));
  });

  it("defaults to list layout on Recents, and hands the catalog the same mode", async () => {
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-layout-list")).toBeVisible();
    });
    expect(screen.getByRole("radio", { name: "viewList" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByTestId("files-layout-grid")).not.toBeInTheDocument();

    // The Workspace tab has no list of its own to lay out: it is the catalog,
    // which lays out its own rows from the mode this switch sets.
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "workspaceTab" }));

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("files-layout-list")).not.toBeInTheDocument();
    expect(screen.queryByTestId("files-layout-grid")).not.toBeInTheDocument();
  });

  it("shows a file's labels on Recents and filters by the tags in the URL", async () => {
    searchParams = new URLSearchParams("tags=tag_a,tag_b");
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [
        {
          kind: "drive-file",
          name: "promo.mp4",
          fileUrl: "https://example.com/promo.mp4",
          pathname: "promo.mp4",
          size: 12,
          activityAt: "2026-08-28T10:00:00.000Z",
          resourceId: "res_1",
          category: null,
          tags: [
            { labelId: "tag_a", displayName: "Marketing" },
            { labelId: "tag_b", displayName: "Content" },
          ],
        },
      ],
      nextCursor: null,
    });

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-recents-labels")).toBeVisible();
    });
    expect(screen.getByTestId("drive-recents-labels")).toHaveTextContent(
      "MarketingContent",
    );
    expect(fetchDriveRecentsPageMock).toHaveBeenCalledWith(
      expect.objectContaining({ tagLabelIds: ["tag_a", "tag_b"] }),
    );
    // A row that used to do nothing now opens.
    expect(screen.getByRole("button", { name: "promo.mp4" })).toBeVisible();
  });

  it("switches Recents to grid without refetching", async () => {
    const user = userEvent.setup();
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-layout-list")).toBeVisible();
    });

    const recentsCalls = fetchDriveRecentsPageMock.mock.calls.length;
    await user.click(screen.getByRole("radio", { name: "viewGrid" }));

    expect(screen.getByTestId("files-layout-grid")).toBeVisible();
    expect(screen.queryByTestId("files-layout-list")).not.toBeInTheDocument();
    expect(fetchDriveRecentsPageMock.mock.calls.length).toBe(recentsCalls);
  });

  it("restores the grid preference after remount", async () => {
    const user = userEvent.setup();
    const { unmount } = renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("files-layout-list")).toBeVisible();
    });

    await user.click(screen.getByRole("radio", { name: "viewGrid" }));
    expect(screen.getByTestId("files-layout-grid")).toBeVisible();

    unmount();
    queryClient = createDriveQueryClient();
    renderDrive(filesViewModeFromDocumentCookie());

    await waitFor(() => {
      expect(screen.getByTestId("files-layout-grid")).toBeVisible();
    });
    expect(screen.getByRole("radio", { name: "viewGrid" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("shows a grid skeleton while Recents is loading when grid is saved", async () => {
    document.cookie = "files_view_mode=grid; path=/";
    let resolveRecents!: (value: {
      items: unknown[];
      nextCursor: string | null;
    }) => void;
    fetchDriveRecentsPageMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRecents = resolve;
        }),
    );

    renderDrive(filesViewModeFromDocumentCookie());

    await waitFor(() => {
      expect(screen.getByTestId("files-layout-skeleton-grid")).toBeVisible();
    });
    expect(
      screen.queryByTestId("files-layout-skeleton-list"),
    ).not.toBeInTheDocument();

    await act(async () => {
      resolveRecents({
        items: [
          {
            kind: "drive-file",
            name: "notes.txt",
            fileUrl: "https://example.com/notes.txt",
            pathname: "notes.txt",
            size: 12,
            activityAt: "2026-08-28T10:00:00.000Z",
            resourceId: null,
            category: null,
            tags: [],
          },
        ],
        nextCursor: null,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("files-layout-grid")).toBeVisible();
    });
  });

  it("shows the layout switch on the Tasks special folder and respects grid", async () => {
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=tasks");
    fetchDriveTasksPageMock.mockResolvedValue({
      items: [
        {
          type: "project" as const,
          id: "proj_1",
          name: "Alpha",
          latestFileUpdatedAt: "2026-08-28T10:00:00.000Z",
        },
      ],
      nextCursor: null,
    });

    renderDrive();

    await waitFor(() => {
      expect(screen.getByText("Alpha")).toBeVisible();
    });
    expect(screen.getByTestId("files-view-mode-switch")).toBeVisible();
    expect(screen.getByTestId("files-layout-list")).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "viewGrid" }));

    expect(screen.getByTestId("files-layout-grid")).toBeVisible();
    expect(screen.queryByTestId("files-layout-list")).not.toBeInTheDocument();
    expect(screen.getByText("Alpha")).toBeVisible();
  });

  it("hides the view switch and forces list on mobile even when grid is saved", async () => {
    useIsMobileMock.mockReturnValue(true);
    document.cookie = "files_view_mode=grid; path=/";

    renderDrive(filesViewModeFromDocumentCookie());

    await waitFor(() => {
      expect(screen.getByTestId("files-layout-list")).toBeVisible();
    });
    expect(screen.queryByTestId("files-layout-grid")).not.toBeInTheDocument();

    const viewSwitch = screen.getByTestId("files-view-mode-switch");
    expect(viewSwitch.className).toContain("hidden");
    expect(viewSwitch.className).toContain("@2xl:flex");
  });

  it("hides task/project path under the filename in grid", async () => {
    const user = userEvent.setup();
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [
        {
          kind: "task-output",
          name: "result.png",
          fileUrl: "https://example.com/result.png",
          size: 42,
          activityAt: "2026-08-28T10:00:00.000Z",
          taskFileId: "tf_1",
          taskId: "task_1",
          taskName: "Launch prep",
          projectId: "proj_1",
          projectName: "Alpha",
        },
      ],
      nextCursor: null,
    });

    renderDrive();

    await waitFor(() => {
      expect(screen.getByText("result.png")).toBeVisible();
    });
    expect(screen.getByText("Launch prep · Alpha")).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "viewGrid" }));

    expect(screen.getByTestId("files-layout-grid")).toBeVisible();
    expect(screen.getByText("result.png")).toBeVisible();
    expect(screen.queryByText("Launch prep · Alpha")).not.toBeInTheDocument();
  });

  it("renders no folder cards on the Workspace tab", async () => {
    /**
     * The grid is what the catalog replaced. It listed folders above the
     * catalog's own list, so a reader met browse-by-folder and
     * search-the-catalog stacked on one screen and picked neither.
     *
     * A folder is a facet inside the catalog now: `?folder=` pre-applies one,
     * and the filter sheet changes it.
     */
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([
      { type: "folder" as const, name: "Reports", path: "Reports" },
    ]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Reports" })).toBeNull();
    expect(screen.queryByTestId("drive-item-more-actions")).toBeNull();
  });

  it("moves ticked files into a new folder in one go", async () => {
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([]);
    patchDriveFilesMoveMock.mockResolvedValue({ data: {} });

    renderDrive();
    await user.click(await screen.findByTestId("drive-all-files-move"));
    expect(await screen.findByText("moveFilesDialogTitle")).toBeInTheDocument();

    await user.type(
      screen.getByLabelText("moveNewFolderLabel"),
      "Masumi Fundraising",
    );
    await user.click(screen.getByRole("button", { name: "moveHere" }));

    await waitFor(() =>
      expect(patchDriveFilesMoveMock).toHaveBeenCalledTimes(2),
    );
    expect(patchDriveFilesMoveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          sourcePathname: "drive/users/u1/deck.pdf",
          targetFolderPath: "Masumi Fundraising",
          itemType: "file",
        },
      }),
    );
  });

  it("carries a folder deep link into the catalog as a facet", async () => {
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    // Links to `?folder=` shipped, and they still land on the same files —
    // narrowed inside one list rather than switching into another.
    expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
      "data-initial-folder",
      "Reports",
    );
  });

  it("workspace mobile header folds create folder and task outputs into one menu", async () => {
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    // Desktop create-folder control remains in the header for wide containers.
    expect(
      screen.getAllByRole("button", { name: "createFolder" }).length,
    ).toBeGreaterThan(0);
    // The menu shares the tab row, so no second control row sits above the list.
    const header = screen.getByTestId("files-desktop-header");
    await user.click(
      within(header).getByRole("button", { name: "moreActions" }),
    );

    // Sokosumi Projects is a folder row now, not a menu item.
    expect(screen.queryByTestId("files-mobile-tasks-outputs")).toBeNull();
    expect(screen.getByTestId("files-mobile-create-folder")).toHaveTextContent(
      "createFolder",
    );

    await user.click(screen.getByTestId("files-mobile-create-folder"));
    expect(
      screen.getByRole("dialog", { name: "createFolderDialogTitle" }),
    ).toBeVisible();
  });

  it("puts desktop tabs and folder actions on one header row", async () => {
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    const header = screen.getByTestId("files-desktop-header");
    expect(header.className).toContain("flex-col");
    expect(header.className).toContain("@xl:flex-row");
    expect(
      within(header).getByRole("tab", { name: "recentsTab" }),
    ).toBeVisible();
    expect(
      within(header).getAllByRole("button", { name: "createFolder" }).at(-1)!,
    ).toBeVisible();
    // And no search field: the catalog's own is the first thing on the page.
    expect(
      within(header).queryByPlaceholderText("searchPlaceholder"),
    ).toBeNull();
  });
});

describe("DrivePage files sort", () => {
  const onUrlUpdate = vi.fn();

  function renderDriveWithUrlSpy(defaultFilesViewMode: FilesViewMode = "list") {
    return render(
      <NuqsTestingAdapter
        searchParams={searchParams}
        hasMemory
        onUrlUpdate={onUrlUpdate}
      >
        <QueryClientProvider client={queryClient}>
          <DrivePageClient defaultFilesViewMode={defaultFilesViewMode} />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );
  }

  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams("view=browse");
    onUrlUpdate.mockReset();
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    // The Tables view lists none unless a test says otherwise.
    listDataTablesMock.mockResolvedValue({ items: [], nextCursor: null });
    listDriveItemsMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);

    fetchDriveTasksPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    listDriveItemsMock.mockResolvedValue([reportsFolder()]);
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: {
        data: [{ id: "org_a", name: "Org A" }],
      },
    });
    useSessionMock.mockReturnValue(sessionFor("org_a"));
  });

  it("Tasks omit default shows Date; an explicit choice stays in URL and fetch", async () => {
    const user = userEvent.setup();
    /**
     * The Tasks view, because that is the only list left that this control
     * orders. The Workspace tab is the catalog, ordered by relevance or
     * recency, and a sort control that does not reorder the list under it is
     * the kind of thing this tab was merged to remove.
     */
    searchParams = new URLSearchParams("view=tasks");
    renderDriveWithUrlSpy();

    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalled();
    });

    const tasksCall = fetchDriveTasksPageMock.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    expect(tasksCall.sortBy).toBeUndefined();
    expect(tasksCall.sortOrder).toBeUndefined();
    // The tasks surface's own default, which is recency.
    expect(screen.getByTestId("files-sort-trigger")).toHaveTextContent(
      /sortByDate|Date/i,
    );

    await user.click(screen.getByTestId("files-sort-trigger"));
    await user.click(screen.getByTestId("files-sort-name"));

    await waitFor(() => {
      expect(onUrlUpdate).toHaveBeenCalled();
    });
    const lastUpdate = onUrlUpdate.mock.calls.at(-1)?.[0] as {
      searchParams: URLSearchParams;
    };
    expect(lastUpdate.searchParams.get("sortBy")).toBe("name");
    expect(lastUpdate.searchParams.get("sortOrder")).toBe("asc");
    expect(lastUpdate.searchParams.get("view")).toBe("tasks");

    await waitFor(() => {
      const options = fetchDriveTasksPageMock.mock.calls.at(-1)?.[0] as Record<
        string,
        unknown
      >;
      expect(options.sortBy).toBe("name");
      expect(options.sortOrder).toBe("asc");
    });

    // And back to the surface's default, which is carried by absence.
    await user.click(screen.getByTestId("files-sort-trigger"));
    await user.click(screen.getByTestId("files-sort-date"));

    await waitFor(() => {
      const update = onUrlUpdate.mock.calls.at(-1)?.[0] as {
        searchParams: URLSearchParams;
      };
      expect(update.searchParams.get("sortBy")).toBeNull();
      expect(update.searchParams.get("sortOrder")).toBeNull();
    });
  });

  it("keeps the view and project params when sort is applied", async () => {
    searchParams = new URLSearchParams("view=tasks&projectId=p-1");
    const user = userEvent.setup();
    renderDriveWithUrlSpy();

    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalled();
    });

    await user.click(screen.getByTestId("files-sort-trigger"));
    await user.click(screen.getByTestId("files-sort-type"));

    await waitFor(() => {
      expect(onUrlUpdate).toHaveBeenCalled();
    });
    const lastUpdate = onUrlUpdate.mock.calls.at(-1)?.[0] as {
      searchParams: URLSearchParams;
    };
    expect(lastUpdate.searchParams.get("view")).toBe("tasks");
    expect(lastUpdate.searchParams.get("projectId")).toBe("p-1");
    expect(lastUpdate.searchParams.get("sortBy")).toBe("type");
    expect(lastUpdate.searchParams.get("sortOrder")).toBe("asc");
  });

  it("recents omits sort params even when URL has sort", async () => {
    searchParams = new URLSearchParams("sortBy=name&sortOrder=asc");
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalled();
    });

    expect(listDriveItemsMock).not.toHaveBeenCalled();
    const recentsCall = fetchDriveRecentsPageMock.mock.calls.at(
      -1,
    )?.[0] as Record<string, unknown>;
    expect(recentsCall).not.toHaveProperty("sortBy");
    expect(recentsCall).not.toHaveProperty("sortOrder");
    expect(screen.queryByTestId("files-sort-trigger")).not.toBeInTheDocument();
  });

  it("omitted default does not send a sort override on the catalog", async () => {
    searchParams = new URLSearchParams();
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalled();
    });
    const recentsCall = fetchDriveRecentsPageMock.mock.calls.at(
      -1,
    )?.[0] as Record<string, unknown>;
    expect(recentsCall).not.toHaveProperty("sortBy");
    expect(recentsCall).not.toHaveProperty("sortOrder");

    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "workspaceTab" }));

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(listDriveItemsMock).not.toHaveBeenCalled();
    // The tab is the catalog, which this control would not order. Its presence
    // on the Tasks view is covered by the two cases above.
    expect(screen.queryByTestId("files-sort-trigger")).toBeNull();
  });
});

describe("DrivePage workspace tab and breadcrumb root", () => {
  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams("view=browse");
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    listDriveItemsMock.mockReset();
    listDataTablesMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);

    fetchDriveTasksPageMock.mockResolvedValue({ items: [], nextCursor: null });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    listDriveItemsMock.mockResolvedValue([reportsFolder()]);
    listDataTablesMock.mockResolvedValue({ items: [], nextCursor: null });
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: { data: [{ id: "org_a", name: "Org A" }] },
    });
    useSessionMock.mockReturnValue(sessionFor("org_a"));
  });

  it("names the second tab for the view, not for the organization", async () => {
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    expect(screen.getByRole("tab", { name: "workspaceTab" })).toBeVisible();
    // The organization name used to be the tab's label, so it must no longer
    // name any tab on this page.
    expect(screen.queryByRole("tab", { name: "Org A" })).toBeNull();
  });

  it("drops the breadcrumb root chip at the workspace root", async () => {
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    // The chip carried the organization name and an aria-label of its own.
    expect(
      screen.queryByRole("navigation", { name: "breadcrumbNavLabel" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Org A" })).toBeNull();
  });

  it("draws no folder trail, because there is nowhere to walk to", async () => {
    /**
     * A folder is a facet inside the catalog, not a place the reader navigates
     * into, so there is no path to walk back up. The applied folder shows as a
     * removable chip inside the catalog instead — one representation of one
     * thing, rather than a trail in the head and a chip in the list.
     */
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("navigation", { name: "breadcrumbNavLabel" }),
    ).toBeNull();
  });

  /**
   * The row is `@xl:items-center`, so from `@xl` up its height is its tallest
   * child's and the 36px tab strip is centred in it: any control still 40px
   * there lifts the row and moves the strip, and the page under it, by 2px on
   * a tab switch. happy-dom computes no layout, so this asserts the rule that
   * produces the height rather than the height.
   *
   * It is deliberately a sweep over every control in the row, not a check of
   * one known control: the previous version asserted `md:h-8` on the search
   * box alone and passed while the jump was still live at 624px, 700px and
   * 760px, because `md:` is a viewport query and this row's layout is driven
   * by container queries.
   */
  function headerRowControls(): HTMLElement[] {
    const header = screen.getByTestId("files-desktop-header");
    return [
      ...header.querySelectorAll<HTMLElement>(
        'button, input:not([type="file"]), [role="tablist"]',
      ),
    ];
  }

  function assertHeaderRowHeightContract(controls: HTMLElement[]) {
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      const classes = control.className;
      if (classes.includes("h-10")) {
        // A 40px control is fine while the row is stacked, but it has to step
        // down on the row's own container query.
        expect(
          classes,
          `${control.tagName} "${(control.textContent || "").trim().slice(0, 24)}" is h-10 without the @xl step-down`,
        ).toContain("@xl:h-8");
      }
      // A viewport step in this row is the F1 defect: it disagrees with the
      // container queries that decide when the row becomes a centred row.
      expect(
        classes,
        `${control.tagName} "${(control.textContent || "").trim().slice(0, 24)}" steps on a viewport query in a container-query row`,
      ).not.toContain("md:h-8");
    }
  }

  it("keeps every Recents header-row control at the tab strip's height", async () => {
    searchParams = new URLSearchParams();
    renderDrive();
    await waitFor(() => {
      expect(fetchDriveRecentsPageMock).toHaveBeenCalled();
    });

    const controls = headerRowControls();
    assertHeaderRowHeightContract(controls);
    // The search box is the one control here that is not `size="sm"`.
    const search = within(
      screen.getByTestId("files-desktop-header"),
    ).getByPlaceholderText("searchPlaceholder");
    expect(search.className).toMatch(/(?:^| )h-8(?: |$)/);
  });

  it("keeps every Workspace header-row control at the tab strip's height", async () => {
    searchParams = new URLSearchParams("view=browse");
    renderDrive();
    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    assertHeaderRowHeightContract(headerRowControls());
  });

  it("keeps the tasks-view breadcrumb root crumb at every depth", async () => {
    searchParams = new URLSearchParams("view=tasks");
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalled();
    });

    // The tasks view shares the workspace tab, so its tab is already selected
    // and cannot navigate: unlike the browse trail, this nav must render its
    // root crumb even at the root or the file root becomes unreachable here.
    const nav = screen.getByRole("navigation", { name: "breadcrumbNavLabel" });
    const root = within(nav).getByRole("button", { name: "workspaceTab" });
    expect(root).toBeVisible();
    expect(root.tagName).toBe("BUTTON");
    // The organization chip this replaced carried an icon and the org name.
    expect(root.querySelector("svg")).toBeNull();
    expect(within(nav).queryByRole("button", { name: "Org A" })).toBeNull();

    await userEvent.setup().click(root);
    expect(pushMock.mock.calls.at(-1)?.[0]).toContain("view=workspace");
  });

  it("drops the tables-only archived param when navigating away", async () => {
    // The tasks trail's root crumb, which is the one control left that rebuilds
    // the query from the current URL. Only the tables list reads `archived`, so
    // left in it rides into the catalog and into shared links.
    searchParams = new URLSearchParams("view=tasks&archived=true");
    renderDrive();

    await waitFor(() => {
      expect(fetchDriveTasksPageMock).toHaveBeenCalled();
    });

    const nav = screen.getByRole("navigation", { name: "breadcrumbNavLabel" });
    await userEvent
      .setup()
      .click(within(nav).getByRole("button", { name: "workspaceTab" }));

    const pushed = pushMock.mock.calls.at(-1)?.[0] as string;
    expect(pushed).toContain("view=workspace");
    expect(pushed).not.toContain("archived");
  });
});

describe("one catalog, not two", () => {
  beforeEach(() => {
    queryClient = createDriveQueryClient();
    searchParams = new URLSearchParams("view=workspace");
    replaceMock.mockReset();
    pushMock.mockReset();
    useSessionMock.mockReset();
    listDriveItemsMock.mockReset();
    fetchDataRoomMock.mockReset();
    getUsersByIdOrganizationsMock.mockReset();
    fetchDriveTasksPageMock.mockReset();
    fetchDriveRecentsPageMock.mockReset();
    listDataTablesMock.mockReset();
    useIsMobileMock.mockReset();
    useIsMobileMock.mockReturnValue(false);

    fetchDriveTasksPageMock.mockResolvedValue({ items: [], nextCursor: null });
    fetchDriveRecentsPageMock.mockResolvedValue({
      items: [],
      nextCursor: null,
    });
    listDataTablesMock.mockResolvedValue([]);
    getUsersByIdOrganizationsMock.mockResolvedValue({
      data: { data: [{ id: "org_a", name: "Org A" }] },
    });
    useSessionMock.mockReturnValue(sessionFor("org_a"));
  });

  it("offers two tabs: Recents and Workspace, and no Tables or All files tab", async () => {
    listDriveItemsMock.mockResolvedValue([]);
    renderDrive();

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "recentsTab" })).toBeVisible();
    });

    // Two tabs listing the same files was the defect. Workspace is the
    // catalog now, so there is nothing for a fourth tab to hold.
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: "workspaceTab" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "tablesTab" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "allFilesTab" })).toBeNull();
  });

  it("renders the catalog at the Workspace root, with the Workspace tab selected", async () => {
    listDriveItemsMock.mockResolvedValue([]);
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.getByRole("tab", { name: "workspaceTab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("keeps folder management, in the one place left that can hold it", async () => {
    /**
     * Rename, move and delete lived on the folder cards and nowhere else in the
     * product, so deleting the grid would have deleted folder management with
     * it. They are in the page head's actions menu now, acting on the folder
     * that is narrowing the catalog.
     */
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.getByTestId("files-rename-folder")).toBeInTheDocument();
    expect(screen.getByTestId("files-move-folder")).toBeInTheDocument();
    expect(screen.getByTestId("files-delete-folder")).toBeInTheDocument();
    // The Tasks button is gone; Sokosumi Projects is a folder row at the root.
    expect(screen.queryByTestId("files-tasks-outputs")).toBeNull();
  });

  it("lands in a folder it just created, so the folder is not lost", async () => {
    /**
     * The facet list names folders that hold a file. A folder created a second
     * ago holds nothing, so without this it could not be selected, uploaded
     * into, renamed or deleted: created and then invisible forever. Found by
     * driving a preview.
     */
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([]);
    postDriveFoldersMock.mockResolvedValue({ response: { ok: true } });

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });

    const header = screen.getByTestId("files-desktop-header");
    await user.click(
      within(header).getAllByRole("button", { name: "createFolder" }).at(-1)!,
    );
    await user.type(screen.getByPlaceholderText("folderName"), "Reports");
    await user.click(
      screen.getByRole("button", { name: "createFolderDialogConfirm" }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("files-delete-folder")).toBeInTheDocument();
    });
  });

  it("empty Workspace uploads and creates folders in the folder being shown", async () => {
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([]);
    postDriveFoldersMock.mockResolvedValue({ response: { ok: true } });

    const { container } = renderDrive();
    await user.click(await screen.findByTestId("drive-all-files-apply-folder"));

    const empty = screen.getByTestId("drive-all-files-empty");
    const input = container.querySelector<HTMLInputElement>("#file-upload")!;
    const pick = vi.spyOn(input, "click");
    await user.click(
      within(empty).getByRole("button", { name: "uploadButton" }),
    );
    expect(pick).toHaveBeenCalledOnce();

    await user.click(
      within(empty).getByRole("button", { name: "emptyNewFolder" }),
    );
    await user.type(screen.getByPlaceholderText("folderName"), "Q4");
    await user.click(
      screen.getByRole("button", { name: "createFolderDialogConfirm" }),
    );
    await waitFor(() => {
      expect(postDriveFoldersMock).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({ folderPath: "Reports/Q4" }),
        }),
      );
    });
  });

  it("closing New folder returns focus to the empty state's New folder", async () => {
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();
    const opener = within(
      await screen.findByTestId("drive-all-files-empty"),
    ).getByRole("button", { name: "emptyNewFolder" });
    await user.click(opener);
    await screen.findByRole("dialog", { name: "createFolderDialogTitle" });
    await user.keyboard("{Escape}");

    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("follows a folder the reader navigated to rather than applied", async () => {
    /**
     * Back, Forward, or a link pasted into an open tab. The catalog follows the
     * URL on its own; without this the page head did not, so Back out of a
     * folder left Delete folder in the menu pointed at a folder that was no
     * longer narrowing anything. Found by driving a preview.
     */
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([]);

    const { rerender } = renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("files-delete-folder")).toBeNull();

    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    rerender(driveTree());

    await waitFor(() => {
      expect(screen.getByTestId("files-delete-folder")).toBeInTheDocument();
    });

    // And back out of it again.
    searchParams = new URLSearchParams("view=workspace");
    rerender(driveTree());

    await waitFor(() => {
      expect(screen.queryByTestId("files-delete-folder")).toBeNull();
    });
  });

  it("marks a renamed data room at its new path, not its old one", async () => {
    // Core moves the room's path with the folder; the marker must follow.
    const user = userEvent.setup();
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    listDriveItemsMock.mockResolvedValue([]);
    fetchDataRoomsMock.mockResolvedValueOnce([{ folderPath: "Reports" }]);
    fetchDataRoomsMock.mockResolvedValue([{ folderPath: "Investors" }]);
    vi.stubGlobal("prompt", () => "Investors");

    renderDrive();

    const panel = await screen.findByTestId("drive-all-files");
    await waitFor(() =>
      expect(panel).toHaveAttribute("data-room-paths", "Reports"),
    );
    await user.click(screen.getByTestId("files-rename-folder"));

    await waitFor(() =>
      expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
        "data-room-paths",
        "Investors",
      ),
    );
    expect(patchDriveFoldersRenameMock).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("refetches both the data-room list and a mounted room detail after a Drive write", async () => {
    const user = userEvent.setup();
    const store = { scope: "org" as const, organizationId: "org_a" };
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    patchDriveFoldersRenameMock.mockReset();
    patchDriveFoldersRenameMock.mockResolvedValue({});

    fetchDataRoomsMock
      .mockResolvedValueOnce([{ id: "room_1", folderPath: "Reports" }])
      .mockResolvedValue([{ id: "room_1", folderPath: "Investors" }]);
    fetchDataRoomMock
      .mockResolvedValueOnce({
        room: {
          id: "room_1",
          folderPath: "Reports",
          title: "Reports Room",
          storage: "private",
          token: "tok",
          createdByUserId: "user_1",
        },
        members: [],
        rows: [],
        colleagues: null,
        canChooseColleagues: false,
      })
      .mockResolvedValue({
        room: {
          id: "room_1",
          folderPath: "Investors",
          title: "Investors Room",
          storage: "private",
          token: "tok",
          createdByUserId: "user_1",
        },
        members: [],
        rows: [],
        colleagues: null,
        canChooseColleagues: false,
      });
    vi.stubGlobal("prompt", () => "Investors");

    render(
      <NuqsTestingAdapter searchParams={searchParams} hasMemory>
        <QueryClientProvider client={queryClient}>
          <DrivePageClient defaultFilesViewMode="list" />
          <DataRoomClient roomId="room_1" />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );

    const panel = await screen.findByTestId("drive-all-files");
    await waitFor(() => {
      expect(panel).toHaveAttribute("data-room-paths", "Reports");
      expect(
        screen.getByRole("heading", { name: "Reports Room" }),
      ).toBeVisible();
    });
    expect(
      queryClient.getQueryData(driveQueryKeys.dataRooms(store)),
    ).toBeDefined();
    expect(
      queryClient.getQueryData(driveQueryKeys.dataRoom(store, "room_1")),
    ).toBeDefined();

    await user.click(screen.getByTestId("files-rename-folder"));

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
        "data-room-paths",
        "Investors",
      );
      expect(
        screen.getByRole("heading", { name: "Investors Room" }),
      ).toBeVisible();
    });
    expect(fetchDataRoomsMock).toHaveBeenCalledTimes(2);
    expect(fetchDataRoomMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("isolates the data-room list by store prefix so org A rooms never show under org B", async () => {
    const orgBDeferred = Promise.withResolvers<Array<{ folderPath: string }>>();
    searchParams = new URLSearchParams("view=workspace");
    fetchDataRoomsMock
      .mockResolvedValueOnce([{ folderPath: "OrgARoom" }])
      .mockImplementationOnce(() => orgBDeferred.promise);

    useSessionMock.mockReturnValue(sessionFor("org_a"));
    const { rerender } = renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
        "data-room-paths",
        "OrgARoom",
      );
    });
    expect(
      queryClient.getQueryData(
        driveQueryKeys.dataRooms({ scope: "org", organizationId: "org_a" }),
      ),
    ).toEqual([{ folderPath: "OrgARoom" }]);

    useSessionMock.mockReturnValue(sessionFor("org_b"));
    rerender(driveTree());

    expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
      "data-room-paths",
      "",
    );

    await act(async () => {
      orgBDeferred.resolve([{ folderPath: "OrgBRoom" }]);
      await orgBDeferred.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
        "data-room-paths",
        "OrgBRoom",
      );
    });
  });

  it("keeps a pending room refetch alive when a subsequent write fails", async () => {
    const user = userEvent.setup();
    const refetchAfterSave = Promise.withResolvers<unknown>();
    let refetchSignal: AbortSignal | undefined;

    fetchDataRoomMock.mockReset();
    updateDataRoomMock.mockReset();
    inviteToDataRoomMock.mockReset();

    const makeRoomDetail = (title: string) => ({
      room: {
        id: "room_1",
        folderPath: "Reports",
        title,
        welcomeNote: null,
        logoFileId: null,
        allowedDomains: [],
        expiresAt: null,
        allowDownload: false,
        watermark: true,
        notifyOnFirstVisit: true,
        companyFromProfile: false,
        storage: "private",
        token: "tok",
        createdByUserId: "user_1",
      },
      members: [],
      rows: [],
      colleagues: null,
      canChooseColleagues: false,
    });

    fetchDataRoomMock
      .mockResolvedValueOnce(makeRoomDetail("Old Title"))
      .mockImplementationOnce(({ signal }: { signal?: AbortSignal }) => {
        refetchSignal = signal;
        return refetchAfterSave.promise;
      });
    updateDataRoomMock.mockResolvedValue(makeRoomDetail("New Title").room);
    inviteToDataRoomMock.mockRejectedValue(new Error("invite refused"));

    render(
      <NuqsTestingAdapter searchParams="?tab=settings" hasMemory>
        <QueryClientProvider client={queryClient}>
          <DataRoomClient roomId="room_1" />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Old Title" }),
    ).toBeVisible();

    const titleInput = screen.getByLabelText("titleLabel");
    await user.clear(titleInput);
    await user.type(titleInput, "New Title");
    await user.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() => {
      expect(fetchDataRoomMock).toHaveBeenCalledTimes(2);
    });

    // While the refetch from saving settings is still pending, trigger a failing write.
    await user.click(screen.getByRole("tab", { name: "tabs.people" }));
    await user.type(
      screen.getByLabelText("emailsLabel"),
      "investor@example.com",
    );
    await user.click(screen.getByRole("button", { name: "invite" }));

    await waitFor(() => {
      expect(inviteToDataRoomMock).toHaveBeenCalledTimes(1);
    });
    expect(refetchSignal?.aborted).toBe(false);

    await act(async () => {
      refetchAfterSave.resolve(makeRoomDetail("New Title"));
      await refetchAfterSave.promise;
    });

    expect(
      await screen.findByRole("heading", { name: "New Title" }),
    ).toBeVisible();
  });

  it("cancels a held cold data-room-list GET on rename so the new name lands", async () => {
    const user = userEvent.setup();
    const firstGet =
      Promise.withResolvers<Array<{ id: string; folderPath: string }>>();
    let firstSignal: AbortSignal | undefined;

    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    patchDriveFoldersRenameMock.mockReset();
    patchDriveFoldersRenameMock.mockResolvedValue({});
    fetchDataRoomsMock.mockReset();
    fetchDataRoomsMock
      .mockImplementationOnce(
        (_store: unknown, options?: { signal?: AbortSignal }) => {
          firstSignal = options?.signal;
          return firstGet.promise;
        },
      )
      .mockResolvedValue([{ id: "room_1", folderPath: "Investors" }]);
    vi.stubGlobal("prompt", () => "Investors");

    renderDrive();

    const panel = await screen.findByTestId("drive-all-files");
    await waitFor(() => {
      expect(fetchDataRoomsMock).toHaveBeenCalledTimes(1);
    });
    expect(panel).toHaveAttribute("data-room-paths", "");

    await user.click(screen.getByTestId("files-rename-folder"));

    await waitFor(() => {
      expect(fetchDataRoomsMock).toHaveBeenCalledTimes(2);
    });
    expect(firstSignal?.aborted).toBe(true);

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
        "data-room-paths",
        "Investors",
      );
    });

    // Stale first GET resolving late must not overwrite the renamed folder.
    await act(async () => {
      firstGet.resolve([{ id: "room_1", folderPath: "Reports" }]);
      await firstGet.promise;
    });

    expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
      "data-room-paths",
      "Investors",
    );
    vi.unstubAllGlobals();
  });

  it("invalidates Drive cache when a delete throws after partial commit", async () => {
    const user = userEvent.setup();
    const staleFile = {
      type: "file" as const,
      name: "report.pdf",
      fileUrl: "https://blob.example/docs/report.pdf",
      pathname: "drive/organizations/org_a/docs/report.pdf",
      size: 1024,
      uploadedAt: new Date("2026-08-18T10:00:00.000Z"),
      dataRoom: false,
    };
    const heldRefetch = Promise.withResolvers<unknown[]>();

    searchParams = new URLSearchParams("view=workspace&folder=docs");
    deleteDriveFoldersDeleteMock.mockReset();
    deleteDriveFoldersDeleteMock.mockRejectedValueOnce(
      new Error("partial delete failed"),
    );
    listDriveItemsMock
      .mockResolvedValueOnce([staleFile])
      .mockImplementationOnce(() => heldRefetch.promise);

    const errorCalls = expectConsole("error", "Failed to delete folder");

    function renderTree(pickerOpen: boolean) {
      return (
        <NuqsTestingAdapter searchParams={searchParams} hasMemory>
          <QueryClientProvider client={queryClient}>
            <DrivePageClient defaultFilesViewMode="list" />
            <DriveFilePicker
              open={pickerOpen}
              onOpenChange={vi.fn()}
              onSelect={vi.fn()}
            />
          </QueryClientProvider>
        </NuqsTestingAdapter>
      );
    }

    const { rerender } = render(renderTree(true));
    expect(
      await screen.findByRole("button", { name: /report\.pdf/ }),
    ).toBeEnabled();

    rerender(renderTree(false));
    await user.click(screen.getByTestId("files-delete-folder"));
    await user.click(
      await screen.findByRole("button", { name: "deleteDialogConfirm" }),
    );
    await waitFor(() => {
      expect(errorCalls.length).toBeGreaterThanOrEqual(1);
    });

    rerender(renderTree(true));
    expect(
      await screen.findByRole("button", { name: /report\.pdf/ }),
    ).toBeDisabled();
    expect(listDriveItemsMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      heldRefetch.resolve([]);
      await heldRefetch.promise;
    });
  });

  it("offers no folder actions when no folder is applied", async () => {
    // There is nothing to rename then, and offering it would have to guess.
    searchParams = new URLSearchParams("view=workspace");
    listDriveItemsMock.mockResolvedValue([reportsFolder()]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("files-rename-folder")).toBeNull();
    expect(screen.queryByTestId("files-delete-folder")).toBeNull();
    expect(screen.queryByTestId("files-tasks-outputs")).toBeNull();
    // Sokosumi Projects is handed to the panel to list beside the real folders.
    expect(screen.getByTestId("drive-virtual-folder")).toHaveTextContent(
      "tasksFolder",
    );
  });

  it("keeps the catalog inside a folder, narrowed rather than replaced", async () => {
    searchParams = new URLSearchParams("view=workspace&folder=Reports");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    // A folder used to swap the catalog out for a folder listing, which is the
    // second navigation model this tab was merged to remove.
    expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
      "data-initial-folder",
      "Reports",
    );
    expect(screen.queryByTestId("files-layout-list")).toBeNull();
  });

  it("opens the Workspace tab for a legacy view=all link, carrying its query", async () => {
    // Global search's "See all files" and the file detail page's back link
    // both shipped pointing at view=all.
    searchParams = new URLSearchParams("view=all&q=invoice");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.getByRole("tab", { name: "workspaceTab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("drive-all-files")).toHaveAttribute(
      "data-initial-query",
      "invoice",
    );
  });

  it("opens the Workspace tab for a legacy view=browse link", async () => {
    searchParams = new URLSearchParams("view=browse");
    listDriveItemsMock.mockResolvedValue([]);

    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    expect(screen.getByRole("tab", { name: "workspaceTab" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("offers no sort control, because it would not sort what is shown", async () => {
    // Found in a browser, not by a test. The control drove the folder strip;
    // the list a reader looks at is the catalog, ordered by relevance or
    // recency. A sort control that does not reorder the list under it is the
    // same kind of quiet lie the tab merge removed. Its remaining home is the
    // Tasks view, covered in "DrivePage files sort".
    listDriveItemsMock.mockResolvedValue([reportsFolder()]);
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    const header = screen.getByTestId("files-desktop-header");
    expect(within(header).queryByTestId("files-sort-control")).toBeNull();
  });

  it("shows one search field, and it belongs to the catalog", async () => {
    listDriveItemsMock.mockResolvedValue([]);
    renderDrive();

    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    // The page's own field would be a second search box over one list, which
    // is the duplication the tab merge removed one level down.
    expect(screen.queryByPlaceholderText("searchPlaceholder")).toBeNull();
    // New folder stays in the header. Scoped to it, because the mobile actions
    // menu carries its own copy and the stubbed dropdown renders its content at
    // every width.
    const header = screen.getByTestId("files-desktop-header");
    expect(
      within(header).getAllByRole("button", { name: "createFolder" }).at(-1)!,
    ).toBeVisible();
    expect(
      within(header).queryByPlaceholderText("searchPlaceholder"),
    ).toBeNull();
  });

  it("uploads a picked folder with its subfolders into the open folder", async () => {
    searchParams = new URLSearchParams("view=workspace&folder=Clients");
    listDriveItemsMock.mockResolvedValue([]);
    uploadDriveFileMock.mockReset();
    // The second file is already in Files; it is kept and counted as skipped.
    uploadDriveFileMock
      .mockResolvedValueOnce({ pathname: "a", fileUrl: null })
      .mockRejectedValueOnce(new DriveFileUploadError("duplicate", "exists"));
    vi.mocked(toast.success).mockClear();

    const { container } = renderDrive();
    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    // One Upload, offering files or a folder (the menu renders flat here).
    const header = within(screen.getByTestId("files-desktop-header"));
    expect(
      header.getAllByRole("button", { name: "uploadButton" }),
    ).toHaveLength(1);
    expect(
      header.getByRole("button", { name: "uploadFilesOption" }),
    ).toBeInTheDocument();
    expect(
      header.getByRole("button", { name: "uploadFolderOption" }),
    ).toBeInTheDocument();

    const picked = [
      "Launch/brief.txt",
      "Launch/assets/notes.txt",
      "Launch/.DS_Store",
    ].map((path) => {
      const file = new File(["x"], path.split("/").at(-1)!, {
        type: "text/plain",
      });
      Object.defineProperty(file, "webkitRelativePath", { value: path });
      return file;
    });
    const input = container.querySelector<HTMLInputElement>(
      "input[webkitdirectory]",
    )!;
    await act(async () => {
      fireEvent.change(input, { target: { files: picked } });
    });

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("folderUploaded", {
        description: "folderUploadSkipped",
      });
    });
    expect(
      uploadDriveFileMock.mock.calls.map(([file, options]) => [
        (file as File).name,
        (options as { folder: string }).folder,
      ]),
    ).toEqual([
      ["brief.txt", "Clients/Launch"],
      ["notes.txt", "Clients/Launch/assets"],
    ]);
  });

  it("imports ChatGPT chats into the workspace's ChatGPT folder from any open folder", async () => {
    searchParams = new URLSearchParams("view=workspace&folder=Clients");
    listDriveItemsMock.mockResolvedValue([]);
    uploadDriveFileMock.mockReset();
    uploadDriveFileMock.mockResolvedValue({ pathname: "a", fileUrl: null });
    const user = userEvent.setup();

    renderDrive();
    await waitFor(() => {
      expect(screen.getByTestId("drive-all-files")).toBeInTheDocument();
    });
    const header = within(screen.getByTestId("files-desktop-header"));
    // Phone and desktop menus both render here (menus are flat in tests).
    await user.click(
      header.getAllByRole("button", { name: "ChatgptImport.menuItem" })[0],
    );
    const exportFile = new File(
      [
        JSON.stringify([
          {
            id: "6f1e2a90-4c1b",
            title: "Launch plan",
            create_time: 1_764_590_400,
            current_node: "u",
            mapping: {
              u: {
                parent: null,
                message: {
                  author: { role: "user" },
                  content: { content_type: "text", parts: ["Plan it"] },
                },
              },
            },
          },
        ]),
      ],
      "conversations.json",
      { type: "application/json" },
    );
    await user.upload(screen.getByTestId("chatgpt-import-input"), exportFile);
    await user.click(await screen.findByRole("button", { name: "import" }));

    await waitFor(() => {
      expect(uploadDriveFileMock).toHaveBeenCalledTimes(1);
    });
    const [file, options] = uploadDriveFileMock.mock.calls[0];
    expect((file as File).name).toBe("Launch plan (6f1e2a90).md");
    expect((options as { folder: string }).folder).toBe("ChatGPT");
  });

  describe("drag and drop", () => {
    const fileEntry = (fullPath: string) => {
      const name = fullPath.split("/").at(-1)!;
      return {
        isFile: true,
        isDirectory: false,
        name,
        fullPath,
        file: (resolve: (f: File) => void) =>
          resolve(new File(["x"], name, { type: "text/plain" })),
      };
    };
    const dirEntry = (
      fullPath: string,
      children: unknown[],
      gate: Promise<void> = Promise.resolve(),
    ) => ({
      isFile: false,
      isDirectory: true,
      name: fullPath.split("/").at(-1)!,
      fullPath,
      createReader: () => {
        const batches = [children, []];
        return {
          readEntries: (resolve: (e: unknown[]) => void) =>
            void gate.then(() => resolve(batches.shift() ?? [])),
        };
      },
    });
    const dropOn = (target: Element, ...entries: unknown[]) =>
      act(async () => {
        fireEvent.drop(target, {
          dataTransfer: {
            types: ["Files"],
            files: [],
            items: entries.map((entry) => ({
              kind: "file",
              webkitGetAsEntry: () => entry,
            })),
          },
        });
      });
    const uploadedTo = () =>
      uploadDriveFileMock.mock.calls.map(([file, options]) => [
        (file as File).name,
        (options as { folder?: string }).folder,
      ]);

    beforeEach(() => {
      searchParams = new URLSearchParams("view=workspace");
      listDriveItemsMock.mockResolvedValue([]);
      uploadDriveFileMock.mockReset();
      uploadDriveFileMock.mockResolvedValue({ pathname: "a", fileUrl: null });
      vi.mocked(toast.success).mockClear();
      vi.mocked(toast.error).mockClear();
    });

    it("uploads a folder dropped on the page header, keeping its subfolders", async () => {
      renderDrive();
      await screen.findByTestId("drive-all-files");

      // Not the list: the header, so the whole page is the target.
      await dropOn(
        screen.getByTestId("files-desktop-header"),
        dirEntry("/Launch", [
          fileEntry("/Launch/brief.txt"),
          dirEntry("/Launch/assets", [fileEntry("/Launch/assets/notes.txt")]),
        ]),
      );

      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith("folderUploaded", undefined);
      });
      expect(uploadedTo()).toEqual([
        ["brief.txt", "Launch"],
        ["notes.txt", "Launch/assets"],
      ]);
    });

    it("ignores a second drop while the first folder is still being read", async () => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      renderDrive();
      const list = await screen.findByTestId("drive-all-files");

      await dropOn(
        list,
        dirEntry("/Launch", [fileEntry("/Launch/brief.txt")], gate),
      );
      await dropOn(list, fileEntry("/second.txt"));
      await act(async () => release());

      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith("folderUploaded", undefined);
      });
      expect(uploadedTo()).toEqual([["brief.txt", "Launch"]]);
    });

    it("keeps the browser on Files when a file misses the page", async () => {
      renderDrive();
      await screen.findByTestId("drive-all-files");

      // Outside the page, e.g. on the sidebar: cancelled, so the browser
      // does not open the file in place of Sokosumi.
      const miss = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(miss, "dataTransfer", {
        value: { types: ["Files"] },
      });
      document.body.dispatchEvent(miss);

      expect(miss.defaultPrevented).toBe(true);
      expect(uploadDriveFileMock).not.toHaveBeenCalled();
    });

    it("reports a failed single file without the skip-reasons note", async () => {
      uploadDriveFileMock.mockReset();
      uploadDriveFileMock.mockRejectedValueOnce(new Error("network"));
      expectConsole("error", "Failed to upload file");
      renderDrive();
      const list = await screen.findByTestId("drive-all-files");
      await waitFor(() => {
        expect(fetchDataRoomsMock).toHaveBeenCalledTimes(1);
      });

      await dropOn(list, fileEntry("/notes.txt"));

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith("uploadError", undefined);
      });
      expect(fetchDataRoomsMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("Project folder uploads and document creation", () => {
    beforeEach(() => {
      queryClient = createDriveQueryClient();
      searchParams = new URLSearchParams("view=tasks&projectId=proj-1");
      replaceMock.mockReset();
      pushMock.mockReset();
      useSessionMock.mockReturnValue(sessionFor(null));
      listDriveItemsMock.mockResolvedValue([]);
      uploadDriveFileMock.mockReset();
      fetchDriveTasksPageMock.mockResolvedValue({
        items: [],
        nextCursor: null,
        selectedProject: { id: "proj-1", name: "Launch Q4" },
      });
    });

    it("renders confirmed project Drive files and opens Markdown documents in /documents", async () => {
      fetchFileSearchPageMock.mockResolvedValue({
        items: [
          {
            id: "doc-123",
            displayName: "Strategy.md",
            mimeType: "text/markdown",
            sizeBytes: 512,
            sourceKind: "DRIVE_UPLOAD",
            pathname: "drive/users/user_1/Strategy.md",
            updatedAt: new Date("2026-12-03T10:00:00.000Z"),
            extractionState: "READY",
            extractionCoverage: 1,
            contentRevision: 1,
            metadataRevision: 1,
            tags: [],
            rejectedTags: [],
            category: null,
            projects: [],
            snippet: null,
          },
        ],
        search: {
          hasMore: false,
          nextCursor: null,
          truncated: false,
          totalEstimate: 1,
          catalogIncomplete: false,
        },
      });

      const user = userEvent.setup();
      renderDrive();

      const docRow = await screen.findByRole("button", { name: "Strategy.md" });
      await user.click(docRow);

      expect(pushMock).toHaveBeenCalledWith("/documents/doc-123");
    });

    it("creates a new Markdown document linked to the open project folder", async () => {
      uploadDriveFileMock.mockResolvedValue({
        pathname: "drive/users/user_1/Untitled.md",
        fileUrl: "https://blob.example/Untitled.md",
        resourceId: "new-doc-1",
      });

      const user = userEvent.setup();
      renderDrive();

      const buttons = await screen.findAllByRole("button", {
        name: "newDocument",
      });
      await user.click(buttons[0]!);

      await waitFor(() => {
        expect(uploadDriveFileMock).toHaveBeenCalledWith(
          expect.objectContaining({ name: "Untitled.md" }),
          expect.objectContaining({
            scope: "me",
            projectId: "proj-1",
          }),
        );
      });
      expect(pushMock).toHaveBeenCalledWith("/documents/new-doc-1");
    });

    it("uploads picked files with the open project folder's projectId", async () => {
      uploadDriveFileMock.mockResolvedValue({
        pathname: "drive/users/user_1/brief.pdf",
        fileUrl: "https://blob.example/brief.pdf",
        resourceId: "file-1",
      });

      renderDrive();
      await screen.findAllByRole("button", { name: "uploadButton" });

      const input = document.getElementById("file-upload") as HTMLInputElement;
      const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
      fireEvent.change(input, { target: { files: [file] } });

      await waitFor(() => {
        expect(uploadDriveFileMock).toHaveBeenCalledWith(
          file,
          expect.objectContaining({
            scope: "me",
            projectId: "proj-1",
          }),
        );
      });
    });

    it("hides upload and document creation controls for read-only CMO projects", async () => {
      useSelectedScopeProjectMock.mockReturnValue({
        id: "proj-1",
        name: "CMO Brand",
        cmo: true,
      });

      renderDrive();
      await screen.findByText("tasksEmptyTitle");

      expect(
        screen.queryByRole("button", { name: "newDocument" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "uploadButton" }),
      ).not.toBeInTheDocument();
    });
  });
});
