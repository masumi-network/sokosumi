import prisma from "@/lib/db/prisma";
import { createCoreLogger, logCoreWarning } from "@/lib/evlog";
import type { Cuso } from "@/services/cmo-cuso.service";
import { updateFileMetadata } from "@/services/file-metadata.service";
import {
  ownerDrivePathname,
  writeOwnerDriveFile,
} from "@/services/image-studio-drive.service";

/**
 * Where Cuso saves files: the organization's Files (the runner's when there is
 * no organization), each one confirmed on his Project (ADR 0062).
 */
export interface CusoDrive {
  workspaceId: string;
  organizationId: string | null;
  /** Cuso's runner (ADR 0061): the files are saved as this member. */
  userId: string;
  /** Cuso's Project: every saved file is confirmed as one of its files. */
  projectId: string;
}

/** Cuso's Drive, or null when his workspace has no member to save as. */
export async function cusoDrive(
  cuso: Pick<Cuso, "workspaceId" | "sokoBotId" | "projectId">,
): Promise<CusoDrive | null> {
  // Loaded here: the CMO services import this module.
  const { cmoRunnerUserId } = await import("@/services/cmo-cuso.service");
  const runnerId = await cmoRunnerUserId(cuso);
  if (!runnerId) return null;
  const workspace = await prisma.workspace.findUnique({
    where: { id: cuso.workspaceId },
    select: { organizationId: true },
  });
  if (!workspace) return null;
  return {
    workspaceId: cuso.workspaceId,
    organizationId: workspace.organizationId,
    userId: runnerId,
    projectId: cuso.projectId,
  };
}

/** Edits a file's Project links, as Cuso's runner. False when nothing changed. */
async function editProjectLink(
  drive: CusoDrive,
  resourceId: string,
  edit: { confirmProjectIds: string[] } | { removeProjectIds: string[] },
): Promise<boolean> {
  // The index job queued on upload may edit the metadata at the same time.
  for (let attempt = 0; attempt < 3; attempt++) {
    const resource = await prisma.fileResource.findUnique({
      where: { id: resourceId },
      select: { metadataRevision: true },
    });
    if (!resource) return false;
    const outcome = await updateFileMetadata({
      workspaceId: drive.workspaceId,
      actor: {
        userId: drive.userId,
        organizationId: drive.organizationId,
        kind: "soko_bot",
      },
      resourceId,
      request: { expectedMetadataRevision: resource.metadataRevision, ...edit },
    });
    if (outcome.status !== "conflict") return outcome.status === "applied";
  }
  return false;
}

/**
 * Takes a file off Cuso's Project, so nothing is made from it any more. The
 * file itself stays in Files. False when it could not be taken off.
 */
export function unlinkCusoProjectFile(
  drive: CusoDrive,
  resourceId: string,
): Promise<boolean> {
  return editProjectLink(drive, resourceId, {
    removeProjectIds: [drive.projectId],
  });
}

/** Confirms the file on the Project, as Cuso's runner; best effort. */
async function linkToProject(
  drive: CusoDrive,
  resourceId: string,
): Promise<void> {
  try {
    await editProjectLink(drive, resourceId, {
      confirmProjectIds: [drive.projectId],
    });
  } catch (error) {
    // Cuso saves files from background turns and crons, never inside a
    // request, so this is its own event.
    const log = createCoreLogger({
      operation: "cuso_project_file_link",
      project: { id: drive.projectId },
      fileResource: { id: resourceId },
    });
    logCoreWarning(
      log,
      {
        message: "Cuso saved a file but could not link it to his Project",
        why: "The file metadata update failed",
        fix: "The file is in Files; confirm it on the Project by hand, or let Cuso save it again.",
      },
      // The raw error is redacted detail, never the why.
      { cause: error },
    );
    log.emit();
  }
}

/**
 * Writes bytes into Cuso's Drive, as a re-upload when the name exists, and
 * confirms the file on the Project. A file is named by folder and filename,
 * or rewritten in place by the pathname it already has. Returns the file's id.
 */
export async function saveCusoProjectFile(
  drive: CusoDrive,
  target:
    | { folder: string; filename: string }
    | { pathname: string; filename: string },
  body: Buffer,
  contentType: string,
): Promise<string | null> {
  const file = await writeOwnerDriveFile({
    ...drive,
    pathname:
      "pathname" in target
        ? target.pathname
        : ownerDrivePathname({ ...drive, ...target, name: target.filename }),
    name: target.filename,
    bytes: body,
    contentType,
  });
  if (!file) return null;
  await linkToProject(drive, file.id);
  return file.id;
}
