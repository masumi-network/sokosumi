"use client";

import type {
  DriveShare,
  FileCollection,
  FileResource,
  FileSearchMeta,
  WorkspaceLabel,
} from "@sokosumi/core-client";
import {
  deleteDriveCollectionsById,
  deleteDriveFilesDelete,
  deleteDriveSharesById,
  getDriveCollections,
  getDriveFilesTranscript,
  getDriveFolders,
  getDriveLabels,
  getDriveResourcesById,
  getDriveResourcesByIdRelated,
  getDriveSearch,
  getDriveShares,
  patchDriveCollectionsById,
  patchDriveLabelsById,
  patchDriveResourcesByIdMetadata,
  postDriveCollections,
  postDriveFilesCombineDocuments,
  postDriveFilesCombinePdf,
  postDriveFilesTranscript,
  postDriveLabels,
  postDriveResourcesByIdSuggestionsBySuggestionIdDecision,
  putDriveShares,
  TagColor,
} from "@sokosumi/core-client";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";

/**
 * Browser calls for the Files surface.
 *
 * Every call carries the Drive store the page is in, because Core binds the
 * search to that store and to the active workspace. Nothing here caches
 * results across a scope change — a stale row from another workspace is the
 * one thing this list must never show.
 */

export type FileScope = "me" | "org";

export interface FileStore {
  scope: FileScope;
  organizationId?: string;
}

export interface FileSearchFilterState {
  categoryLabelIds: string[];
  tagLabelIds: string[];
  tagMatch: "any" | "all";
  projectIds: string[];
  sourceKinds: string[];
  typeFamilies: string[];
  extractionStates: string[];
  /**
   * One folder, and everything filed below it. Empty means the whole catalog.
   *
   * A facet rather than a place the reader navigates to: it narrows the same
   * list the search box searches, and composes with the query and with every
   * other filter here, which the folder browser it replaces could not.
   */
  folder: string;
}

export const EMPTY_FILE_FILTERS: FileSearchFilterState = {
  categoryLabelIds: [],
  tagLabelIds: [],
  tagMatch: "any",
  projectIds: [],
  sourceKinds: [],
  typeFamilies: [],
  extractionStates: [],
  folder: "",
};

export function countActiveFileFilters(filters: FileSearchFilterState): number {
  return (
    filters.categoryLabelIds.length +
    filters.tagLabelIds.length +
    filters.projectIds.length +
    filters.sourceKinds.length +
    filters.typeFamilies.length +
    filters.extractionStates.length +
    (filters.folder ? 1 : 0)
  );
}

export function storeQuery(store: FileStore) {
  return store.scope === "org"
    ? { scope: "org" as const, organizationId: store.organizationId }
    : { scope: "me" as const };
}

function csv(values: string[]): string | undefined {
  return values.length > 0 ? values.join(",") : undefined;
}

export interface FileSearchPage {
  items: FileResource[];
  search: FileSearchMeta;
}

export async function fetchFileSearchPage(input: {
  store: FileStore;
  query: string;
  filters: FileSearchFilterState;
  sortBy: "relevance" | "modified" | "name";
  sortOrder: "asc" | "desc";
  cursor?: string | null;
  /** Only files filed directly in `filters.folder` (or the root): browsing. */
  directOnly?: boolean;
  signal?: AbortSignal;
}): Promise<FileSearchPage> {
  const response = await getDriveSearch({
    client: getBrowserCoreClient(),
    query: {
      ...storeQuery(input.store),
      q: input.query.trim() || undefined,
      categoryLabelIds: csv(input.filters.categoryLabelIds),
      tagLabelIds: csv(input.filters.tagLabelIds),
      tagMatch: input.filters.tagMatch,
      projectIds: csv(input.filters.projectIds),
      sourceKinds: csv(input.filters.sourceKinds),
      typeFamilies: csv(input.filters.typeFamilies),
      extractionStates: csv(input.filters.extractionStates),
      folder: input.filters.folder || undefined,
      directOnly: input.directOnly ? "true" : undefined,
      sortBy: input.sortBy,
      sortOrder: input.sortOrder,
      cursor: input.cursor ?? undefined,
    },
    signal: input.signal,
    throwOnError: true,
  });

  return response.data.data;
}

/**
 * The file named `name` (any case) filed directly in `folder` (the root when
 * empty), or null: a folder's `README.md`. Its own
 * read, so a file sorted past the first page of a long folder is still found.
 * Cost: Core runs its filename, full-text and metadata retrieval over this
 * one folder's direct files (Postgres only); an explicit name sort is never
 * reranked, so no model is called. `limit` bounds only the response, not that
 * work. Exact filename matches come first. No narrower authorized seam
 * exists: `/v1/drive/files?q=` is a case-sensitive prefix match over the Blob
 * listing and returns no resource id.
 */
