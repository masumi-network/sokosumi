import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  composeStudioProductCutout,
  isFlatStudioCutout,
  validateStudioProductCutout,
} from "./product-cutout";

const rect = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();

async function packshot(padding: number) {
  return sharp(await rect(64, 80, "#b01d22"))
    .extend({
      top: padding,
      bottom: padding,
      left: padding,
      right: padding,
      background: "#0000",
    })
    .png()
    .toBuffer();
}

describe("product cutout", () => {
  it("rejects opaque photos, pinholes, a transparent interior and an empty frame", async () => {
    const opaque = await rect(64, 64, "#eef");
    for (const [size, offset] of [
      [1, 0],
      [32, 16],
    ]) {
      const hole = await sharp(opaque)
        .composite([
          {
            input: await rect(size, size, "#fff"),
            blend: "dest-out",
            left: offset,
            top: offset,
          },
        ])
        .png()
        .toBuffer();
      await expect(validateStudioProductCutout(hole)).rejects.toThrow(
        "transparent background",
      );
    }
    await expect(validateStudioProductCutout(opaque)).rejects.toThrow();
    await expect(
      validateStudioProductCutout(await rect(64, 64, "#0000")),
    ).rejects.toThrow();
    await expect(
      validateStudioProductCutout(await packshot(4)),
    ).resolves.toBeUndefined();
  });

  it("fits identical visible bounds regardless of padding and keeps the original size on a large canvas", async () => {
    const bg = await rect(200, 200, "#fff");
    const render = async (padding: number) =>
      (await composeStudioProductCutout(bg, await packshot(padding), "png"))
        .bytes;
    const compact = await render(4);
    expect(await render(120)).toEqual(compact);
    const crop = await sharp(compact)
      .extract({ left: 68, top: 92, width: 64, height: 80 })
      .raw()
      .toBuffer();
    expect(crop).toEqual(
      await sharp(await rect(64, 80, "#b01d22"))
        .raw()
        .toBuffer(),
    );
  });

  it("distinguishes flat opaque fills from continuous material shading", async () => {
    expect(await isFlatStudioCutout(await packshot(4))).toBe(true);
    const pixels = Buffer.alloc(64 * 64 * 4);
    for (let i = 0; i < 64 * 64; i++) {
      pixels[i * 4] = i % 64;
      pixels[i * 4 + 3] = 255;
    }
    const ramp = await sharp(pixels, {
      raw: { width: 64, height: 64, channels: 4 },
    })
      .png()
      .toBuffer();
    expect(await isFlatStudioCutout(ramp)).toBe(false);
  });

  it("keeps a small grounded packshot centered without enlarging its native pixels", async () => {
    const { bytes } = await composeStudioProductCutout(
      await rect(400, 400, "#fff"),
      await packshot(4),
      "png",
      { grounded: true },
    );
    const crop = await sharp(bytes)
      .extract({ left: 168, top: 180, width: 64, height: 80 })
      .raw()
      .toBuffer();
    expect(crop).toEqual(
      await sharp(await rect(64, 80, "#b01d22"))
        .raw()
        .toBuffer(),
    );
  });

  it("adds a soft contact shadow only beneath a grounded placement", async () => {
    const bg = await rect(100, 100, "#fff");
    const cutout = await packshot(30);
    async function sample(grounded: boolean) {
      const { bytes } = await composeStudioProductCutout(bg, cutout, "png", {
        maxWidth: 0.4,
        maxHeight: 0.5,
        centerX: 0.3,
        baseline: 0.7,
        grounded,
      });
      const { data, info } = await sharp(bytes)
        .raw()
        .toBuffer({ resolveWithObject: true });
      return (x: number, y: number) =>
        data[(y * info.width + x) * info.channels];
    }
    const floating = await sample(false),
      grounded = await sample(true);
    expect(floating(30, 70)).toBe(255);
    expect(grounded(30, 70)).toBeLessThan(250);
    expect(grounded(30, 69)).toBe(176);
    expect(grounded(30, 82)).toBe(255);
    expect(grounded(85, 70)).toBe(255);
  });
});
