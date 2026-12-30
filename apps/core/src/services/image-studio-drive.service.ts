import { setTimeout as sleep } from "node:timers/promises";
import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  buildOrganizationDriveFilePathnameWithFolder,
  buildUserDriveFilePathnameWithFolder,
} from "@sokosumi/utils";
import {
  BlobError,
  BlobServiceNotAvailable,
  BlobUnknownError,
} from "@vercel/blob";

import prisma from "@/lib/db/prisma";
import { type DrivePutOptions, drivePut } from "@/lib/drive-blob";
import { recordCoreWarning } from "@/lib/evlog";
import { nudgeFileIndexing } from "@/lib/files/in-process-indexer";
import {
  requireStudioBlobToken,
  studioGet,
} from "@/lib/image-studio/blob-store";
import { downloadableAssetWhere } from "@/lib/image-studio/list-query";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  activateDriveUploadResource,
  reserveDriveUploadResource,
} from "@/services/file-catalog.service";
import { readAssetBytes } from "@/services/image-studio-assets.service";
import { recordStudioAdEvent } from "@/services/image-studio-events.service";

/**
 * Where every studio image and video lands in Files: one folder per Drive,
 * which Soko Bot, Social and newsletters attach from too.
 */
export const IMAGE_STUDIO_DRIVE_FOLDER = "Content Studio";

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "video/mp4": "mp4",
};

/** `a-red-fox-3f2a9c1d.png`, so two images of one prompt never share a name. */
export function studioAssetFileName(
  prompt: string,
  jobId: string,
  contentType: string,
): string {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  const video = contentType.startsWith("video/");
  const extension = EXTENSIONS[contentType] ?? (video ? "mp4" : "png");
  // The id's random end: its start is a time-ordered UUID's clock, the same
  // for every job made within a minute, so two slides of one carousel (same
  // prompt start) became one file and the second never reached its post.
  return `${slug || (video ? "video" : "image")}-${studioFileSuffix(jobId)}.${extension}`;
}

/** What ties a Files copy of a studio picture to the job that made it. */
export function studioFileSuffix(jobId: string): string {
  return jobId.replace(/-/g, "").slice(-8);
}

export interface StudioAssetDriveFile {
  id: string;
  name: string;
  pathname: string;
  mimeType: string;
  size: number;
}

type StudioDriveFileSource =
  | { bytes: Uint8Array }
  | { studioBlobPathname: string; sizeBytes: number };

function isRetryableStudioCopyError(error: unknown): boolean {
  return (
    error instanceof BlobServiceNotAvailable ||
    error instanceof BlobUnknownError ||
    (error instanceof BlobError &&
      /^Vercel Blob: Failed to fetch blob: 5\d{2}\b/.test(error.message)) ||
    (error instanceof TypeError &&
      [
        "fetch failed",
        "terminated",
        // The SDK's own retry cannot resend a consumed request body.
        "Response body object should not be disturbed or locked",
      ].includes(error.message))
  );
}

async function copyStudioBlobToDrive(
  studioBlobPathname: string,
  pathname: string,
  options: DrivePutOptions,
) {
  const token = requireStudioBlobToken();
  for (let attempt = 1; ; attempt += 1) {
    try {
      const source = await studioGet(studioBlobPathname, {
        access: "private",
        token,
        headers: { "accept-encoding": "identity" },
      });
      if (!source || source.statusCode !== 200)
        throw new Error("Studio image bytes are unavailable");
      try {
        return await drivePut(pathname, source.stream, options);
      } finally {
        await source.stream.cancel().catch(() => {});
      }
    } catch (error) {
      if (attempt === 3 || !isRetryableStudioCopyError(error)) throw error;
      await sleep(250 * attempt);
    }
  }
}

/** The pathname a file named `name` has in a folder of the owner's Drive. */
export function ownerDrivePathname(input: {
  organizationId: string | null;
  userId: string;
  folder: string;
  name: string;
}): string {
  return input.organizationId
    ? buildOrganizationDriveFilePathnameWithFolder(
        input.organizationId,
        input.folder,
        input.name,
      )
    : buildUserDriveFilePathnameWithFolder(
        input.userId,
        input.folder,
        input.name,
      );
}

/**
 * Writes `bytes` as a Content Studio file in the owner's Drive, replacing a
 * file of the same name. Null when the file could not be activated.
 */
export async function writeStudioDriveFile(
  input: {
    workspaceId: string;
    organizationId: string | null;
    userId: string;
    name: string;
    contentType: string;
  } & StudioDriveFileSource,
): Promise<(StudioAssetDriveFile & { url: string }) | null> {
  return writeOwnerDriveFile({
    ...input,
    pathname: ownerDrivePathname({
      ...input,
      folder: IMAGE_STUDIO_DRIVE_FOLDER,
    }),
  });
}

/**
 * Writes `bytes` at `pathname` in the owner's Drive, replacing what is there
 * (a re-upload keeps the file's id). Null when it could not be activated.
 */