export async function fetchFolderFile(input: {
  store: FileStore;
  folder: string;
  name: string;
  signal?: AbortSignal;
}): Promise<FileResource | null> {
  const response = await getDriveSearch({
    client: getBrowserCoreClient(),
    query: {
      ...storeQuery(input.store),
      q: input.name,
      folder: input.folder || undefined,
      directOnly: "true",
      sortBy: "name",
      sortOrder: "asc",
      limit: 5,
    },
    signal: input.signal,
    throwOnError: true,
  });

  // Storage turns spaces in a name into underscores; the catalog keeps them.
  const same = (value: string) => value.toLowerCase().replaceAll(" ", "_");
  const name = same(input.name);
  return (
    response.data.data.items.find((item) => same(item.displayName) === name) ??
    null
  );
}

export async function fetchWorkspaceLabels(input: {
  store: FileStore;
  /**
   * One kind, when the caller only has a use for one. The tag picker on
   * the file detail page asks for TAG; leaving it off returns both, which
   * is what the filter panel and the bulk bar want.
   *
   * With the default picker query:
   * Archived entries are never returned — they keep historical
   * assignments readable but take no new ones — and a merged entry is
   * omitted in favour of the label it redirects to. Both are decided by
   * the endpoint, so a picker built on this cannot offer something the
   * edit would then refuse.
   */
  kind?: "TAG" | "CATEGORY";
  /** Filtering historical assignments can also need retired names. */
  includeArchived?: boolean;
  signal?: AbortSignal;
}): Promise<WorkspaceLabel[]> {
  const response = await getDriveLabels({
    client: getBrowserCoreClient(),
    query: {
      ...storeQuery(input.store),
      kind: input.kind,
      ...(input.includeArchived ? { includeArchived: "true" } : {}),
    },
    signal: input.signal,
    throwOnError: true,
  });
  return response.data.data;
}

function workspaceTagColorWrite(color: string | null) {
  if (color === null) return { color: null };
  const named = Object.values(TagColor).find((choice) => choice === color);
  return named ? { color: named } : { customColor: color };
}

export async function createWorkspaceTag(input: {
  color?: string | null;
  activeOrganizationId: string | null;
  displayName: string;
}): Promise<WorkspaceLabel> {
  const store = driveStoreForActiveWorkspace(input.activeOrganizationId);
  const response = await postDriveLabels({
    client: getBrowserCoreClient(),
    body: {
      ...storeQuery(store),
      kind: "TAG",
      displayName: input.displayName,
      ...(input.color ? workspaceTagColorWrite(input.color) : {}),
    },
    throwOnError: true,
  });
  return response.data.data;
}

export async function setWorkspaceTagColor(input: {
  activeOrganizationId: string | null;
  id: string;
  color: string | null;
}): Promise<WorkspaceLabel> {
  const response = await patchDriveLabelsById({
    client: getBrowserCoreClient(),
    path: { id: input.id },
    body: {
      ...storeQuery(driveStoreForActiveWorkspace(input.activeOrganizationId)),
      ...workspaceTagColorWrite(input.color),
    },
    throwOnError: true,
  });
  return response.data.data;
}

/**
 * The folders the catalog can be narrowed to.
 *
 * Its own request, like the vocabulary above it, because the facet list is a
 * fact about the workspace rather than about one page of results — deriving it
 * from the loaded rows would have offered only the folders the reader could
 * already see, and would have changed every time they typed.
 */
export async function fetchWorkspaceFolders(input: {
  store: FileStore;
  signal?: AbortSignal;
}): Promise<string[]> {
  const response = await getDriveFolders({
    client: getBrowserCoreClient(),
    query: storeQuery(input.store),
    signal: input.signal,
    throwOnError: true,
  });
  return response.data.data;
}

export async function fetchFileCollections(input: {
  store: FileStore;
  signal?: AbortSignal;
}): Promise<FileCollection[]> {
  const response = await getDriveCollections({
    client: getBrowserCoreClient(),
    query: storeQuery(input.store),
    signal: input.signal,
    throwOnError: true,
  });
  return response.data.data;
}

/**
 * Save the current filters and sort as a collection.
 *
 * The store is the caller's own, deliberately: creating in one scope and
 * listing in another is how an author ends up unable to see what they just
 * saved. Both calls take the same `store`.
 */
export async function createFileCollection(input: {
  store: FileStore;
  name: string;
  definition: Record<string, unknown>;
  sortBy?: string | null;
  sortOrder?: "asc" | "desc" | null;
  signal?: AbortSignal;
}): Promise<FileCollection> {
  const response = await postDriveCollections({
    client: getBrowserCoreClient(),
    body: {
      ...storeQuery(input.store),
      name: input.name,
      definition: input.definition,
      sortBy: input.sortBy ?? null,
      sortOrder: input.sortOrder ?? null,
    },
    signal: input.signal,
    throwOnError: true,
  });
  return response.data.data;
}

