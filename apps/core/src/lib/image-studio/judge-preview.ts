import sharp from "sharp";

export async function judgePreview(input: Uint8Array | string) {
  return await sharp(input, { limitInputPixels: 16_000_000 })
    .rotate()
    .resize(880, 880, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "white" })
    .jpeg({ quality: 82 })
    .toBuffer();
}
export async function judgeReferenceSheet(refs: (Uint8Array | string)[]) {
  if (!refs.length) return undefined;
  const panels = await Promise.all(
    refs.map(async (ref, i) => ({
      input: await sharp(ref, { limitInputPixels: 12_000_000 })
        .rotate()
        .resize(480, 480, { fit: "contain", background: "white" })
        .flatten({ background: "white" })
        .png()
        .toBuffer(),
      top: 0,
      left: i * 480,
    })),
  );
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
