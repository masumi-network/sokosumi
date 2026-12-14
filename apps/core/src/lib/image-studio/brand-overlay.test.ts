import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  exactStudioPngFrame,
  flattenSurfaceColor,
  renderStudioPng,
} from "./brand-overlay";

describe("branding a Studio export", () => {
  it("trims a provider grid to an exact delivery ratio across split PNG headers", async () => {
    const input = await sharp({
      create: { width: 1856, height: 2304, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(input.subarray(0, 8));
        controller.enqueue(input.subarray(8));
        controller.close();
      },
    });
    const frame = await exactStudioPngFrame(body, "4:5");
    const result = Buffer.from(await new Response(frame).arrayBuffer());
    await expect(sharp(result).metadata()).resolves.toMatchObject({
      width: 1840,
      height: 2300,
    });
  });
  it.each([
    ["top-left", 8, 6],
    ["top-right", 144, 6],
    ["bottom-left", 8, 106],
    ["bottom-right", 144, 106],
  ] as const)("uses the same logo pixels at %s", async (position, x, y) => {
    const image = await sharp({
      create: { width: 160, height: 120, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const logo = await sharp({
      create: { width: 12, height: 12, channels: 4, background: "#aa3311" },
    })
      .png()
      .toBuffer();

    const { data, info } = await sharp(
      await renderStudioPng(image, { logo: { bytes: logo, position } }),
    )
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    expect(info).toMatchObject({ width: 160, height: 120, channels: 3 });
    const offset = (y * info.width + x) * info.channels;
    expect([...data.subarray(offset, offset + 3)]).toEqual([170, 51, 17]);
    const center = (60 * info.width + 80) * info.channels;
    expect([...data.subarray(center, center + 3)]).toEqual([255, 255, 255]);
  });

  it.each(["top", "bottom"] as const)(
    "moves a white logo clear of %s lettering and adds contrast on white",
    async (band) => {
      const source = await sharp({
        create: { width: 200, height: 200, channels: 3, background: "white" },
      })
        .png()
        .toBuffer();
      const logo = await sharp({
        create: { width: 25, height: 25, channels: 4, background: "white" },
      })
        .png()
        .toBuffer();
      const result = await sharp(
        await renderStudioPng(source, {
          headlineBand: band,
          logo: {
            bytes: logo,
            position: band === "top" ? "top-left" : "bottom-left",
          },
        }),
      )
        .removeAlpha()
        .raw()
        .toBuffer();
      const y = band === "top" ? 180 : 19;
      expect(result[(y * 200 + 7) * 3]).toBeLessThan(250);
      expect(result[((199 - y) * 200 + 7) * 3]).toBe(255);
      expect(result[(y * 200 + 15) * 3]).toBe(255);
    },
  );
  it("uses the displayed EXIF orientation when cropping a landscape placement", async () => {
    const source = await sharp({
      create: { width: 121, height: 161, channels: 3, background: "white" },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const rendered = await renderStudioPng(source, { placement: "16:9" });
    await expect(sharp(rendered).metadata()).resolves.toMatchObject({
      width: 160,
      height: 90,
      format: "png",
    });
  });

  it("centers a vertical crop and positions the approved logo inside its new corners", async () => {
    const stripe = Buffer.from(
      '<svg width="20" height="120"><rect width="20" height="120" fill="blue"/></svg>',
    );
    const [source, logo] = await Promise.all([
      sharp({
        create: { width: 160, height: 120, channels: 3, background: "white" },
      })
        .composite([{ input: stripe, left: 0, top: 0 }])
        .png()
        .toBuffer(),
      sharp({
        create: { width: 12, height: 12, channels: 4, background: "#aa3311" },
      })
        .png()
        .toBuffer(),
    ]);
    const { data, info } = await sharp(
      await renderStudioPng(source, {
        placement: "9:16",
        logo: { bytes: logo, position: "bottom-right" },
      }),
    )
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 63, height: 112, channels: 3 });
    expect([...data.subarray(0, 3)]).toEqual([255, 255, 255]);
    const logoPixel = (90 * info.width + 53) * info.channels;
    expect([...data.subarray(logoPixel, logoPixel + 3)]).toEqual([170, 51, 17]);
  });
});

describe("flattenSurfaceColor", () => {
  const transparentMark = (fill: string) =>
    sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect x="10" y="5" width="20" height="10" fill="${fill}"/></svg>`,
      ),
    )
      .png()
      .toBuffer();

  it("picks a dark surface for a transparent white logo and white for a dark logo", async () => {
    expect(await flattenSurfaceColor(await transparentMark("#ffffff"))).toBe(
      "#111111",
    );
    expect(await flattenSurfaceColor(await transparentMark("#111111"))).toBe(
      "#ffffff",
    );
  });

  it("keeps white for opaque images and fully transparent images", async () => {
    const opaqueWhite = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const empty = await sharp({
      create: { width: 16, height: 16, channels: 4, background: "#0000" },
    })
      .png()
      .toBuffer();
    expect(await flattenSurfaceColor(opaqueWhite)).toBe("#ffffff");
    expect(await flattenSurfaceColor(empty)).toBe("#ffffff");
  });
});