/** Rename a collection, or re-save it over the current filters. */
export async function updateFileCollection(input: {
  store: FileStore;
  collectionId: string;
  name?: string;
  definition?: Record<string, unknown>;
  sortBy?: string | null;
  sortOrder?: "asc" | "desc" | null;
  signal?: AbortSignal;
}): Promise<FileCollection> {
  const response = await patchDriveCollectionsById({
    client: getBrowserCoreClient(),
    path: { id: input.collectionId },
    body: {
      ...storeQuery(input.store),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.definition === undefined
        ? {}
        : { definition: input.definition }),
      ...(input.sortBy === undefined ? {} : { sortBy: input.sortBy }),
      ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }),
    },
    signal: input.signal,
    throwOnError: true,
  });
  return response.data.data;
}

export async function deleteFileCollection(input: {
  store: FileStore;
  collectionId: string;
  signal?: AbortSignal;
}): Promise<void> {
  await deleteDriveCollectionsById({
    client: getBrowserCoreClient(),
    path: { id: input.collectionId },
    query: storeQuery(input.store),
    signal: input.signal,
    throwOnError: true,
  });
}

/**
 * Deletes uploaded Drive files by pathname, each on its own: one file that
 * fails leaves the others deleted. Returns the pathnames that failed.
 */
export async function deleteDriveUploads(
  pathnames: readonly string[],
): Promise<string[]> {
  const results = await Promise.allSettled(
    pathnames.map((pathname) =>
      deleteDriveFilesDelete({
        client: getBrowserCoreClient(),
        body: { pathname },
        throwOnError: true,
      }),
    ),
  );
  return pathnames.filter((_, index) => results[index].status === "rejected");
}

/** Core refused a combine: `kind` says why, `fileName` names the file. */
export class DriveCombineError extends Error {
  constructor(
    readonly status: number,
    readonly kind: string | null,
    readonly fileName: string | null,
  ) {
    super(`Combine failed: ${status} ${kind ?? ""}`);
    this.name = "DriveCombineError";
  }
}

/** The PDFs, pages in this order, as one PDF to download. Nothing is saved. */
export async function combineDrivePdfs(body: {
  pathnames: string[];
  filename: string;
}): Promise<Blob> {
  const { data, error, response } = await postDriveFilesCombinePdf({
    client: getBrowserCoreClient(),
    body,
    parseAs: "blob",
  });
  // The generated `Blob | File` names a Core schema called File; with
  // `parseAs: "blob"` the body is always a Blob.
  if (data) return data as Blob;
  const fields: { kind?: string; fileName?: string } = error ?? {};
  throw new DriveCombineError(
    response?.status ?? 0,
    fields.kind ?? null,
    fields.fileName ?? null,
  );
}

/**
 * The Documents, in this order, saved by Core as one new Document next to the
 * first; returns its id. The sources do not change.
 */
export async function combineDriveDocuments(body: {
  pathnames: string[];
  filename: string;
}): Promise<string> {
  const { data, error, response } = await postDriveFilesCombineDocuments({
    client: getBrowserCoreClient(),
    body,
  });
  if (data) return data.data.id;
  const fields: { kind?: string; fileName?: string } = error ?? {};
  throw new DriveCombineError(
    response?.status ?? 0,
    fields.kind ?? null,
    fields.fileName ?? null,
  );
}

/** One Drive file (catalog id) or folder (path in the store). */
export type DriveShareTarget =
  | { kind: "file"; resourceId: string }
  | { kind: "folder"; folderPath: string };

function shareTargetFields(target: DriveShareTarget) {
  return target.kind === "file"
    ? { resourceId: target.resourceId }
    : { folderPath: target.folderPath };
}

export async function fetchDriveShare(input: {
  store: FileStore;
  target: DriveShareTarget;
  signal?: AbortSignal;
}): Promise<DriveShare | null> {
  const { data } = await getDriveShares({
    client: getBrowserCoreClient(),
    query: { ...storeQuery(input.store), ...shareTargetFields(input.target) },
    signal: input.signal,
    throwOnError: true,
  });
  return data.data.share;
}

/** Creates the link, or changes its password: null removes it, omit keeps it. */
export async function saveDriveShare(input: {
  store: FileStore;
  target: DriveShareTarget;
  password?: string | null;
}): Promise<DriveShare> {
  const { data } = await putDriveShares({
    client: getBrowserCoreClient(),
    body: {
      ...storeQuery(input.store),
      ...shareTargetFields(input.target),
      ...(input.password !== undefined ? { password: input.password } : {}),
    },
    throwOnError: true,
  });
  return data.data;
}

