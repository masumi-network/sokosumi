import sharp from "sharp";
import { MAX_IMAGE_PIXELS } from "./brand-overlay";

const MAX_REFERENCE_PIXELS = 50_000_000;

export async function judgePreview(input: Uint8Array | string) {
  return await sharp(input, { limitInputPixels: MAX_IMAGE_PIXELS })
    .rotate()
    .resize(880, 880, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "white" })
    .jpeg({ quality: 82 })
    .toBuffer();
}

export async function judgeReferenceSheet(refs: (Uint8Array | string)[]) {
  if (!refs.length) return undefined;
  // Only the small panels should overlap in memory, even for camera originals.
  const panels = [];
  for (const [i, ref] of refs.entries()) {
    panels.push({
      input: await sharp(ref, { limitInputPixels: MAX_REFERENCE_PIXELS })
        .rotate()
        .resize(480, 480, { fit: "contain", background: "white" })
        .flatten({ background: "white" })
        .png()
        .toBuffer(),
      top: 0,
      left: i * 480,
    });
  }
  return await sharp({
    create: {
      width: 480 * refs.length,
      height: 480,
      channels: 3,
      background: "white",
    },
  })
    .composite(panels)
    .jpeg()
    .toBuffer();
}
