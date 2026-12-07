import { createRoute, z } from "@hono/zod-openapi";
import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import {
  isDriveFolderMarkerName,
  sanitizeDriveFileName,
} from "@sokosumi/utils";

import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import {
  drivePathOf,
  requireDriveFileAccess,
} from "@/helpers/drive-file-access";
import { parseDriveFilePathname } from "@/helpers/drive-file-pathname";
import { resolveDriveTasksWorkspace } from "@/helpers/drive-tasks-workspace";
import {
  badRequest,
  conflict,
  errorResponseWithExtensionsSchema,
  notFound,
  payloadTooLarge,
  unprocessableEntity,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  driveDel,
  driveHasAny,
  driveHead,
  drivePut,
  driveRead,
  driveRoomsOf,
  readWithin,
  roomContaining,
} from "@/lib/drive-blob";
import { nudgeFileIndexing } from "@/lib/files/in-process-indexer";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { combinedMarkdown } from "@/services/drive-markdown-combine.service";
import {
  activateDriveUploadResource,
  type DriveResourceKey,
  reserveDriveUploadResource,
} from "@/services/file-catalog.service";

/** All sources together; the editor opens the result in one piece. */
export const COMBINE_DOCUMENTS_MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const MARKDOWN = "text/markdown";
const DOCUMENT = /\.(md|markdown|txt)$/i;
const TOO_LARGE = `These documents add up to more than ${COMBINE_DOCUMENTS_MAX_TOTAL_BYTES / 1024 / 1024} MB; combine fewer at once`;

const bodySchema = z.object({
  pathnames: z.array(z.string().min(1).max(1_000)).min(2).max(20),
  filename: z.string().trim().min(1).max(200),
});

const savedSchema = z.object({
  id: z.string(),
  name: z.string(),
  pathname: z.string(),
});

/** `kind` says what went wrong; `fileName` names the file it is about. */
const namedErrorSchema = errorResponseWithExtensionsSchema({
  fileName: z.string().optional(),
});

function namedError(description: string) {
  return {
    description,
    content: { "application/json": { schema: namedErrorSchema } },
  };
}

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/combine-documents",
    description: [
      "Combine 2–20 Markdown or text files from one Drive into one new Markdown Document named `filename` (.md added when missing), saved in the folder of the first pathname.",
      "Each source becomes a section under its name, in the order of `pathnames`; its headings move two levels down (at most to level six) and code stays as written. The sources do not change.",
      "Access is the same as reading each source and writing into that folder. Every source is inside one data room, or all are outside any; a mix is refused (`mixed_data_room`), so a room's text never lands outside it.",
      `All or nothing: a missing source or one that is not a Markdown or text file fails the whole request, and nothing is saved. Sources total at most ${COMBINE_DOCUMENTS_MAX_TOTAL_BYTES} bytes, counted while they are read (\`too_large\`).`,
    ].join("\n"),
    tags: ["Drive"],
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: bodySchema } },
      },
    },
    responses: {
      201: jsonSuccessResponse(savedSchema, "The saved Document"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: namedError("Not Found - a source is gone (`fileName`)"),
      409: namedError(
        "Conflict - `fileName` is already taken in that folder (`name_taken`)",
      ),
      413: namedError("Payload Too Large - the sources pass the size cap"),
      422: namedError(
        "Unprocessable Entity - `fileName` is not a Markdown or text file (`not_document`), or the files cross a data room (`mixed_data_room`)",
      ),
    },
  }),
);

