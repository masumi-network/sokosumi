import { createRoute, z } from "@hono/zod-openapi";
import { FileSourceScope } from "@sokosumi/database";
import {
  buildOrganizationDriveFilePrefix,
  buildUserDriveFilePrefix,
  isDriveFolderMarker,
} from "@sokosumi/utils";
import { resolveFileRequestContext } from "@/helpers/file-workspace";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  hiddenDataRoomFolders,
  insideHiddenRoom,
} from "@/lib/data-room-visibility";
import prisma from "@/lib/db/prisma";
import { driveList } from "@/lib/drive-blob";
import { recordCoreWarning } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { driveFileScopeSchema } from "@/schemas/drive-file.schema";
import { withAncestors } from "@/services/drive-folder.service";

const querySchema = z.object({
  scope: driveFileScopeSchema,
  organizationId: z.string().optional(),
});

/**
 * How many distinct folders the facet will name.
 *
 * A picker is not a file system browser. Past a few hundred entries a list of
 * folders is not something a reader chooses from, and the search box above it
 * is the better tool — so this is a bound on the picker rather than a promise
 * about the corpus.
 */
const FOLDER_FACET_LIMIT = 500;

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/",
    description: [
      "The folders of this Drive store and their ancestors, for the catalog's",
      "folder facet. Includes empty folders: one made with New folder, and one",
      "whose files were deleted or moved away.",
    ].join("\n"),
    tags: ["Drive"],
    request: { query: querySchema },
    responses: {
      200: jsonSuccessResponse(z.array(z.string()), "Folder paths"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const query = c.req.valid("query");

    const context = await resolveFileRequestContext({
      authContext,
      scope: query.scope,
      organizationId: query.organizationId,
    });

    /**
     * The store's folder rows (`drive_folder`), kept by every Drive writer, so
     * a folder emptied by deleting its files stays, as one made with "New
     * folder" does. Read by store, as Blob keys its pathnames, on the
     * `(sourceScope, ownerId, path)` key.
     */
    const rows = await prisma.driveFolder.findMany({
      where: {
        sourceScope:
          context.scope === "user"
            ? FileSourceScope.USER
            : FileSourceScope.ORGANIZATION,
        ownerId: context.ownerId,
      },
      select: { path: true },
      orderBy: { path: "asc" },
      take: FOLDER_FACET_LIMIT,
    });

    // shortcut: a store with no row at all still lists its Blob markers, for
    // the stores the backfill skipped because their owner had no workspace
    // yet. Drop with marker retirement, after a backfill rerun.
    const paths =
      rows.length > 0
        ? rows.map((row) => row.path)
        : await emptyFolderMarkers(context);

    /**
     * Ancestors too, so a truncated list still offers each parent: the filter
     * matches by prefix, so asking for `Media` covers `Media/Youtube`.
     */
    const folders = new Set(paths.flatMap((path) => withAncestors(path)));

    const hidden =
      context.scope === "organization"
        ? await hiddenDataRoomFolders(context.ownerId, context.actor)
        : [];
    return ok(
      c,
      [...folders].filter((folder) => !insideHiddenRoom(hidden, folder)).sort(),
    );
  });
}

/** Listing pages read for folder markers; a store this large is rare. */
const MARKER_LIST_PAGES = 5;

/**
 * Folders created with "New folder", read from their marker blobs. Only for a
 * store without folder rows; a storage failure lists none.
 */
async function emptyFolderMarkers(context: {
  scope: "user" | "organization";
  ownerId: string;
}): Promise<string[]> {
  const prefix =
    context.scope === "user"
      ? buildUserDriveFilePrefix(context.ownerId)
      : buildOrganizationDriveFilePrefix(context.ownerId);
  const folders: string[] = [];
  try {
    let cursor: string | undefined;
    for (let page = 0; page < MARKER_LIST_PAGES; page += 1) {
      const result = await driveList({ prefix, cursor, limit: 1_000 });
      for (const blob of result.blobs) {
        if (!isDriveFolderMarker(blob.pathname)) continue;
        const folder = blob.pathname
          .slice(prefix.length)
          .replace(/\/[^/]*$/, "");
        if (folder) folders.push(folder);
      }
      if (!result.hasMore || !result.cursor) break;
      cursor = result.cursor;
    }
  } catch (error) {
    recordCoreWarning(
      { operation: "drive_folders_list" },
      {
        message: "Listed drive folders without the empty ones",
        why: "Blob storage could not list the folder markers",
        fix: "Empty folders reappear once storage answers again. If it persists, check the drive Blob store's status and token.",
        cause: error,
      },
    );
  }
  return folders;
}
