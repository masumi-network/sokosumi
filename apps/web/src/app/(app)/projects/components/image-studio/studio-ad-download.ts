import { StudioLogoPosition } from "@sokosumi/core-client";
import {
  backdropHeadlineBand,
  renderStudioHeadline,
  type StudioHeadlineLook,
} from "./studio-ad-headline";
import { usesExactFontOverlay } from "./studio-lettering";
import {
  assetContentUrl,
  assetFileExtension,
  isVideoAsset,
  type StudioAdRenderOptions,
  type StudioAsset,
  type StudioJob,
} from "./types";

export const MAX_ARCHIVE_IMAGES = 12;
export const MAX_ARCHIVE_MIB = 96;
export const MAX_ARCHIVE_BYTES = MAX_ARCHIVE_MIB * 1024 * 1024;

export async function fetchStudioAd(
  asset: Pick<StudioAsset, "id" | "projectId">,
  options?: StudioAdRenderOptions,
  signal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(30_000);
  const response = await fetch(assetContentUrl(asset, options), {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`Studio image returned ${response.status}`);
  if (
    (options?.logo || options?.placement) &&
    response.headers.get("content-type") !== "image/png"
  ) {
    throw new Error("Studio image returned an unexpected format");
  }
  return response;
}

export async function fetchStudioHeadlineSource(
  asset: Pick<StudioAsset, "id" | "projectId">,
  options: StudioAdRenderOptions,
  signal?: AbortSignal,
) {
  const { logo, ...rest } = options;
  const source = await (
    await fetchStudioAd(
      asset,
      { ...rest, download: logo ? false : rest.download },
      signal,
    )
  ).blob();
  if (!logo) return { source, logo };
  const band = await backdropHeadlineBand(source);
  const position = logo.endsWith("right")
    ? band === "top"
      ? StudioLogoPosition.BOTTOM_RIGHT
      : StudioLogoPosition.TOP_RIGHT
    : band === "top"
      ? StudioLogoPosition.BOTTOM_LEFT
      : StudioLogoPosition.TOP_LEFT;
  const branded = await fetchStudioAd(
    asset,
    { ...rest, logo: position },
    signal,
  );
  return { source: await branded.blob(), logo: position };
}

export function saveStudioDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // Allow the browser to begin saving before releasing the blob.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function createStudioAdArchive(
  assets: StudioAsset[],
  logo?: StudioLogoPosition,
  headlines?: Readonly<Record<string, string>>,
  jobs: readonly StudioJob[] = [],
  looks?: Readonly<Record<string, StudioHeadlineLook>>,
): Promise<ArrayBuffer> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  let bytes = 0;

  // Fetch one image at a time to limit simultaneous reads of private files.
  for (const [index, asset] of assets.entries()) {
    const headline =
      !isVideoAsset(asset) && usesExactFontOverlay(asset, jobs)
        ? headlines?.[asset.id]
        : undefined;
    const options = { logo, download: true };
    let image: Blob;
    if (headline) {
      const frame = await fetchStudioHeadlineSource(asset, options);
      image = await renderStudioHeadline(
        frame.source,
        headline,
        frame.logo,
        looks?.[asset.projectId],
      );
    } else {
      image = await (await fetchStudioAd(asset, options)).blob();
    }
    bytes += image.size;
    if (bytes > MAX_ARCHIVE_BYTES) throw new Error("Studio archive too large");

    const suffix =
      (logo ? "-branded" : "") +
      (headline ? "-headline" : "") +
      (logo || headline ? ".png" : `.${assetFileExtension(asset)}`);
    zip.file(
      `ad-${index + 1}-${asset.width}x${asset.height}${suffix}`,
      await image.arrayBuffer(),
    );
  }

  return zip.generateAsync({ type: "arraybuffer", streamFiles: true });
}
