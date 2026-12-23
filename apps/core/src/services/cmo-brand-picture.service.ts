import { createHash } from "node:crypto";
import {
  FileMetadataState,
  FileResourceLifecycle,
  FileSourceKind,
} from "@sokosumi/database";

import prisma from "@/lib/db/prisma";
import { driveOwnerOf } from "@/lib/drive-blob";
import {
  CMO_BRAND_LOGO_FOLDER,
  CMO_BRAND_PICTURES_FOLDER,
  CMO_OWNER_FILE_PREFIX,
  CMO_OWNER_LOGO_FILES,
  cmoBrandPictureFileIds,
  cmoOwnerLogoFileIds,
  isCmoOwnerBrandFile,
  listCmoChangeablePictures,
} from "@/services/cmo-brand-media.service";
import { lightOnly, logoPng } from "@/services/cmo-brand-visual.service";
import {
  listCmoChatPictures,
  readDrivePicture,
} from "@/services/cmo-chat-picture.service";
import type { Cuso } from "@/services/cmo-cuso.service";
import {
  type CusoDrive,
  cusoDrive,
  saveCusoProjectFile,
  unlinkCusoProjectFile,
} from "@/services/cuso-project-files.service";
import { ownerDrivePathname } from "@/services/image-studio-drive.service";

/** Enough for a brand, short enough for Cuso's context. */
export const MAX_OWNER_BRAND_PICTURES = 24;
const MAX_SIDE = 2048;
const MAX_INPUT_PIXELS = 50_000_000;
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** A change that cannot be made, in words for Cuso. */
export class CmoBrandPictureError extends Error {}

type BrandOwner = Pick<Cuso, "projectId" | "workspaceId" | "sokoBotId">;

/** What Cuso can change: the pictures sent to him, the brand's, and the logo in use. */
export async function cmoBrandPictureChoices(projectId: string) {
  const [sentPictures, brand] = await Promise.all([
    listCmoChatPictures(projectId),
    listCmoChangeablePictures(projectId),
  ]);
  return {
    sentPictures,
    brandPictures: brand.pictures,
    logo: brand.logo,
    logoOnDark: brand.logoOnDark,
  };
}

async function driveOf(cuso: BrandOwner): Promise<CusoDrive> {
  const drive = await cusoDrive(cuso);
  if (!drive)
    throw new CmoBrandPictureError("The brand's files are not available now.");
  return drive;
}

/** A picture file confirmed on Cuso's own Project; anything else is refused. */
async function projectPicture(
  projectId: string,
  fileId: string,
): Promise<{ sourceId: string; bytes: Uint8Array }> {
  const link = await prisma.fileProjectLink.findFirst({
    where: {
      projectId,
      state: FileMetadataState.CONFIRMED,
      resource: {
        id: fileId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        lifecycle: FileResourceLifecycle.ACTIVE,
        mimeType: { in: PICTURE_TYPES },
      },
    },
    select: { resource: { select: { sourceId: true } } },
  });
  if (!link)
    throw new CmoBrandPictureError(
      "No PNG, JPEG or WebP picture of this Project has that fileId. Use action list to see the ones you can use.",
    );
  const { sourceId } = link.resource;
  const bytes = await readDrivePicture(sourceId);
  if (!bytes)
    throw new CmoBrandPictureError(
      "That picture could not be read. Try again.",
    );
  return { sourceId, bytes };
}

/** One name per source file, so asking twice saves one picture. */
function ownerFileKey(fileId: string): string {
  return createHash("sha256").update(fileId).digest("hex").slice(0, 16);
}

/** Takes files off the Project; throws when one stays. */
async function unlinkAll(
  drive: CusoDrive,
  fileIds: readonly string[],
): Promise<void> {
  for (const fileId of fileIds)
    if (!(await unlinkCusoProjectFile(drive, fileId)))
      throw new CmoBrandPictureError(
        "The old picture could not be taken out. Try again.",
      );
}

