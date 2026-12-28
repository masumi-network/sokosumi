import { FileSourceKind, type Prisma } from "@sokosumi/database";

import { isStudioLogoMime, sniffImageMimeFromBytes } from "@sokosumi/utils";
import { LIMITS } from "@/config/constants";
import { notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { driveRead, isInDataRoom } from "@/lib/drive-blob";
import type { FileActor } from "@/lib/files/actor";
import { loadLiveResources } from "@/services/file-search.service";

export async function requireStudioReferenceFiles(
  input: {
    workspaceId: string;
    actor: FileActor;
    resourceIds: string[];
    brandImage?: boolean;
  },
  tx: Prisma.TransactionClient = prisma,
) {
  if (!input.resourceIds.length) return [];
  const files = await loadLiveResources(input, tx);
  const paths = input.resourceIds.map((id) => {
    const file = files.find((candidate) => candidate.id === id);
    if (
      file?.sourceKind !== FileSourceKind.DRIVE_UPLOAD ||
      !file.mimeType?.startsWith("image/")
    ) {
      throw notFound("A reference image was not found in your Files.");
    }
    if (
      input.brandImage &&
      (!isStudioLogoMime(file.mimeType) || !file.sizeBytes)
    ) {
      throw unprocessableEntity(
        "Choose a non-empty PNG, JPEG, or WebP brand image.",
      );
    }
    if ((file.sizeBytes ?? 0) > LIMITS.IMAGE_STUDIO_MAX_REFERENCE_BYTES) {
      throw unprocessableEntity("A reference image is too large to send.");
    }
    return file.sourceId;
  });
  if (
    input.brandImage &&
    (await Promise.all(paths.map(isInDataRoom))).some(Boolean)
  )
    throw notFound("A reference image was not found in your Files.");
  return paths;
}

/** Check the stored image signature before entering the project write transaction. */
export async function validateBrandImageBytes(pathname: string) {
  const blob = await driveRead(pathname, {
    range: "bytes=0-11",
    abortSignal: AbortSignal.timeout(8000),
  });
  if (!blob) throw notFound("A reference image was not found in your Files.");
  const totalSize = Number(blob.contentRange?.split("/").at(-1) ?? blob.size);
  if (
    blob.access !== "public" ||
    totalSize > LIMITS.IMAGE_STUDIO_MAX_REFERENCE_BYTES
  ) {
    await blob.stream.cancel();
    throw unprocessableEntity("Choose a public Drive image up to 12 MB.");
  }
  const mime = sniffImageMimeFromBytes(
    await new Response(blob.stream).arrayBuffer(),
  );
  if (!mime || !isStudioLogoMime(mime) || mime !== blob.contentType) {
    throw unprocessableEntity("Choose a PNG, JPEG, or WebP brand image.");
  }
}
