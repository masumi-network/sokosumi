import { createRoute, z } from "@hono/zod-openapi";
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
  notFound,
  payloadTooLarge,
  unprocessableEntity,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import { driveExists, driveHead, driveRead } from "@/lib/drive-blob";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { transcribeVoice } from "@/lib/voice-transcription";
import { writeOwnerDriveFile } from "@/services/image-studio-drive.service";

const MARKDOWN = "text/markdown";
const MAX_MB = VOICE_TRANSCRIPTION_MAX_BYTES / 1024 / 1024;

const bodySchema = z.object({ pathname: z.string().min(1).max(1_000) });
const transcriptSchema = z
  .object({ id: z.string(), name: z.string(), pathname: z.string() })
  .openapi("DriveFileTranscript");

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/transcript",
    description: [
      "Transcribe an audio or video recording in Drive and save what was said as a Markdown file beside it, named `<recording> transcript.md`.",
      `Recordings: ${TRANSCRIBABLE_RECORDING_CONTENT_TYPES.join(", ")}, up to ${VOICE_TRANSCRIPTION_MAX_BYTES} bytes. The recording is not changed.`,
      "Access is reading the recording and writing into its folder. 409 when that transcript already exists; 422 `no_speech` when nothing was said.",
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
      409: jsonErrorResponse("Conflict - the transcript already exists"),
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
    const name = transcriptName(pathname.slice(slash + 1));
    const target = `${folder}/${name}`;
    await requireDriveFileAccess(authContext, scope, ownerId, {
      changes: [drivePathOf(pathname)],
      into: [drivePathOf(folder)],
    });

    const head = await driveHead(pathname);
    if (!head) throw notFound("The recording was not found");
    if (!isTranscribableRecording(head.contentType))
      throw unprocessableEntity("Only audio and video recordings", {
        kind: "not_recording",
      });
    if (head.size > VOICE_TRANSCRIPTION_MAX_BYTES)
      throw payloadTooLarge(`Recordings up to ${MAX_MB} MB`);
    if (await driveExists(target))
      throw conflict(`"${name}" already exists in this folder`);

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

    const workspace = await resolveDriveTasksWorkspace({
      userContext,
      scope: scope === "user" ? "me" : "org",
      organizationId: scope === "organization" ? ownerId : undefined,
    });
    const recordingName = pathname.slice(slash + 1);
    const file = await writeOwnerDriveFile({
      workspaceId: workspace.workspaceId,
      organizationId: scope === "organization" ? ownerId : null,
      userId: userContext.userId,
      pathname: target,
      name,
      bytes: new TextEncoder().encode(`# ${recordingName}\n\n${text}\n`),
      contentType: MARKDOWN,
    });
    if (!file) throw new Error(`Transcript ${target} was not activated`);
    return created(c, { id: file.id, name, pathname: target });
  });
}
