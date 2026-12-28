import {
  readImageDimensionsFromBytes,
  studioHeadlineRect,
} from "@sokosumi/utils";
import type {
  StudioAdPlacementRatio,
  StudioLogoPosition,
} from "@/schemas/project-image-studio.schema";

export const MAX_IMAGE_PIXELS = 20_000_000;
const MAX_LOGO_PIXELS = 4_000_000;
const LIGHT_LOGO_LUMA = 180;

/**
 * Contrasting opaque background for flattening a transparent image before
 * sending it to a vision or image model: dark charcoal for light/white logos
 * (which would vanish on white), white for dark or mid-tone artwork.
 */
export async function flattenSurfaceColor(
  bytes: Uint8Array,
): Promise<"#111111" | "#ffffff"> {
  const { default: sharp } = await import("sharp");
  try {
    const { hasAlpha } = await sharp(bytes, {
      limitInputPixels: MAX_IMAGE_PIXELS,
    }).metadata();
    if (!hasAlpha) return "#ffffff";
    const { data, info } = await sharp(bytes, {
      limitInputPixels: MAX_IMAGE_PIXELS,
    })
      .resize(64, 64, { fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let visible = 0;
    let transparent = 0;
    let lumaSum = 0;
    for (let at = 0; at < data.length; at += info.channels) {
      const alpha = data[at + 3] ?? 255;
      if (alpha < 250) transparent += 1;
      if (alpha < 32) continue;
      visible += 1;
      lumaSum +=
        0.2126 * (data[at] ?? 0) +
        0.7152 * (data[at + 1] ?? 0) +
        0.0722 * (data[at + 2] ?? 0);
    }
    return transparent > 0 &&
      visible > 0 &&
      lumaSum / visible >= LIGHT_LOGO_LUMA
      ? "#111111"
      : "#ffffff";
  } catch {
    return "#ffffff";
  }
}

function placementFrame(width: number, height: number, placement: string) {
  const [rw, rh] = placement.split(":").map(Number);
  const scale = Math.floor(Math.min(width / rw, height / rh));
  return { width: scale * rw, height: scale * rh };
}

/** Trim provider grid rounding without resizing type or inventing margin pixels. */
export async function exactStudioPngFrame(
  body: ReadableStream<Uint8Array>,
  placement: string,
) {
  const [prefix, source] = body.tee();
  const reader = prefix.getReader();
  const header = new Uint8Array(24);
  let length = 0;
  try {
    while (length < header.length) {
      const { value, done } = await reader.read();
      if (done) break;
      const bytes = value.subarray(0, header.length - length);
      header.set(bytes, length);
      length += bytes.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const size = readImageDimensionsFromBytes(header);
  if (!size || header[0] !== 0x89) return source;
  const frame = placementFrame(size.width, size.height, placement);
  if (
    !(frame.width >= 16 && frame.height >= 16) ||
    (frame.width === size.width && frame.height === size.height) ||
    size.width - frame.width > 64 ||
    size.height - frame.height > 64 ||
    size.width * size.height > MAX_IMAGE_PIXELS
  )
    return source;
  const { Duplex } = await import("node:stream");
  const { default: sharp } = await import("sharp");
  const crop = sharp({ limitInputPixels: MAX_IMAGE_PIXELS })
    .extract({
      ...frame,
      left: Math.floor((size.width - frame.width) / 2),
      top: Math.floor((size.height - frame.height) / 2),
    })
    .png();
  // Node and the DOM declare different BYOB reader overloads for the same Web Stream.
  const { readable, writable } = Duplex.toWeb(crop);
  const output = readable.getReader();
  return source.pipeThrough({
    writable,
    readable: new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await output.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => output.cancel(reason),
    }),
  });
}

/** Composite the project artwork over the displayed pixels of the original ad. */
export async function renderStudioPng(
  image: Uint8Array,
  options: {
    headlineBand?: "top" | "bottom";
    placement?: StudioAdPlacementRatio;
    logo?: { bytes: Uint8Array; position: StudioLogoPosition };
  },
): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const source = sharp(image, { limitInputPixels: MAX_IMAGE_PIXELS });
  const { autoOrient, pages } = await source.metadata();
  const { width: sourceWidth = 0, height: sourceHeight = 0 } = autoOrient ?? {};
  let width = sourceWidth;
  let height = sourceHeight;
  if (options.placement) {
    ({ width, height } = placementFrame(
      sourceWidth,
      sourceHeight,
      options.placement,
    ));
  }
  if (width < 16 || height < 16 || (pages ?? 1) > 1) {
    throw new Error("Expected a still image with a readable frame");
  }
  source.autoOrient();
  if (width !== sourceWidth || height !== sourceHeight) {
    source.extract({
      left: Math.floor((sourceWidth - width) / 2),
      top: Math.floor((sourceHeight - height) / 2),
      width,
      height,
    });
  }
  if (!options.logo) return source.png().toBuffer();

  const { bytes, position } = options.logo;
  const inset = Math.max(1, Math.round(Math.min(width, height) * 0.04));
  const { data, info } = await sharp(bytes, {
    limitInputPixels: MAX_LOGO_PIXELS,
  })
    .autoOrient()
    .resize({
      width: Math.min(width - 2 * inset, Math.round(width * 0.22)),
      height: Math.min(height - 2 * inset, Math.round(height * 0.15)),
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .toBuffer({ resolveWithObject: true });

  const left = position.endsWith("right") ? width - inset - info.width : inset;
  const bottom = options.headlineBand
    ? options.headlineBand === "top"
    : position.startsWith("bottom");
  const verticalInset = Math.max(
    inset,
    studioHeadlineRect(width, height, "top").y,
  );
  const top = bottom ? height - verticalInset - info.height : verticalInset;
  const base = await source.png().toBuffer();
  const destination = await sharp(base)
    .extract({ left, top, width: info.width, height: info.height })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer();
  const mark = await sharp(data)
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer();
  let foreground = 0;
  let background = 0;
  let weight = 0;
  function luma(rgb: Buffer, at: number) {
    return 0.2126 * rgb[at]! + 0.7152 * rgb[at + 1]! + 0.0722 * rgb[at + 2]!;
  }
  for (let i = 0; i < info.width * info.height; i++) {
    const alpha = mark[i * 4 + 3]! / 255;
    weight += alpha;
    foreground += alpha * luma(mark, i * 4);
    background += alpha * luma(destination, i * 3);
  }
  const overlays = [];
  if (weight && Math.abs(foreground - background) / weight < 85) {
    const radius = Math.max(
      1,
      Math.min(inset, Math.round(Math.min(info.width, info.height) * 0.12)),
    );
    const glow = await sharp(data)
      .ensureAlpha()
      .extractChannel("alpha")
      .extend({
        top: radius,
        bottom: radius,
        left: radius,
        right: radius,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .blur(Math.max(0.5, radius / 2))
      .raw()
      .toBuffer();
    const backing = await sharp({
      create: {
        width: info.width + 2 * radius,
        height: info.height + 2 * radius,
        channels: 3,
        background: foreground / weight > 140 ? "#161616" : "#ffffff",
      },
    })
      .joinChannel(glow, {
        raw: {
          width: info.width + 2 * radius,
          height: info.height + 2 * radius,
          channels: 1,
        },
      })
      .png()
      .toBuffer();
    overlays.push({ input: backing, left: left - radius, top: top - radius });
  }
  overlays.push({ input: data, left, top });
  return sharp(base).composite(overlays).png().toBuffer();
}
