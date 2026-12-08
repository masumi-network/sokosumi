"use client";

import type { DriveItem } from "@sokosumi/core-client";
import { getDriveFiles } from "@sokosumi/core-client";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import type { FileStore } from "@/lib/utils/file-search.client";
import type { FilesSortBy, FilesSortOrder } from "@/lib/utils/files-sort";

/** Core max page size — fewer round trips than the default 20. */
export const DRIVE_FILES_PAGE_LIMIT = 100;
/** Hard stop so a bad nextCursor cannot loop forever. */
const DRIVE_FILES_MAX_PAGES = 50;

export type DriveWorkspaceStore =
  | { scope: "me" }
  | { scope: "org"; organizationId: string };

export function driveStoreForActiveWorkspace(
  activeOrganizationId: string | null,
): DriveWorkspaceStore {
  if (activeOrganizationId) {
    return { scope: "org", organizationId: activeOrganizationId };
  }
  return { scope: "me" };
}

export function driveWorkspaceRootLabel(
  store: DriveWorkspaceStore,
  organizationName: string | null,
  labels: { myDrive: string; organizationFallback: string },
): string {
  if (store.scope === "org") {
    return organizationName || labels.organizationFallback;
  }
  return labels.myDrive;
}

type ListDriveFilesOptions = DriveWorkspaceStore & {
  q?: string;
  folder?: string;
  includeCatalogMetadata?: boolean;
  sortBy?: FilesSortBy;
  sortOrder?: FilesSortOrder;
  signal?: AbortSignal;
};

export async function listDriveItems(
  options: ListDriveFilesOptions,
): Promise<DriveItem[]> {
  const items: DriveItem[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < DRIVE_FILES_MAX_PAGES; page += 1) {
    const response = await getDriveFiles({
      client: getBrowserCoreClient(),
      query: {
        scope: options.scope,
        ...(options.includeCatalogMetadata
          ? { includeCatalogMetadata: "true" as const }
          : {}),
        limit: DRIVE_FILES_PAGE_LIMIT,
        ...(options.scope === "org"
          ? { organizationId: options.organizationId }
          : {}),
        ...(options.folder ? { folder: options.folder } : {}),
        ...(options.q?.trim() ? { q: options.q.trim() } : {}),
        ...(options.sortBy ? { sortBy: options.sortBy } : {}),
        ...(options.sortOrder ? { sortOrder: options.sortOrder } : {}),
        ...(cursor ? { cursor } : {}),
      },
      ...(options.signal ? { signal: options.signal } : {}),
      throwOnError: true,
    });

    const allItems = response.data?.data ?? [];
    items.push(...allItems);

    const nextCursor = response.data?.meta?.pagination?.nextCursor ?? null;
    if (!nextCursor) {
      return items;
    }
    cursor = nextCursor;
  }

  return items;
}

/** The app route that reads a Drive file's bytes for the signed-in reader. */
export function contentUrl(input: {
  resourceId: string;
  store: FileStore;
  download?: boolean;
}): string {
  const params = new URLSearchParams({ scope: input.store.scope });
  if (input.store.scope === "org" && input.store.organizationId) {
    params.set("organizationId", input.store.organizationId);
  }
  if (input.download) params.set("download", "true");
  return `/api/drive/files/${input.resourceId}/content?${params.toString()}`;
}
