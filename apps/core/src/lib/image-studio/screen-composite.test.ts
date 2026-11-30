import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { placeScreen } from "./screen-composite";

const solid = (width: number, height: number, colour: string) =>
  sharp({ create: { width, height, channels: 3, background: colour } })
    .png()
    .toBuffer();

async function pixel(bytes: Buffer, x: number, y: number) {
  const { data, info } = await sharp(bytes)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return [data[at], data[at + 1], data[at + 2]];
}

describe("placeScreen", () => {
  it.each([1350, 1920])(
    "keeps complete phone artwork including shadow inside SCREEN_PANEL on a %ipx canvas",
    async (height) => {
      const placed = await placeScreen(
        await solid(1080, height, "#ffffff"),
        await solid(390, 844, "#00ff00"),
      );
      const firstOutside = Math.ceil(height * 0.76);
      expect(await pixel(placed, 540, firstOutside)).toEqual([255, 255, 255]);
      expect(await pixel(placed, 540, firstOutside + 1)).toEqual([
        255, 255, 255,
      ]);
    },
  );

  it("puts the real screenshot on the panel and leaves the rest of the picture alone", async () => {
    const picture = await solid(1000, 1250, "#ff0000");
    const placed = await placeScreen(
      picture,
      await solid(1440, 900, "#0000ff"),
    );
    expect(await sharp(placed).metadata()).toMatchObject({
      width: 1000,
      height: 1250,
    });
    // The panel's middle is the screenshot's own colour.
    expect(await pixel(placed, 500, Math.round(1250 * 0.58))).toEqual([
      0, 0, 255,
    ]);
    // The frame covers the whole panel: a browser window the model drew
    // there (it did once) never shows beside Core's.
    expect(await pixel(placed, 110, 940)).toEqual([243, 243, 243]);
    // Above the panel (the headline) and the logo corner stay as made.
    expect(await pixel(placed, 500, 100)).toEqual([255, 0, 0]);
    expect(await pixel(placed, 950, 1200)).toEqual([255, 0, 0]);
  });

  it("stands a phone capture inside SCREEN_PANEL, clear of the headline and logo corners on 4:5 and 9:16", async () => {
    // A 1080-wide phone capture: its first screen is 2337 high; below is black.
    const page = await sharp({
      create: { width: 1080, height: 5000, channels: 3, background: "#00ff00" },
    })
      .composite([
        { input: await solid(1080, 2600, "#000000"), left: 0, top: 2400 },
      ])
      .png()
      .toBuffer();

    for (const [width, height] of [
      [1080, 1350],
      [1080, 1920],
    ] as const) {
      const picture = await solid(width, height, "#ffffff");
      const placed = await placeScreen(picture, page);
      // Center of the panel holds the green phone screen.
      expect(
        await pixel(placed, Math.round(width * 0.5), Math.round(height * 0.52)),
      ).toEqual([0, 255, 0]);
      // Top-quarter headline zone stays untouched above SCREEN_PANEL.top (0.30).
      expect(
        await pixel(placed, Math.round(width * 0.5), Math.round(height * 0.25)),
      ).toEqual([255, 255, 255]);
      // Below SCREEN_PANEL.bottom (0.76) and both bottom logo corners (0.81..0.96,
      // 0.04..0.26 and 0.74..0.96) stay completely clear on every aspect ratio.
      expect(
        await pixel(placed, Math.round(width * 0.5), Math.round(height * 0.8)),
      ).toEqual([255, 255, 255]);
      expect(
        await pixel(
          placed,
          Math.round(width * 0.15),
          Math.round(height * 0.88),
        ),
      ).toEqual([255, 255, 255]);
      expect(
        await pixel(
          placed,
          Math.round(width * 0.82),
          Math.round(height * 0.88),
        ),
      ).toEqual([255, 255, 255]);
      // Beside the phone stays untouched as well.
      expect(
        await pixel(placed, Math.round(width * 0.15), Math.round(height * 0.6)),
      ).toEqual([255, 255, 255]);
    }
  });
});