function baseName(pathname: string): string {
  return pathname.slice(pathname.lastIndexOf("/") + 1);
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const userContext = await requireAuthorizedUserContext(authContext);
    const body = c.req.valid("json");

    const owners = body.pathnames.map((pathname) =>
      parseDriveFilePathname(pathname, userContext.userId),
    );
    const [{ scope, ownerId }] = owners;
    if (owners.some((o) => o.scope !== scope || o.ownerId !== ownerId))
      throw unprocessableEntity("Combine files from one Drive");

    const first = body.pathnames[0];
    const folder = first.slice(0, first.lastIndexOf("/"));
    const trimmed = body.filename.trim().replace(/\.md$/i, "");
    // At most 203 characters, inside Drive's 255.
    const name = `${trimmed}.md`;
    if (isDriveFolderMarkerName(name)) throw badRequest("Pick another name");
    const target = `${folder}/${sanitizeDriveFileName(name)}`;

    const paths = body.pathnames.map(drivePathOf);
    await requireDriveFileAccess(authContext, scope, ownerId, {
      changes: paths,
      into: [drivePathOf(folder), drivePathOf(target)],
    });

    // Authoritative here, never from what a screen had loaded: a room's
    // text is not combined with text from outside it.
    const rooms = await driveRoomsOf(
      scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION,
      ownerId,
    );
    const roomOf = (path: string) =>
      roomContaining(rooms, path)?.folderPath ?? null;
    const firstRoom = roomOf(paths[0]);
    const outsider = paths.findIndex((path) => roomOf(path) !== firstRoom);
    if (outsider !== -1)
      throw unprocessableEntity(
        "Combine files from one data room, or files outside any room",
        {
          kind: "mixed_data_room",
          extensions: { fileName: baseName(body.pathnames[outsider]) },
        },
      );

    const workspace = await resolveDriveTasksWorkspace({
      userContext,
      scope: scope === "user" ? "me" : "org",
      organizationId: scope === "organization" ? ownerId : undefined,
    });
    const key: DriveResourceKey = {
      workspaceId: workspace.workspaceId,
      scope,
      ownerId,
      pathname: target,
    };
    const sourceScope =
      scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION;
    const catalog = await prisma.fileResource.findMany({
      where: {
        workspaceId: workspace.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope,
        sourceId: { in: body.pathnames },
      },
      select: { sourceId: true, displayName: true },
    });
    const displayName = (pathname: string) =>
      catalog.find((row) => row.sourceId === pathname)?.displayName ??
      baseName(pathname);

    const nameTaken = () =>
      conflict(`"${name}" already exists in this folder`, {
        kind: "name_taken",
        extensions: { fileName: name },
      });
    if ((await driveHead(target)) || (await driveHasAny(`${target}/`)))
      throw nameTaken();

    const heads = await Promise.all(body.pathnames.map((p) => driveHead(p)));
    let total = 0;
    for (const [index, head] of heads.entries()) {
      const pathname = body.pathnames[index];
      const source = displayName(pathname);
      if (!head)
        throw notFound(`"${source}" was not found`, {
          extensions: { fileName: source },
        });
      if (!DOCUMENT.test(pathname))
        throw unprocessableEntity(
          `"${source}" is not a Markdown or text file`,
          {
            kind: "not_document",
            extensions: { fileName: source },
          },
        );
      total += head.size;
    }
    if (total > COMBINE_DOCUMENTS_MAX_TOTAL_BYTES)
      throw payloadTooLarge(TOO_LARGE, { kind: "too_large" });

    const budget = { left: COMBINE_DOCUMENTS_MAX_TOTAL_BYTES };
    const decoder = new TextDecoder();
    const sources = await Promise.all(
      body.pathnames.map(async (pathname) => {
        const source = displayName(pathname);
        const read = await driveRead(pathname);
        if (!read)
          throw notFound(`"${source}" was not found`, {
            extensions: { fileName: source },
          });
        const bytes = await readWithin(read.stream, budget, () =>
          payloadTooLarge(TOO_LARGE, { kind: "too_large" }),
        );
        return { name: source, text: decoder.decode(bytes) };
      }),
    );

    // Create-only: a file that took this name meanwhile is kept, and its
    // catalog row is untouched because the blob write comes first.
    const bytes = new TextEncoder().encode(combinedMarkdown(sources));
    try {
      await drivePut(target, Buffer.from(bytes), {
        contentType: MARKDOWN,
        addRandomSuffix: false,
        allowOverwrite: false,
      });
    } catch (error) {
      if (await driveHead(target)) throw nameTaken();
      throw error;
    }
    let resourceId: string;
    try {
      await reserveDriveUploadResource({
        key,
        displayName: name,
        mimeType: MARKDOWN,
        sizeBytes: bytes.byteLength,
      });
      const file = await activateDriveUploadResource({
        key,
        sizeBytes: bytes.byteLength,
        mimeType: MARKDOWN,
      });
      if (!file)
        throw new Error(`Combined document ${target} was not activated`);
      resourceId = file.resourceId;
    } catch (error) {
      // The blob is ours (the create-only write succeeded); remove it so a
      // retry starts clean instead of meeting a file nobody can open.
      await driveDel([target]);
      throw error;
    }
    nudgeFileIndexing();
    return created(c, { id: resourceId, name, pathname: target });
  });
}
