import { createRoute } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import {
  buildOrganizationDriveFilePrefix,
  buildUserDriveFilePrefix,
} from "@sokosumi/utils";
import { getDeadline, waitUntil } from "@vercel/functions";

import { getEnv } from "@/config/env";
import { requireCoworkerCapability } from "@/helpers/access-control";
import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { listDataTables, type TableActor } from "@/helpers/data-table";
import { requireDriveFileAccess } from "@/helpers/drive-file-access";
import {
  driveRecentsCursorSource,
  fetchDriveRecentsPage,
} from "@/helpers/drive-recents";
import {
  findDriveRecentsCatalogEntries,
  findDriveUploadPathnamesWithLabels,
} from "@/helpers/drive-recents-labels";
import { driveActorTaskWhere } from "@/helpers/drive-task-actor-visibility";
import {
  DRIVE_TASK_FILE_WHERE,
  fetchDriveTaskOutputRecentsBatch,
} from "@/helpers/drive-task-output-catalog";
import { resolveDriveTasksWorkspace } from "@/helpers/drive-tasks-workspace";
import { fetchDriveUploadRecentsBatch } from "@/helpers/drive-upload-recents";
import { badRequest, forbidden } from "@/helpers/error";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import { parseCursorPagination } from "@/helpers/pagination";
import { ok } from "@/helpers/response";
import {
  buildCoworkerTaskListAccessFilter,
  hasGrantedWorkspaceAccess,
} from "@/helpers/vendor-grants";
import { runAsBackgroundWork } from "@/lib/evlog";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { isCoworkerAuthContext, isUserAuthContext } from "@/middleware/auth";
import {
  driveRecentsListSchema,
  driveRecentsQuerySchema,
} from "@/schemas/drive-recents.schema";
import type { CursorPaginationMeta } from "@/schemas/pagination.schema";
import {
  driveStoreCatalogStatus,
  runDriveCatalogCheck,
} from "@/services/drive-catalog-check.service";

