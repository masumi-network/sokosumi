import { createRoute, z } from "@hono/zod-openapi";
import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import {
  isTableImage,
  sniffImageMimeFromBytes,
  TABLE_IMAGE_CONTENT_TYPES,
  TABLE_IMAGE_MAX_BYTES,
} from "@sokosumi/utils";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import {
  drivePathOf,
  requireDriveFileAccess,
} from "@/helpers/drive-file-access";
import { parseDriveFilePathname } from "@/helpers/drive-file-pathname";
import { resolveDriveTasksWorkspace } from "@/helpers/drive-tasks-workspace";
import {
  notFound,
  payloadTooLarge,
  unprocessableEntity,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import { driveHead, driveRead } from "@/lib/drive-blob";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { IMAGE_TABLE_MAX_ROWS, readImageTable } from "@/lib/image-table";

const MAX_MB = TABLE_IMAGE_MAX_BYTES / 1024 / 1024;

const bodySchema = z.object({ pathname: z.string().min(1).max(1_000) });
const tableSchema = z
  .object({
    rows: z
      .array(z.array(z.string()))
      .describe("The table's rows, its column names first; every row as wide"),
  })
  .openapi("DriveImageTable");

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/image-table",
    description: [
      "Read the table or list in a Drive image (a photo or screenshot of a price list, menu, stock sheet or sign-up list) as rows of cells, column names first.",
      `Images: ${TABLE_IMAGE_CONTENT_TYPES.join(", ")}, up to ${TABLE_IMAGE_MAX_BYTES} bytes. Reads up to ${IMAGE_TABLE_MAX_ROWS - 1} rows. Saves nothing: check the rows, then create a Table with them.`,
      "Access is reading the image. 422 `not_image` for other files, `no_table` when the image holds no table.",
    ].join("\n"),
    tags: ["Drive"],
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: bodySchema } },
      },
    },
    responses: {
      200: jsonSuccessResponse(tableSchema, "The table read from the image"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found - the image is gone"),
      413: jsonErrorResponse("Payload Too Large - the image is too large"),
      422: jsonErrorResponse(
        "Unprocessable Entity - not a readable image (`not_image`) or no table in it (`no_table`)",
      ),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const userContext = await requireAuthorizedUserContext(authContext);
    const { pathname } = c.req.valid("json");
    const { scope, ownerId } = parseDriveFilePathname(
      pathname,
      userContext.userId,
    );
    await requireDriveFileAccess(authContext, scope, ownerId, {
      changes: [drivePathOf(pathname)],
    });
    const head = await driveHead(pathname);
    if (!head) throw notFound("The image was not found");
    const workspace = await resolveDriveTasksWorkspace({
      userContext,
      scope: scope === "user" ? "me" : "org",
      organizationId: scope === "organization" ? ownerId : undefined,
    });
    // The name people gave it: a stored name may have lost its extension.
    const file = await prisma.fileResource.findUnique({
      where: {
        workspaceId_sourceKind_sourceScope_sourceId: {
          workspaceId: workspace.workspaceId,
          sourceKind: FileSourceKind.DRIVE_UPLOAD,
          sourceScope:
            scope === "user"
              ? FileSourceScope.USER
              : FileSourceScope.ORGANIZATION,
          sourceId: pathname,
        },
      },
      select: { displayName: true },
    });
    const name =
      file?.displayName ?? pathname.slice(pathname.lastIndexOf("/") + 1);
    if (!isTableImage(head.contentType, name))
      throw unprocessableEntity("Only JPEG, PNG and WebP images", {
        kind: "not_image",
      });
    if (head.size > TABLE_IMAGE_MAX_BYTES)
      throw payloadTooLarge(`Images up to ${MAX_MB} MB`);

    const read = await driveRead(pathname);
    if (!read) throw notFound("The image was not found");
    const image = new Uint8Array(await new Response(read.stream).arrayBuffer());
    if (image.byteLength > TABLE_IMAGE_MAX_BYTES)
      throw payloadTooLarge(`Images up to ${MAX_MB} MB`);
    // The bytes decide: a HEIC or GIF renamed to .jpg is not sent.
    const mediaType = sniffImageMimeFromBytes(image);
    if (!mediaType || !TABLE_IMAGE_CONTENT_TYPES.includes(mediaType))
      throw unprocessableEntity("Only JPEG, PNG and WebP images", {
        kind: "not_image",
      });
    const rows = await readImageTable(image, mediaType);
    // A header alone is no table either.
    if (rows.length < 2)
      throw unprocessableEntity("No table was found in this image", {
        kind: "no_table",
      });
    return ok(c, { rows });
  });
}
