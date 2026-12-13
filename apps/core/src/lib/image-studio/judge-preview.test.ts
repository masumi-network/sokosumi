import sharp from "sharp";
import { expect, it } from "vitest";
import { judgePreview, judgeReferenceSheet } from "./judge-preview";

async function compressedImage(height: number) {
  return await sharp({
    create: { width: 4001, height, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
}

it("bounds decoded QA images even when the PNG compresses to a few kilobytes", async () => {
  await expect(judgePreview(await compressedImage(4000))).rejects.toThrow(
    /pixel limit/,
  );
  await expect(
    judgeReferenceSheet([await compressedImage(3000)]),
  ).rejects.toThrow(/pixel limit/);
});