/**
 * Takes a brand picture off the Project. Older captures' files of its slot go
 * without a trace: only the chosen one counts as taken out by the owner, so
 * the next read of the site leaves out that picture and no other.
 */
async function takeOut(
  drive: CusoDrive,
  chosenId: string,
  slotFileIds: readonly string[],
): Promise<void> {
  await prisma.fileProjectLink.deleteMany({
    where: {
      projectId: drive.projectId,
      resourceId: { in: slotFileIds.filter((id) => id !== chosenId) },
    },
  });
  await unlinkAll(drive, [chosenId]);
}

/**
 * Saves a file and returns its id once it is confirmed on the Project, else
 * null: the save itself does not fail when only the Project link does.
 */
async function saveOnProject(
  ...save: Parameters<typeof saveCusoProjectFile>
): Promise<string | null> {
  const fileId = await saveCusoProjectFile(...save);
  if (!fileId) return null;
  const link = await prisma.fileProjectLink.findFirst({
    where: {
      projectId: save[0].projectId,
      resourceId: fileId,
      state: FileMetadataState.CONFIRMED,
    },
    select: { id: true },
  });
  return link ? fileId : null;
}

/** A white mark on transparency, which a JPEG on white would lose. */
async function blankOnWhite(bytes: Uint8Array): Promise<boolean> {
  const png = await logoPng(Buffer.from(bytes));
  if (!png) return false;
  const { default: sharp } = await import("sharp");
  const { isOpaque } = await sharp(png).stats();
  return !isOpaque && (await lightOnly(png));
}

/**
 * Keeps a picture of the Project as a brand picture: a JPEG (Instagram takes
 * nothing else) named by what it shows. Saving a brand picture the owner gave
 * before only changes its description.
 */
export async function saveCmoBrandPicture(
  cuso: BrandOwner,
  input: { fileId: string; description: string; replacesFileId?: string },
): Promise<{ fileId: string; description: string; replaced: boolean }> {
  const replaces =
    input.replacesFileId && input.replacesFileId !== input.fileId
      ? await cmoBrandPictureFileIds(cuso.projectId, input.replacesFileId)
      : [];
  if (
    input.replacesFileId &&
    input.replacesFileId !== input.fileId &&
    replaces.length === 0
  )
    throw new CmoBrandPictureError(
      "replacesFileId is not one of the brand pictures. Use action list to see them.",
    );
  const source = await projectPicture(cuso.projectId, input.fileId);
  if (await blankOnWhite(source.bytes))
    throw new CmoBrandPictureError(
      "That picture is white on a transparent background, so as a brand picture it would be blank. If it is the logo, use set_logo.",
    );
  const drive = await driveOf(cuso);
  const isBrandPicture = Boolean(
    driveOwnerOf(source.sourceId)?.path.startsWith(
      `${CMO_BRAND_PICTURES_FOLDER}/${CMO_OWNER_FILE_PREFIX}`,
    ),
  );
  const pathname = isBrandPicture
    ? source.sourceId
    : ownerDrivePathname({
        ...drive,
        folder: CMO_BRAND_PICTURES_FOLDER,
        name: `${CMO_OWNER_FILE_PREFIX}${ownerFileKey(input.fileId)}.jpg`,
      });
  const { pictures } = await listCmoChangeablePictures(cuso.projectId);
  const kept = pictures.filter(
    (picture) => picture.fromOwner && !replaces.includes(picture.fileId),
  );
  if (!isBrandPicture && kept.length >= MAX_OWNER_BRAND_PICTURES)
    throw new CmoBrandPictureError(
      `The brand has ${MAX_OWNER_BRAND_PICTURES} pictures from the owner already. Ask which one to remove or replace.`,
    );
  const description = input.description.replace(/[\\/\s]+/g, " ").trim();
  const { default: sharp } = await import("sharp");
  const body = await sharp(source.bytes, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 90 })
    .toBuffer();
  const fileId = await saveOnProject(
    drive,
    { pathname, filename: `${description}.jpg` },
    body,
    "image/jpeg",
  );
  if (!fileId)
    throw new CmoBrandPictureError(
      "The picture could not be saved. Try again.",
    );
  // Replacing the brand picture made from this same file rewrote it in place.
  if (input.replacesFileId && replaces.length > 0 && !replaces.includes(fileId))
    await takeOut(drive, input.replacesFileId, replaces);
  return { fileId, description, replaced: replaces.length > 0 };
}

