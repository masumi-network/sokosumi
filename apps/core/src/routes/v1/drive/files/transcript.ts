import { createRoute, z } from "@hono/zod-openapi";
import {
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
import {
  isReadableImage,
  isTranscribableRecording,
  READABLE_IMAGE_CONTENT_TYPES,
  resolveUserUploadContentType,
  TRANSCRIBABLE_RECORDING_CONTENT_TYPES,
  transcriptName,
  VOICE_TRANSCRIPTION_MAX_BYTES,
} from "@sokosumi/utils";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import {
  drivePathOf,
  requireDriveFileAccess,
} from "@/helpers/drive-file-access";
import { parseDriveFilePathname } from "@/helpers/drive-file-pathname";
import { resolveDriveTasksWorkspace } from "@/helpers/drive-tasks-workspace";
import {
  conflict,
  errorResponseWithExtensionsSchema,
  notFound,
  payloadTooLarge,
  unprocessableEntity,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created, ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import {
  driveDel,
  driveHasAny,
  driveHead,
  drivePut,
  driveRead,
} from "@/lib/drive-blob";
import { nudgeFileIndexing } from "@/lib/files/in-process-indexer";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { readImageText } from "@/lib/image-text";
import { transcribeVoice } from "@/lib/voice-transcription";
import {
  activateDriveUploadResource,
  type DriveResourceKey,
  reserveDriveUploadResource,
} from "@/services/file-catalog.service";

const MARKDOWN = "text/markdown";
const MAX_MB = VOICE_TRANSCRIPTION_MAX_BYTES / 1024 / 1024;

const bodySchema = z.object({ pathname: z.string().min(1).max(1_000) });
const transcriptSchema = z
  .object({ id: z.string(), name: z.string(), pathname: z.string() })
  .openapi("DriveFileTranscript");

const existingSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    pathname: z.string(),
    sizeBytes: z.number().int().nullable(),
    contentRevision: z.number().int(),
  })
  .openapi("DriveFileExistingTranscript");

const readRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/transcript",
    description:
      "The transcript saved beside an audio or video recording in Drive (`<recording> transcript.md`), or the text saved beside an image (`<image> text.md`), found by its exact path. 404 when it has none. Access is reading the recording and the transcript.",
    tags: ["Drive"],
    request: { query: bodySchema },
    responses: {
      200: jsonSuccessResponse(existingSchema, "The saved transcript"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found - no transcript beside it"),
      422: jsonErrorResponse("Unprocessable Entity - invalid pathname"),
    },
  }),
);

const existsErrorSchema = errorResponseWithExtensionsSchema({
  id: z.string().optional(),
  name: z.string().optional(),
});

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/transcript",
    description: [
      "Transcribe an audio or video recording in Drive and save what was said as a Markdown file beside it, named `<recording> transcript.md`. For an image (photo, screenshot, scan), save the text in it instead, named `<image> text.md`.",
      `Recordings: ${TRANSCRIBABLE_RECORDING_CONTENT_TYPES.join(", ")}. Images: ${READABLE_IMAGE_CONTENT_TYPES.join(", ")}. Up to ${VOICE_TRANSCRIPTION_MAX_BYTES} bytes. The source file is not changed.`,
      "Access is reading the source file and writing the transcript into its folder. Never replaces a file: 409 when the transcript already exists, with its `id` and `name`; 422 `no_speech` when nothing was said or the image has no readable text.",
    ].join("\n"),
    tags: ["Drive"],
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: bodySchema } },
      },
    },
    responses: {
      201: jsonSuccessResponse(transcriptSchema, "The saved transcript"),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found - the source file is gone"),
      409: {
        description: "Conflict - the transcript already exists (`id`, `name`)",
        content: { "application/json": { schema: existsErrorSchema } },
      },
      413: jsonErrorResponse(
        "Payload Too Large - the file is over the size limit",
      ),
      422: jsonErrorResponse(
        "Unprocessable Entity - not a recording or image (`not_recording`), or no speech or text in it (`no_speech`)",
      ),
    },
  }),
);

/** The catalog row of a Drive file: its id and the name people see. */
function catalogFile(key: DriveResourceKey) {
  return prisma.fileResource.findUnique({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId: key.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope:
          key.scope === "user"
            ? FileSourceScope.USER
            : FileSourceScope.ORGANIZATION,
        sourceId: key.pathname,
      },
    },
    select: {
      id: true,
      displayName: true,
      sizeBytes: true,
      contentRevision: true,
      lifecycle: true,
    },
  });
}

async function transcriptExists(key: DriveResourceKey) {
  const file = await catalogFile(key);
  return conflict("This file already has a transcript in this folder", {
    kind: "transcript_exists",
    extensions: file ? { id: file.id, name: file.displayName } : {},
  });
}

/**
 * 409 when the transcript's name is taken: by a file (named, when the
 * catalog knows it) or by a folder, whose files sit under `name/`.
 */
async function requireNameFree(target: string, key: DriveResourceKey) {
  if (await driveHead(target)) throw await transcriptExists(key);
  if (await driveHasAny(`${target}/`))
    throw conflict("A folder with the transcript's name is in this folder", {
      kind: "transcript_exists",
    });
}

/**
 * The transcript path: `Calls/a.m4a` → `Calls/a transcript.md`, and for an
 * image `Scans/b.jpg` → `Scans/b text.md`. The kind comes from the stored
 * name so access is checked before the blob is read.
 */
