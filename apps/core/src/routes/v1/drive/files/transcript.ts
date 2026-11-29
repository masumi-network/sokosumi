import { createRoute, z } from "@hono/zod-openapi";
import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import {
  DRIVE_FILE_MAX_NAME_LENGTH,
  isTranscribableRecording,
  TRANSCRIBABLE_RECORDING_CONTENT_TYPES,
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
import { created } from "@/helpers/response";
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

const existsErrorSchema = errorResponseWithExtensionsSchema({
  id: z.string().optional(),
  name: z.string().optional(),
});

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/transcript",
    description: [
      "Transcribe an audio or video recording in Drive and save what was said as a Markdown file beside it, named `<recording> transcript.md`.",
      `Recordings: ${TRANSCRIBABLE_RECORDING_CONTENT_TYPES.join(", ")}, up to ${VOICE_TRANSCRIPTION_MAX_BYTES} bytes. The recording is not changed.`,
      "Access is reading the recording and writing the transcript into its folder. Never replaces a file: 409 when the transcript already exists, with its `id` and `name`; 422 `no_speech` when nothing was said.",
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
      404: jsonErrorResponse("Not Found - the recording is gone"),
      409: {
        description: "Conflict - the transcript already exists (`id`, `name`)",
        content: { "application/json": { schema: existsErrorSchema } },
      },
      413: jsonErrorResponse("Payload Too Large - the recording is too long"),
      422: jsonErrorResponse(
        "Unprocessable Entity - not a recording (`not_recording`) or nothing was said (`no_speech`)",
      ),
    },
  }),
);

/** `Call 03.m4a` → `Call 03 transcript.md`, kept within Drive's name limit. */
export function transcriptName(recordingName: string): string {
  const base = recordingName.replace(/\.[^.]+$/, "") || recordingName;
  const suffix = " transcript.md";
  return `${base.slice(0, DRIVE_FILE_MAX_NAME_LENGTH - suffix.length)}${suffix}`;
}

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
    select: { id: true, displayName: true },
  });
}

async function transcriptExists(key: DriveResourceKey) {
  const file = await catalogFile(key);
  return conflict("This recording already has a transcript in this folder", {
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

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const userContext = await requireAuthorizedUserContext(authContext);
    const { pathname } = c.req.valid("json");
    const { scope, ownerId } = parseDriveFilePathname(
      pathname,
      userContext.userId,
    );
    const slash = pathname.lastIndexOf("/");
    const folder = pathname.slice(0, slash);
    const target = `${folder}/${transcriptName(pathname.slice(slash + 1))}`;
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
    if (!head) throw notFound("The recording was not found");
    const recording = await catalogFile(key(pathname));
    const recordingName = recording?.displayName ?? pathname.slice(slash + 1);
    if (!isTranscribableRecording(head.contentType, recordingName))
      throw unprocessableEntity("Only audio and video recordings", {
        kind: "not_recording",
      });
    if (head.size > VOICE_TRANSCRIPTION_MAX_BYTES)
      throw payloadTooLarge(`Recordings up to ${MAX_MB} MB`);
    await requireNameFree(target, key(target));

    const read = await driveRead(pathname);
    if (!read) throw notFound("The recording was not found");
    const audio = new Uint8Array(await new Response(read.stream).arrayBuffer());
    if (audio.byteLength > VOICE_TRANSCRIPTION_MAX_BYTES)
      throw payloadTooLarge(`Recordings up to ${MAX_MB} MB`);
    const text = await transcribeVoice(audio);
    if (!text)
      throw unprocessableEntity("Nothing was said in this recording", {
        kind: "no_speech",
      });

    // Create-only: a file that took this name while the model ran is kept,
    // and its catalog row is untouched because the blob write comes first.
    const bytes = new TextEncoder().encode(`${text}\n`);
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
    const name = transcriptName(recordingName);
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
