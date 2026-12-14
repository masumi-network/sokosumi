import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { fitVideoPicture, keepVideoPicture } from "./talking-video";
import { VIDEO_LAYOUTS } from "./video-layout";

/** A portrait picture: a red top half over a blue bottom half. */
async function portrait(): Promise<Uint8Array> {
  return await sharp({
    create: { width: 900, height: 1600, channels: 3, background: "#0000ff" },
  })
    .composite([
      {
        input: {
          create: {
            width: 900,
            height: 800,
            channels: 3,
            background: "#ff0000",
          },
        },
        top: 0,
        left: 0,
      },
    ])
    .jpeg()
    .toBuffer();
}

async function pixel(bytes: Uint8Array, x: number, y: number) {
  const { data, info } = await sharp(bytes)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return {
    r: data[at]!,
    b: data[at + 2]!,
    width: info.width,
    height: info.height,
  };
}

describe("fitVideoPicture", () => {
  it("fills each shape's frame", async () => {
    const source = await portrait();
    for (const [shape, width, height] of [
      ["9:16", 1080, 1920],
      ["4:5", 1080, 1350],
      ["1:1", 1080, 1080],
      ["16:9", 1920, 1080],
    ] as const) {
      const { width: w, height: h } = await sharp(
        (await fitVideoPicture(source, shape)).bytes,
      ).metadata();
      expect([w, h]).toEqual([width, height]);
    }
  });

  it("shows a portrait whole in a widescreen frame instead of cutting its top off", async () => {
    const { bytes: fitted } = await fitVideoPicture(await portrait(), "16:9");
    // The picture's red top is still in the frame's top row, in the middle.
    const top = await pixel(fitted, 960, 4);
    expect(top.r).toBeGreaterThan(200);
    expect(top.b).toBeLessThan(60);
    const bottom = await pixel(fitted, 960, 1075);
    expect(bottom.b).toBeGreaterThan(200);
  });

  it("keeps a picture's own shape when it is stored", async () => {
    const kept = await sharp(
      await keepVideoPicture(await portrait()),
    ).metadata();
    expect([kept.width, kept.height]).toEqual([900, 1600]);
  });

  it("keeps portrait proof between the opening title and captions throughout the pan", async () => {
    const source = await sharp(await portrait())
      .resize(960, 1332, { fit: "fill" })
      .toBuffer();
    const { bytes: fitted } = await fitVideoPicture(source, "9:16");
    const { data, info } = await sharp(fitted)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { frame, safe, picturePan, text } = VIDEO_LAYOUTS["9:16"];
    const rows = Array.from({ length: info.height }, (_, y) => y).filter(
      (y) => {
        const point = (y * info.width + 510) * info.channels;
        return Math.max(data[point]!, data[point + 2]!) > 200;
      },
    );
    const scale = picturePan.height / frame.height;
    expect(rows.length).toBeGreaterThan(350);
    expect(
      rows[0]! * scale - (picturePan.height - frame.height),
    ).toBeGreaterThan(safe.top + 2 * text.hook + 60);
    expect(rows.at(-1)! * scale).toBeLessThan(
      safe.bottom - 2 * text.caption - 40,
    );
    expect(
      (
        await pixel(
          (
            await fitVideoPicture(await portrait(), "9:16")
          ).bytes,
          40,
          10,
        )
      ).r,
    ).toBeGreaterThan(220);
  });

  it("scrolls tall voiceover proof inside the title and caption bands", async () => {
    const source = await sharp(await portrait())
      .resize(960, 1332, { fit: "fill" })
      .toBuffer();
    const { safe, text } = VIDEO_LAYOUTS["9:16"];
    for (const opening of [true, false]) {
      const { bytes, viewport } = await fitVideoPicture(source, "9:16", {
        opening,
      });
      const { height, width } = await sharp(bytes).metadata();
      expect(viewport!.top).toBeGreaterThanOrEqual(
        safe.top + (opening ? 2 * text.hook : 0),
      );
      expect(viewport!.top + viewport!.height).toBeLessThan(
        safe.bottom - 2 * text.caption,
      );
      expect(width).toBeLessThanOrEqual(safe.right - safe.left);
      expect(height).toBeGreaterThan(viewport!.height);
      expect(height).toBeLessThanOrEqual(1.5 * viewport!.height);
    }
  });

  it("keeps both edges of a wide product shot away from the vertical feed controls", async () => {
    const source = await sharp({
      create: { width: 1600, height: 900, channels: 3, background: "#222222" },
    })
      .composite(
        ["#ff0000", "#0000ff"].map((background, index) => ({
          input: {
            create: {
              width: 120,
              height: 900,
              channels: 3 as const,
              background,
            },
          },
          left: index * 1480,
          top: 0,
        })),
      )
      .jpeg()
      .toBuffer();
    const { bytes: fitted } = await fitVideoPicture(source, "9:16");
    expect((await pixel(fitted, 180, 750)).r).toBeGreaterThan(225);
    expect((await pixel(fitted, 840, 750)).b).toBeGreaterThan(225);
  });
});
