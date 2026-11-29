import type { DriveFile } from "@sokosumi/core-client";
import {
  type SocialPostMediaRef,
  socialPostMediaKindForMime,
  socialPostMimeForFileName,
} from "@sokosumi/utils";

interface SocialPostMediaSource {
  name: string;
  size: number;
  pathname: string;
  fileUrl: string;
}

/**
 * Builds a media ref from an uploaded or picked Drive file, or null when the
 * file name maps to no media type X accepts.
 */
export function buildSocialPostMediaRef(
  source: SocialPostMediaSource,
): SocialPostMediaRef | null {
  const mimeType = socialPostMimeForFileName(source.name);
  if (!mimeType) return null;
  const kind = socialPostMediaKindForMime(mimeType);
  if (!kind) return null;
  return {
    pathname: source.pathname,
    fileUrl: source.fileUrl,
    name: source.name,
    size: source.size,
    mimeType,
    kind,
  };
}

export function socialPostMediaRefFromDriveFile(
  file: DriveFile,
): SocialPostMediaRef | null {
  return buildSocialPostMediaRef(file);
}

/** Order-sensitive comparison of two attachment lists by pathname. */
export function sameSocialPostMedia(
  a: readonly SocialPostMediaRef[],
  b: readonly SocialPostMediaRef[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((ref, index) => ref.pathname === b[index]?.pathname);
}

/** True when the same Drive file is already attached. */
export function hasSocialPostMedia(
  media: readonly SocialPostMediaRef[],
  pathname: string,
): boolean {
  return media.some((ref) => ref.pathname === pathname);
}
