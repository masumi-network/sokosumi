import { LIMITS } from "@/config/constants";

export async function rasterizeStudioSvg(source: Uint8Array) {
  const { default: sharp } = await import("sharp");
  const png = await sharp(source, { limitInputPixels: 16_000_000 })
    .timeout({ seconds: 10 })
    .png()
    .toBuffer();
  if (png.length > LIMITS.IMAGE_STUDIO_MAX_ASSET_BYTES)
    throw new Error("PNG exceeds the asset limit");
  return png;
}
