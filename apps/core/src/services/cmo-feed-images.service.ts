import prisma from "@/lib/db/prisma";
import { type FeedImage, renderFeedImage } from "@/services/cmo-coded-graphics";
import {
  type CusoDrive,
  saveCusoProjectFile,
} from "@/services/cuso-project-files.service";
import { readAssetBytes } from "@/services/image-studio-assets.service";
import { ownerDrivePathname } from "@/services/image-studio-drive.service";

export async function saveFeedCard(
  drive: CusoDrive,
  name: string,
  card: FeedImage,
) {
  const bytes = await renderFeedImage({ ...card, jpeg: true });
  const pathname = ownerDrivePathname({ ...drive, folder: "CMO", name });
  const mimeType = "image/jpeg";
  const id = await saveCusoProjectFile(
    drive,
    { pathname, filename: name },
    bytes,
    mimeType,
  );
  return id ? { id, pathname, name, size: bytes.length, mimeType } : null;
}

export async function composeFeedPhoto(assetId: string, overlay: FeedImage) {
  const asset = await prisma.projectImageAsset.findUniqueOrThrow({
    where: { id: assetId },
    select: { blobPathname: true, contentType: true },
  });
  const jpeg = asset.contentType !== "image/png";
  const bytes = await renderFeedImage({
    ...overlay,
    photo: await readAssetBytes(asset.blobPathname),
    jpeg,
  });
  return { bytes, contentType: jpeg ? "image/jpeg" : "image/png" };
}