const CATALOG_CHECK_RESERVE_MS = 60_000;
/** A Blob call still running here is aborted, leaving time to release the lease. */
const CATALOG_CHECK_ABORT_MS = 30_000;

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/",
    description: [
      "List recent Drive files and task/agent outputs for the active workspace.",
      "Returns a flat, activity-sorted file list (newest first) with cursor pagination.",
      "Mixes Drive blob uploads at any folder depth with READY TASK_OUTPUT TaskFiles and, for people, live tables.",
      "Drive files carry their catalog id and labels; `tags` narrows the list to Drive files carrying any of the given labels.",
    ].join("\n"),
    tags: ["Drive"],
    request: {
      query: driveRecentsQuerySchema,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        driveRecentsListSchema,
        "Drive recents retrieved",
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      422: jsonErrorResponse("Unprocessable Entity"),
      503: jsonErrorResponse("Service Unavailable"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const deadline = getDeadline()?.getTime() ?? Date.now() + 300_000;
    const { authContext } = c.var;
    const query = c.req.valid("query");
    const userContext = await requireAuthorizedUserContext(authContext);

    if (isCoworkerAuthContext(authContext)) {
      await requireCoworkerCapability(authContext.coworkerId, "tasks");
      if (!authContext.context) {
        throw forbidden("Drive recents requires workspace context");
      }
    }

    const env = getEnv();

    let prefix: string;
    let scope: "user" | "organization";
    let ownerId: string;
    let hiddenRoomFolders: string[] = [];

    if (query.scope === "me") {
      ownerId = userContext.userId;
      scope = "user";
      await requireDriveFileAccess(authContext, scope, ownerId);
      prefix = buildUserDriveFilePrefix(ownerId);
    } else if (query.scope === "org") {
      ownerId = query.organizationId!;
      scope = "organization";
      ({ hiddenRoomFolders } = await requireDriveFileAccess(
        authContext,
        scope,
        ownerId,
      ));
      prefix = buildOrganizationDriveFilePrefix(ownerId);
    } else {
      throw badRequest("Invalid scope. Must be 'me' or 'org'.");
    }

    const workspaceContext = await resolveDriveTasksWorkspace({
      userContext,
      scope: query.scope,
      organizationId: query.organizationId,
    });
    c.set("workspaceContext", workspaceContext);

    const baseTaskWhere: Prisma.TaskWhereInput = {
      archivedAt: null,
      workspaceId: workspaceContext.workspaceId,
      files: {
        some: DRIVE_TASK_FILE_WHERE,
      },
      ...driveActorTaskWhere(authContext, userContext.userId),
    };

    if (isCoworkerAuthContext(authContext) && authContext.context) {
      const hasWorkspaceGrant = await hasGrantedWorkspaceAccess({
        vendorId: authContext.vendorId,
        workspaceId: workspaceContext.workspaceId,
      });
      let requestNetwork: "mainnet" | "preprod" | undefined;
      try {
        requestNetwork = c.var.networkScope?.network;
      } catch {
        requestNetwork = "preprod";
      }
      const listAccessFilter = buildCoworkerTaskListAccessFilter({
        coworkerId: authContext.coworkerId,
        vendorId: authContext.vendorId,
        hasWorkspaceGrant,
        allowVendorSiblings: !isRestrictedThirdPartyCoworker(
          authContext,
          requestNetwork,
        ),
      });
      baseTaskWhere.AND = [listAccessFilter];
    }

    const { cursor, take } = parseCursorPagination(query);
    const searchQuery = query.q?.trim();
    const labelIds = [
      ...new Set(
        (query.tags ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      ),
    ].sort();
    const cursorBinding = {
      prefix,
      searchQuery: searchQuery ?? "",
      ...(labelIds.length > 0 ? { labelIds: labelIds.join(",") } : {}),
    };
    // A cursor keeps the source that issued it, so a scroll that spans the
    // store's switch to its rows neither skips nor repeats a file. Checked
    // before any other read: a bad cursor costs nothing.
    const cursorSource = cursor
      ? driveRecentsCursorSource(cursor, {
          cursorSecret: env.BETTER_AUTH_SECRET,
          cursorBinding,
        })
      : null;
    const driveFilePathnames =
      labelIds.length > 0
        ? await findDriveUploadPathnamesWithLabels({
            workspaceId: workspaceContext.workspaceId,
            scope,
            labelIds,
          })
        : undefined;
    // Agents reach tables only through a task's scope, never a workspace list.
    // The store checks above already proved this person may read the
    // workspace; API keys and OAuth carry no active workspace header (SOKD-484).
    const tableActor: TableActor | null = isUserAuthContext(authContext)
      ? {
          workspaceId: workspaceContext.workspaceId,
          userId: userContext.userId,
          actorId: userContext.userId,
          actorKind: "user",
        }
      : null;

    const store = { workspaceId: workspaceContext.workspaceId, scope, ownerId };
    const catalog =
      cursorSource === "blob"
        ? { readable: false, due: true }
        : await driveStoreCatalogStatus(store);
    const scheduleCheck = () => {
      // abort(), not AbortSignal.timeout: @vercel/blob stops retrying only on
      // an AbortError, and a TimeoutError would retry past the deadline.
      const cutoff = new AbortController();
      const timer = setTimeout(
        () => cutoff.abort(),
        Math.max(0, deadline - CATALOG_CHECK_ABORT_MS - Date.now()),
      );
      waitUntil(
        runAsBackgroundWork(() =>
          runDriveCatalogCheck(
            store,
            () => Date.now() < deadline - CATALOG_CHECK_RESERVE_MS,
            cutoff.signal,
          ),
        ).finally(() => clearTimeout(timer)),
      );
    };
    // A catalog cursor cannot continue on Blob: the two date files differently.
    if (cursorSource === "catalog" && !catalog.readable) {
      scheduleCheck();
      throw badRequest("Invalid pagination cursor");
    }
    const fromCatalog = catalog.readable;

    const page = await fetchDriveRecentsPage({
      prefix,
      limit: take,
      cursor,
      cursorSecret: env.BETTER_AUTH_SECRET,
      cursorBinding,
      ...(searchQuery ? { searchQuery } : {}),
      ...(driveFilePathnames ? { driveFilePathnames } : {}),
      hiddenRoomFolders,
      ...(fromCatalog
        ? {
            fetchDriveFiles: (options) =>
              fetchDriveUploadRecentsBatch({
                workspaceId: workspaceContext.workspaceId,
                scope,
                prefix,
                ...options,
                ...(searchQuery ? { searchQuery } : {}),
                ...(driveFilePathnames
                  ? { pathnames: driveFilePathnames }
                  : {}),
                hiddenRoomFolders,
              }),
          }
        : {}),
      fetchTaskOutputs: ({ cursor: taskCursor, take: taskTake }) =>
        fetchDriveTaskOutputRecentsBatch({
          baseTaskWhere,
          cursor: taskCursor,
          take: taskTake,
          ...(searchQuery ? { searchQuery } : {}),
          rawReaderCoworkerId: isCoworkerAuthContext(authContext)
            ? authContext.coworkerId
            : null,
        }),
      ...(tableActor
        ? {
            fetchTables: async ({ cursor: tableCursor, take: tableTake }) => {
              const tables = await listDataTables(tableActor, {
                cursor: tableCursor,
                limit: tableTake,
                search: searchQuery,
              });
              return {
                items: tables.items.map((table) => ({
                  kind: "table" as const,
                  tableId: table.id,
                  name: table.title,
                  activityAt: table.updatedAt,
                  projectId: table.projectId,
                })),
                hasMore: tables.nextCursor !== null,
                nextCursor: tables.nextCursor,
              };
            },
          }
        : {}),
    });

    const entries = await findDriveRecentsCatalogEntries({
      workspaceId: workspaceContext.workspaceId,
      scope,
      pathnames: page.items.flatMap((item) =>
        item.kind === "drive-file" ? [item.pathname] : [],
      ),
    });
    const items = page.items.map((item) =>
      item.kind === "drive-file"
        ? { ...item, ...entries.get(item.pathname) }
        : item,
    );
    const paginationMeta: CursorPaginationMeta = {
      cursor: cursor ?? null,
      limit: take,
      total: items.length,
      nextCursor: page.nextCursor,
    };

    const response = ok(c, driveRecentsListSchema.parse(items), paginationMeta);
    if (!fromCatalog || catalog.due) scheduleCheck();
    return response;
  });
}