export async function writeOwnerDriveFile(
  input: {
    workspaceId: string;
    organizationId: string | null;
    userId: string;
    pathname: string;
    name: string;
    contentType: string;
    /** False: the caller indexes this file itself (a benchmark fixture). */
    nudgeIndexing?: false;
  } & StudioDriveFileSource,
): Promise<(StudioAssetDriveFile & { url: string }) | null> {
  const { pathname, name, contentType } = input;
  const sizeBytes = "bytes" in input ? input.bytes.byteLength : input.sizeBytes;
  const key = {
    workspaceId: input.workspaceId,
    scope: input.organizationId ? ("organization" as const) : ("user" as const),
    ownerId: input.organizationId ?? input.userId,
    pathname,
  };
  await reserveDriveUploadResource({
    key,
    displayName: name,
    mimeType: contentType,
    sizeBytes,
  });
  const options = { contentType, addRandomSuffix: false, allowOverwrite: true };
  const blob =
    "bytes" in input
      ? await drivePut(
          pathname,
          Buffer.from(
            input.bytes.buffer,
            input.bytes.byteOffset,
            input.bytes.byteLength,
          ),
          options,
        )
      : await copyStudioBlobToDrive(
          input.studioBlobPathname,
          pathname,
          options,
        );
  const activated = await activateDriveUploadResource({
    key,
    sizeBytes,
    mimeType: contentType,
  });
  if (!activated) return null;
  if (input.nudgeIndexing !== false) nudgeFileIndexing();
  return {
    id: activated.resourceId,
    name,
    pathname,
    mimeType: contentType,
    size: sizeBytes,
    url: blob.url,
  };
}

/**
 * A ready studio image, copied once into the owner's Drive.
 *
 * Studio bytes live in a private store Social cannot attach. The copy is
 * keyed by the job, so asking again returns the same file.
 */
export async function ensureStudioAssetDriveFile(input: {
  projectId: string;
  assetId: string;
  workspaceId: string;
  organizationId: string | null;
  userId: string;
  prompt?: string;
  jobId?: string;
}): Promise<StudioAssetDriveFile | null> {
  const asset = await prisma.projectImageAsset.findFirst({
    where: {
      id: input.assetId,
      projectId: input.projectId,
      ...downloadableAssetWhere,
    },
    select: {
      bytes: true,
      blobPathname: true,
      contentType: true,
      prompt: true,
      jobId: true,
    },
  });
  if (!asset) return null;

  const prompt = input.prompt ?? asset.prompt;
  const jobId = input.jobId ?? asset.jobId;
  const name = studioAssetFileName(prompt, jobId, asset.contentType);
  const pathname = ownerDrivePathname({
    ...input,
    folder: IMAGE_STUDIO_DRIVE_FOLDER,
    name,
  });
  const live = await prisma.fileResource.findUnique({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId: input.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope: input.organizationId
          ? FileSourceScope.ORGANIZATION
          : FileSourceScope.USER,
        sourceId: pathname,
      },
    },
    select: {
      id: true,
      lifecycle: true,
      tombstonedAt: true,
      mimeType: true,
      sizeBytes: true,
    },
  });
  if (live?.lifecycle === "ACTIVE" && !live.tombstonedAt) {
    return {
      id: live.id,
      name,
      pathname,
      mimeType: live.mimeType ?? asset.contentType,
      size: live.sizeBytes ?? 0,
    };
  }

  return writeStudioDriveFile({
    ...input,
    name,
    bytes: await readAssetBytes(asset.blobPathname, asset.bytes),
    contentType: asset.contentType,
  });
}

/**
 * Put one delivered image or video into the Content Studio folder in Files.
 *
 * Best effort by design: the asset is already stored, paid for and visible in
 * the studio, so a failure here is logged and never fails settlement. The
 * name is keyed by the job, so a later attach reuses this file.
 */
export async function publishStudioAssetToFiles(
  input: {
    assetId: string;
    jobId: string;
    workspaceId: string;
    organizationId: string | null;
    userId: string;
    prompt: string;
    contentType: string;
  } & StudioDriveFileSource,
): Promise<void> {
  try {
    const file = await writeStudioDriveFile({
      ...input,
      name: studioAssetFileName(input.prompt, input.jobId, input.contentType),
    });
    if (file) {
      await recordStudioAdEvent({
        workspaceId: input.workspaceId,
        assetId: input.assetId,
        userId: input.userId,
        type: "copied_to_files",
        meta: { pathname: file.pathname },
      });
    }
  } catch (error) {
    // The file name is made from the prompt, which the error can quote.
    recordCoreWarning(
      {
        operation: "image_job_settle",
        imageJobs: [
          { id: input.jobId, failure: messageSafeErrorFields(error) },
        ],
      },
      {
        message: "Could not add a generated image to Files",
        why: "Writing the image into the Content Studio folder failed",
        fix: "The image stays in the studio; attaching it anywhere adds it to Files again.",
      },
    );
  }
}

