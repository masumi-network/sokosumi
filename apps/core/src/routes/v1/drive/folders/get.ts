import { createRoute, z } from "@hono/zod-openapi";
import { FileSourceScope } from "@sokosumi/database";
import { resolveFileRequestContext } from "@/helpers/file-workspace";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  hiddenDataRoomFolders,
  insideHiddenRoom,
} from "@/lib/data-room-visibility";
import prisma from "@/lib/db/prisma";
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
 * How many folder rows the facet reads: a bound against a runaway store, not
 * a page size. Rows count empty folders and ancestors too, so it sits far
 * above any real store (production held about 290 rows in all) and drops no
 * folder the catalog's 500 leaf folders used to name.
 */
const FOLDER_FACET_LIMIT = 10_000;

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
    const [rows, hidden] = await Promise.all([
      prisma.driveFolder.findMany({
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
      }),
      context.scope === "organization"
        ? hiddenDataRoomFolders(context.ownerId, context.actor)
        : Promise.resolve<string[]>([]),
    ]);

    /**
     * Ancestors too, so a truncated list still offers each parent: the filter
     * matches by prefix, so asking for `Media` covers `Media/Youtube`.
     */
    const folders = new Set(rows.flatMap((row) => withAncestors(row.path)));

    return ok(
      c,
      [...folders].filter((folder) => !insideHiddenRoom(hidden, folder)).sort(),
    );
  });
}