/**
 * Stops using a brand picture. The file stays in Files, and a later capture
 * of the site leaves a removed picture out when its alt text names it.
 */
export async function removeCmoBrandPicture(
  cuso: BrandOwner,
  fileId: string,
): Promise<{ fromOwner: boolean }> {
  const fileIds = await cmoBrandPictureFileIds(cuso.projectId, fileId);
  if (fileIds.length === 0)
    throw new CmoBrandPictureError(
      "That is not one of the brand pictures. Use action list to see them.",
    );
  const { pictures } = await listCmoChangeablePictures(cuso.projectId);
  await takeOut(await driveOf(cuso), fileId, fileIds);
  return {
    fromOwner:
      pictures.find((picture) => picture.fileId === fileId)?.fromOwner ?? false,
  };
}

/**
 * Uses a picture of the Project as the brand's logo, in place of the site's.
 * A white logo and one for light backgrounds stand side by side: a new one
 * takes the place of the owner's earlier logo of its own kind only.
 */
export async function setCmoOwnerLogo(
  cuso: BrandOwner,
  fileId: string,
): Promise<{
  fileId: string;
  lightOnly: boolean;
  solidBackground: boolean;
  /** The owner's logo for the other kind of background is still in use. */
  otherKept: boolean;
}> {
  const { bytes, sourceId } = await projectPicture(cuso.projectId, fileId);
  if (
    isCmoOwnerBrandFile(driveOwnerOf(sourceId)?.path ?? "") &&
    sourceId.includes(`/${CMO_BRAND_LOGO_FOLDER}/`)
  )
    throw new CmoBrandPictureError("That is already the logo in use.");
  const png = await logoPng(Buffer.from(bytes));
  if (!png)
    throw new CmoBrandPictureError(
      "That picture cannot be used as a logo. Ask for a PNG under 16 megapixels.",
    );
  const drive = await driveOf(cuso);
  const light = await lightOnly(png);
  const { default: sharp } = await import("sharp");
  const { isOpaque } = await sharp(png).stats();
  const { src, srcDark } = CMO_OWNER_LOGO_FILES;
  const [prefix, otherPrefix] = light ? [srcDark, src] : [src, srcDark];
  const saved = await saveOnProject(
    drive,
    {
      folder: CMO_BRAND_LOGO_FOLDER,
      filename: `${prefix}${ownerFileKey(fileId)}.png`,
    },
    png,
    "image/png",
  );
  if (!saved)
    throw new CmoBrandPictureError("The logo could not be saved. Try again.");
  await unlinkAll(
    drive,
    (await cmoOwnerLogoFileIds(cuso.projectId, prefix)).filter(
      (id) => id !== saved,
    ),
  );
  const others = await cmoOwnerLogoFileIds(cuso.projectId, otherPrefix);
  return {
    fileId: saved,
    lightOnly: light,
    solidBackground: isOpaque,
    otherKept: others.length > 0,
  };
}

/** Goes back to the website's logo. False when the owner gave none. */
export async function clearCmoOwnerLogo(cuso: BrandOwner): Promise<boolean> {
  const fileIds = await cmoOwnerLogoFileIds(cuso.projectId);
  if (fileIds.length === 0) return false;
  await unlinkAll(await driveOf(cuso), fileIds);
  return true;
}