/**
 * Names of the Task each project used to get as its studio "folder", before
 * studio files went to the Content Studio folder in Files.
 */
const LEGACY_FOLDER_TASK_NAMES = ["Content Studio Outputs", "Image generation"];
let legacyFolderTasksMoved = false;

/**
 * Moves the files of the old per-project folder Tasks into Content Studio in
 * Files and archives each Task once all its files are there. Runs from the
 * image-jobs sync a few Tasks at a time; once none are left it stops asking
 * until the next cold start.
 */
export async function moveLegacyStudioFolderTasks(
  limit: number,
): Promise<{ moved: number; failed: number }> {
  if (legacyFolderTasksMoved) return { moved: 0, failed: 0 };
  const tasks = await prisma.task.findMany({
    where: {
      name: { in: LEGACY_FOLDER_TASK_NAMES },
      projectId: { not: null },
      status: "COMPLETED",
      description: null,
      archivedAt: null,
    },
    orderBy: { updatedAt: "asc" },
    take: limit,
    select: {
      id: true,
      workspaceId: true,
      organizationId: true,
      ownerId: true,
      creatorUserId: true,
      files: { select: { name: true, fileUrl: true, mimeType: true } },
    },
  });
  if (tasks.length === 0) legacyFolderTasksMoved = true;
  let moved = 0;
  let failed = 0;
  for (const task of tasks) {
    const userId = task.ownerId ?? task.creatorUserId;
    try {
      if (!userId) throw new Error("folder Task has no owner");
      for (const file of task.files) {
        if (!file.fileUrl) continue;
        const response = await fetch(file.fileUrl, {
          signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok) throw new Error(`download ${response.status}`);
        const written = await writeStudioDriveFile({
          workspaceId: task.workspaceId,
          organizationId: task.organizationId,
          userId,
          name: file.name,
          bytes: new Uint8Array(await response.arrayBuffer()),
          contentType:
            file.mimeType ??
            response.headers.get("content-type") ??
            "image/png",
        });
        if (!written) throw new Error(`could not save ${file.name}`);
      }
      await prisma.task.update({
        where: { id: task.id },
        data: { archivedAt: new Date() },
      });
      moved += 1;
    } catch (error) {
      failed += 1;
      // Bumped so the next tick tries the others first.
      await prisma.task.update({
        where: { id: task.id },
        data: { updatedAt: new Date() },
      });
      // The error can name the person's files, so no cause.
      recordCoreWarning(
        {
          operation: "image_studio_legacy_folder_move",
          tasks: [{ id: task.id, failure: messageSafeErrorFields(error) }],
        },
        {
          message: "Could not move an old studio folder Task to Files",
          why: "Copying its files into the Content Studio folder failed",
          fix: "The Task is kept and the next image-jobs sync tries the others first, then this one again.",
        },
      );
    }
  }
  return { moved, failed };
}

/** Facebook takes a Reel of 3 to 90 seconds. */
const REEL_SECONDS = { min: 3, max: 90 };

/**
 * What Content Studio made the post's video as: a talking video (a generated
 * presenter, labelled AI-made where the network can), and whether it is a
 * vertical short video a network shows as a Reel (a video's asset holds no
 * size, so its job's ratio or the still it animates says). Core names a video's copy
 * in Files itself (`studioAssetFileName`): the Content Studio folder, and the
 * job id's last eight hex digits before the extension.
 */
export async function studioVideoOfMedia(
  projectId: string,
  media: readonly { pathname: string; name: string; kind: string }[],
): Promise<{ talking: boolean; reel: boolean }> {
  const suffixes = media.flatMap((item) => {
    if (item.kind !== "video") return [];
    if (!item.pathname.includes(`/${IMAGE_STUDIO_DRIVE_FOLDER}/`)) return [];
    const match = /-([0-9a-f]{8})\.[a-z0-9]+$/.exec(item.name);
    return match?.[1] ? [match[1]] : [];
  });
  if (suffixes.length === 0) return { talking: false, reel: false };
  const rows = await prisma.$queryRaw<
    { talking: boolean; vertical: boolean; seconds: number | null }[]
  >`
    select job.kind = 'TALKING_VIDEO' as talking,
      (
        job.settings->>'aspectRatio' = '9:16'
        or exists (
          select 1 from ${sharedTable("project_image_asset")} still
          where still.id = any(job."referenceAssetIds")
            and still.height > still.width
        )
      ) as vertical,
      asset."durationSeconds" as seconds
    from ${sharedTable("project_image_job")} job
    join ${sharedTable("project_image_asset")} asset on asset."jobId" = job.id
    where job."projectId" = ${projectId}::uuid
      and asset."mediaType" = 'VIDEO'
      and right(replace(job.id::text, '-', ''), 8) = any(${suffixes})`;
  return {
    talking: rows.some((row) => row.talking),
    reel: rows.some(
      (row) =>
        row.vertical &&
        row.seconds !== null &&
        row.seconds >= REEL_SECONDS.min &&
        row.seconds <= REEL_SECONDS.max,
    ),
  };
}
