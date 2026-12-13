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

/** Composite the project artwork over the displayed pixels of the original ad. */
export async function renderStudioPng(
  image: Uint8Array,
  options: {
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
    const [ratioWidth, ratioHeight] = options.placement.split(":").map(Number);
    const scale = Math.floor(
      Math.min(sourceWidth / ratioWidth, sourceHeight / ratioHeight),
    );
    width = scale * ratioWidth;
    height = scale * ratioHeight;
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

  return await source
    .composite([
      {
        input: data,
        left: position.endsWith("right") ? width - inset - info.width : inset,
        top: position.startsWith("bottom")
          ? height - inset - info.height
          : inset,
      },
    ])
    .png()
    .toBuffer();
}
