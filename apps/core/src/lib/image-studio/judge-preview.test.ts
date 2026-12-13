import sharp from "sharp";
import { expect, it } from "vitest";
import { judgePreview, judgeReferenceSheet } from "./judge-preview";

async function compressedImage(width: number, height: number) {
  return await sharp({
    create: { width, height, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
}

it("fits a 12.19 MP phone photo and a 24 MP camera photo on one QA sheet", async () => {
  const sheet = await judgeReferenceSheet([
    await compressedImage(4032, 3024),
    await compressedImage(6000, 4000),
  ]);
  expect(await sharp(sheet).metadata()).toMatchObject({
    width: 960,
    height: 480,
  });
});

it("previews the full 20 MP allowed for brand overlays", async () => {
  const preview = await judgePreview(await compressedImage(5000, 4000));
  expect(await sharp(preview).metadata()).toMatchObject({
    width: 880,
    height: 704,
  });
});

it("bounds decoded QA images even when the PNG compresses to a few kilobytes", async () => {
  await expect(judgePreview(await compressedImage(5001, 4000))).rejects.toThrow(
    /pixel limit/,
  );
  await expect(
    judgeReferenceSheet([await compressedImage(10001, 5000)]),
  ).rejects.toThrow(/pixel limit/);
});