export async function revokeDriveShare(input: {
  store: FileStore;
  shareId: string;
}): Promise<void> {
  await deleteDriveSharesById({
    client: getBrowserCoreClient(),
    path: { id: input.shareId },
    query: storeQuery(input.store),
    throwOnError: true,
  });
}

/** The public page a link opens. */
export function driveShareUrl(token: string): string {
  return `${window.location.origin}/share/files/${token}`;
}

export async function fetchFileResource(input: {
  store: FileStore;
  resourceId: string;
  signal?: AbortSignal;
}): Promise<FileResource> {
  const response = await getDriveResourcesById({
    client: getBrowserCoreClient(),
    path: { id: input.resourceId },
    query: storeQuery(input.store),
    signal: input.signal,
    throwOnError: true,
  });
  return response.data.data;
}

export async function fetchRelatedFiles(input: {
  store: FileStore;
  resourceId: string;
  signal?: AbortSignal;
}): Promise<{ items: FileResource[]; state: string }> {
  const response = await getDriveResourcesByIdRelated({
    client: getBrowserCoreClient(),
    path: { id: input.resourceId },
    query: storeQuery(input.store),
    signal: input.signal,
    throwOnError: true,
  });
  return response.data.data;
}

export async function updateFileMetadata(input: {
  store: FileStore;
  resourceId: string;
  expectedMetadataRevision: number;
  addTagLabelIds?: string[];
  removeTagLabelIds?: string[];
  categoryLabelId?: string | null;
  confirmProjectIds?: string[];
  removeProjectIds?: string[];
  allowSuggestionsFor?: ("category" | "tags")[];
  /**
   * Withdraw the veto on these labels: delete each one's rejection so the model
   * may propose it again.
   *
   * It does not re-apply the label, and that is the point — a person vetoes a
   * label or withdraws a veto, and the model still decides. Distinct from
   * `allowSuggestionsFor`, which is field-scoped and clears a manual pin.
   */
  allowSuggestionsForLabelIds?: string[];
}): Promise<FileResource> {
  const response = await patchDriveResourcesByIdMetadata({
    client: getBrowserCoreClient(),
    path: { id: input.resourceId },
    query: storeQuery(input.store),
    body: {
      expectedMetadataRevision: input.expectedMetadataRevision,
      addTagLabelIds: input.addTagLabelIds,
      removeTagLabelIds: input.removeTagLabelIds,
      categoryLabelId: input.categoryLabelId,
      confirmProjectIds: input.confirmProjectIds,
      removeProjectIds: input.removeProjectIds,
      allowSuggestionsFor: input.allowSuggestionsFor,
      allowSuggestionsForLabelIds: input.allowSuggestionsForLabelIds,
    },
    throwOnError: true,
  });
  return response.data.data;
}

export async function decideSuggestion(input: {
  store: FileStore;
  resourceId: string;
  suggestionId: string;
  decision: "accept" | "reject" | "restore";
  expectedMetadataRevision: number;
}): Promise<FileResource> {
  const response =
    await postDriveResourcesByIdSuggestionsBySuggestionIdDecision({
      client: getBrowserCoreClient(),
      path: { id: input.resourceId, suggestionId: input.suggestionId },
      query: storeQuery(input.store),
      body: {
        decision: input.decision,
        expectedMetadataRevision: input.expectedMetadataRevision,
      },
      throwOnError: true,
    });
  return response.data.data;
}

/** Core refused a transcript: `status` and `kind` say why; `file` is the one already there. */
export class DriveTranscriptError extends Error {
  constructor(
    readonly status: number,
    readonly kind: string | null,
    readonly file: { id: string; name: string } | null = null,
  ) {
    super(`Transcript failed: ${status} ${kind ?? ""}`);
    this.name = "DriveTranscriptError";
  }
}

/** What was said in a Drive recording, saved as Markdown beside it. */
export async function transcribeDriveRecording(
  pathname: string,
): Promise<{ id: string; name: string }> {
  const { data, error, response } = await postDriveFilesTranscript({
    client: getBrowserCoreClient(),
    body: { pathname },
  });
  if (data) return data.data;
  const fields: { kind?: string; id?: string; name?: string } = error ?? {};
  throw new DriveTranscriptError(
    response?.status ?? 0,
    fields.kind ?? null,
    fields.id && fields.name ? { id: fields.id, name: fields.name } : null,
  );
}

/** The transcript saved beside a Drive recording, by its exact path, or null. */
export async function fetchDriveTranscript(
  pathname: string,
  signal?: AbortSignal,
) {
  const { data, response } = await getDriveFilesTranscript({
    client: getBrowserCoreClient(),
    query: { pathname },
    signal,
  });
  if (data) return data.data;
  if (response?.status === 404) return null;
  throw new DriveTranscriptError(response?.status ?? 0, null);
}