function transcriptPathOf(pathname: string) {
  const slash = pathname.lastIndexOf("/");
  const folder = pathname.slice(0, slash);
  const fileName = pathname.slice(slash + 1);
  const image = isReadableImage(null, fileName);
  return {
    folder,
    image,
    target: `${folder}/${transcriptName(fileName, image)}`,
  };
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(readRoute, async (c) => {
    const { authContext } = c.var;
    const userContext = await requireAuthorizedUserContext(authContext);
    const { pathname } = c.req.valid("query");
    const { scope, ownerId } = parseDriveFilePathname(
      pathname,
      userContext.userId,
    );
    const { target } = transcriptPathOf(pathname);
    await requireDriveFileAccess(authContext, scope, ownerId, {
      changes: [drivePathOf(pathname), drivePathOf(target)],
    });
    const workspace = await resolveDriveTasksWorkspace({
      userContext,
      scope: scope === "user" ? "me" : "org",
      organizationId: scope === "organization" ? ownerId : undefined,
    });
    const file = await catalogFile({
      workspaceId: workspace.workspaceId,
      scope,
      ownerId,
      pathname: target,
    });
    if (file?.lifecycle !== FileResourceLifecycle.ACTIVE)
      throw notFound("This file has no transcript");
    return ok(c, {
      id: file.id,
      name: file.displayName,
      pathname: target,
      sizeBytes: file.sizeBytes,
      contentRevision: file.contentRevision,
    });
  });

  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const userContext = await requireAuthorizedUserContext(authContext);
    const { pathname } = c.req.valid("json");
    const { scope, ownerId } = parseDriveFilePathname(
      pathname,
      userContext.userId,
    );
    const { folder, image, target } = transcriptPathOf(pathname);
    await requireDriveFileAccess(authContext, scope, ownerId, {
      changes: [drivePathOf(pathname)],
      into: [drivePathOf(folder), drivePathOf(target)],
    });
    const workspace = await resolveDriveTasksWorkspace({
      userContext,
      scope: scope === "user" ? "me" : "org",
      organizationId: scope === "organization" ? ownerId : undefined,
    });
    const key = (path: string): DriveResourceKey => ({
      workspaceId: workspace.workspaceId,
      scope,
      ownerId,
      pathname: path,
    });

    const head = await driveHead(pathname);
    if (!head) throw notFound("The file was not found");
    const recording = await catalogFile(key(pathname));
    const recordingName =
      recording?.displayName ?? pathname.slice(folder.length + 1);
    const mediaType = resolveUserUploadContentType(
      recordingName,
      head.contentType ?? "",
    );
    if (
      !mediaType ||
      !(image
        ? isReadableImage(mediaType, recordingName)
        : isTranscribableRecording(mediaType, recordingName))
    )
      throw unprocessableEntity("Only audio and video recordings, or images", {
        kind: "not_recording",
      });
    if (head.size > VOICE_TRANSCRIPTION_MAX_BYTES)
      throw payloadTooLarge(`Files up to ${MAX_MB} MB`);
    await requireNameFree(target, key(target));

    const read = await driveRead(pathname);
    if (!read) throw notFound("The file was not found");
    const bytesIn = new Uint8Array(
      await new Response(read.stream).arrayBuffer(),
    );
    if (bytesIn.byteLength > VOICE_TRANSCRIPTION_MAX_BYTES)
      throw payloadTooLarge(`Files up to ${MAX_MB} MB`);
    const text = image
      ? await readImageText(bytesIn, mediaType)
      : await transcribeVoice(bytesIn);
    if (!text)
      throw unprocessableEntity(
        image
          ? "This image has no readable text"
          : "Nothing was said in this recording",
        { kind: "no_speech" },
      );

    // Create-only: a file that took this name while the model ran is kept,
    // and its catalog row is untouched because the blob write comes first.
    // The catalog has no "made from" field, so an image's text names it.
    const body = image ? `Text from ${recordingName}\n\n${text}` : text;
    const bytes = new TextEncoder().encode(`${body}\n`);
    try {
      await drivePut(target, Buffer.from(bytes), {
        contentType: MARKDOWN,
        addRandomSuffix: false,
        allowOverwrite: false,
      });
    } catch (error) {
      if (await driveHead(target)) throw await transcriptExists(key(target));
      throw error;
    }
    if (await driveHasAny(`${target}/`)) {
      await driveDel([target]);
      await requireNameFree(target, key(target));
    }
    const name = transcriptName(recordingName, image);
    let resourceId: string;
    try {
      await reserveDriveUploadResource({
        key: key(target),
        displayName: name,
        mimeType: MARKDOWN,
        sizeBytes: bytes.byteLength,
      });
      const file = await activateDriveUploadResource({
        key: key(target),
        sizeBytes: bytes.byteLength,
        mimeType: MARKDOWN,
      });
      if (!file) throw new Error(`Transcript ${target} was not activated`);
      resourceId = file.resourceId;
    } catch (error) {
      // The blob is ours (the create-only write above succeeded); remove it
      // so a retry starts clean instead of meeting a file nobody can open.
      await driveDel([target]);
      throw error;
    }
    nudgeFileIndexing();
    return created(c, { id: resourceId, name, pathname: target });
  });
}
