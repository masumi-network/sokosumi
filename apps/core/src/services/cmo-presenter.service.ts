import { FileSourceKind, FileSourceScope, Prisma } from "@sokosumi/database";
import {
  type CmoVideoSettings,
  parseCmoVideoSettings,
  SOKO_BOT_VOICEOVER_VOICES,
} from "@sokosumi/soko-bot";

import { unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { driveDel } from "@/lib/drive-blob";
import {
  findTalkingVideoPresenter,
  TALKING_VIDEO_PRESENTERS,
} from "@/lib/image-studio/talking-video";
import { type Cuso, requireCuso } from "@/services/cmo-cuso.service";
import {
  cusoDrive,
  saveCusoProjectFile,
} from "@/services/cuso-project-files.service";
import { tombstoneDriveUploadResource } from "@/services/file-catalog.service";

/** A phone selfie, scaled down in the browser first, fits well within this. */
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_SIDE = 1600;

/**
 * The owner's photo, to front Cuso's talking videos. Stored with the moment
 * they confirmed they may use it; a video uses it only while both are set.
 */
export async function setCmoPresenter(input: {
  userId: string;
  projectId: string;
  photo: Uint8Array;
}): Promise<void> {
  if (input.photo.byteLength > MAX_PHOTO_BYTES)
    throw unprocessableEntity("Choose a photo under 3 MB.");
  const cuso = await requireCuso(input);
  let jpeg: Buffer;
  const { default: sharp } = await import("sharp");
  try {
    jpeg = await sharp(input.photo)
      .rotate()
      .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    throw unprocessableEntity("Choose a JPEG, PNG or WebP photo.");
  }
  const drive = await cusoDrive(cuso);
  if (!drive) throw unprocessableEntity("Cuso's files are not available.");
  await removePresenterPhoto(cuso);
  const fileId = await saveCusoProjectFile(
    drive,
    { folder: "Presenter", filename: `presenter-${Date.now()}.jpg` },
    jpeg,
    "image/jpeg",
  );
  if (!fileId) throw unprocessableEntity("The photo could not be saved.");
  await prisma.project.update({
    where: { id: cuso.projectId },
    data: { presenterFileId: fileId, presenterConsentAt: new Date() },
    select: { id: true },
  });
}

/** Stop using the owner's photo; stock presenters front the videos again. */
export async function clearCmoPresenter(input: {
  userId: string;
  projectId: string;
}): Promise<void> {
  await removePresenterPhoto(await requireCuso(input));
}

/**
 * Deletes the Project's presenter photo from Files, then forgets it. The
 * file goes first: a delete that fails leaves the photo set, so removing it
 * again still finds it.
 */
async function removePresenterPhoto(
  cuso: Pick<Cuso, "projectId" | "workspaceId">,
): Promise<void> {
  const project = await prisma.project.findUnique({
    where: { id: cuso.projectId },
    select: { presenterFileId: true },
  });
  const file = project?.presenterFileId
    ? await prisma.fileResource.findFirst({
        where: {
          id: project.presenterFileId,
          workspaceId: cuso.workspaceId,
          sourceKind: FileSourceKind.DRIVE_UPLOAD,
          tombstonedAt: null,
        },
        select: { sourceId: true, sourceScope: true },
      })
    : null;
  if (file) {
    await driveDel([file.sourceId]);
    await tombstoneDriveUploadResource({
      workspaceId: cuso.workspaceId,
      scope:
        file.sourceScope === FileSourceScope.ORGANIZATION
          ? "organization"
          : "user",
      pathname: file.sourceId,
    });
  }
  await prisma.project.update({
    where: { id: cuso.projectId },
    data: { presenterFileId: null, presenterConsentAt: null },
    select: { id: true },
  });
}

/** Reads the Project's CMO video settings, filling defaults when unset. */
export async function getCmoVideoSettings(
  projectId: string,
): Promise<CmoVideoSettings> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { cmoVideoSettings: true },
  });
  return parseCmoVideoSettings(project?.cmoVideoSettings);
}

/** Updates the Project's CMO talking/short video settings (music, B-roll, defaults). */
export async function setCmoVideoSettings(input: {
  userId: string;
  projectId: string;
  settings: Partial<CmoVideoSettings>;
}): Promise<CmoVideoSettings> {
  const cuso = await requireCuso(input);
  const current = await getCmoVideoSettings(cuso.projectId);
  const next: CmoVideoSettings = {
    music: input.settings.music ?? current.music,
    broll: input.settings.broll ?? current.broll,
    defaultPresenter:
      input.settings.defaultPresenter !== undefined
        ? input.settings.defaultPresenter
        : current.defaultPresenter,
    defaultVoice:
      input.settings.defaultVoice !== undefined
        ? input.settings.defaultVoice
        : current.defaultVoice,
  };
  if (
    next.defaultPresenter !== null &&
    next.defaultPresenter !== "owner" &&
    !findTalkingVideoPresenter(next.defaultPresenter)
  ) {
    throw unprocessableEntity("Choose a listed presenter or automatic.");
  }
  if (
    next.defaultVoice !== null &&
    !(SOKO_BOT_VOICEOVER_VOICES as readonly string[]).includes(
      next.defaultVoice,
    )
  ) {
    throw unprocessableEntity("Choose a listed voice or automatic.");
  }
  const stored: Prisma.InputJsonObject = {
    music: next.music,
    broll: next.broll,
    defaultPresenter: next.defaultPresenter,
    defaultVoice: next.defaultVoice,
  };
  await prisma.project.update({
    where: { id: cuso.projectId },
    data: {
      cmoVideoSettings: stored,
    },
    select: { id: true },
  });
  return next;
}

/** Whether the Project has a saved presenter photo with recorded owner consent. */
export async function hasConsentedCmoPresenter(
  projectId: string,
): Promise<boolean> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { presenterFileId: true, presenterConsentAt: true },
  });
  return Boolean(project?.presenterFileId && project?.presenterConsentAt);
}

/**
 * Who fronts a talking video: "owner" is the Project's photo while it has
 * one with consent, anything else a stock presenter (the first when the id
 * is unknown). Null for "owner" without a consented photo.
 */
export async function talkingVideoPresenter(input: {
  projectId: string;
  presenter: string;
  userId: string;
}) {
  if (input.presenter !== "owner") {
    const stock =
      findTalkingVideoPresenter(input.presenter) ??
      TALKING_VIDEO_PRESENTERS[0]!;
    return { kind: "stock" as const, id: stock.id };
  }
  const project = await prisma.project.findUnique({
    where: { id: input.projectId },
    select: {
      presenterFileId: true,
      presenterConsentAt: true,
      workspace: { select: { organizationId: true } },
    },
  });
  if (!project?.presenterFileId || !project.presenterConsentAt) return null;
  return {
    kind: "file" as const,
    fileId: project.presenterFileId,
    consentAt: project.presenterConsentAt,
    actor: {
      kind: "soko_bot" as const,
      userId: input.userId,
      organizationId: project.workspace.organizationId,
    },
  };
}
