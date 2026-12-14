import { unprocessableEntity } from "@/helpers/error";

const MAX_CUTOUT_PIXELS = 12_000_000;
const MAX_BACKDROP_PIXELS = 20_000_000;

async function visibleBounds(bytes: Uint8Array) {
  const { default: sharp } = await import("sharp");
  const source = sharp(bytes, { limitInputPixels: MAX_CUTOUT_PIXELS });
  const { format, hasAlpha, pages } = await source.metadata();
  if (format !== "png" || !hasAlpha || (pages ?? 1) !== 1) return null;
  const {
    data,
    info: { width, height },
  } = await source
    .autoOrient()
    .extractChannel("alpha")
    .raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  let clear = 0;
  let clearEdge = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[y * width + x] <= 8) {
        clear++;
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1)
          clearEdge++;
      } else {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  }
  if (
    right < left ||
    clear < Math.max(4, width * height * 0.01) ||
    clearEdge < (2 * width + 2 * height - 4) * 0.15
  )
    return null;
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

async function requireVisibleBounds(bytes: Uint8Array) {
  const bounds = await visibleBounds(bytes).catch(() => null);
  if (!bounds)
    throw unprocessableEntity(
      "Choose a still PNG with a transparent background for the original product photo.",
    );
  return bounds;
}

export async function validateStudioProductCutout(
  bytes: Uint8Array,
): Promise<void> {
  await requireVisibleBounds(bytes);
}

/** A few exact solid fills signal graphic artwork that needs an illustrated setting. */
export async function isFlatStudioCutout(bytes: Uint8Array) {
  const { default: sharp } = await import("sharp");
  const sample = await sharp(bytes, { limitInputPixels: MAX_CUTOUT_PIXELS })
    .resize(80, 80, {
      fit: "inside",
      kernel: "nearest",
      withoutEnlargement: true,
    })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer();
  const colors = new Set<number>();
  let opaque = 0;
  for (let i = 0; i < sample.length; i += 4) {
    if (sample[i + 3] !== 255) continue;
    opaque++;
    colors.add((sample[i]! << 16) | (sample[i + 1]! << 8) | sample[i + 2]!);
    if (colors.size > 12) return false;
  }
  return opaque >= 32;
}

interface ProductPlacement {
  /** Fractions of the upright backdrop. The product stays inside the canvas. */
  maxWidth?: number;
  maxHeight?: number;
  centerX?: number;
  baseline?: number;
  grounded?: boolean;
}

/** Place the uploaded pixels over the generated setting before publishing the ad. */
export async function composeStudioProductCutout(
  backdrop: Uint8Array,
  cutout: Uint8Array,
  outputFormat: string,
  placement: ProductPlacement = {},
) {
  const { default: sharp } = await import("sharp");
  const background = sharp(backdrop, { limitInputPixels: MAX_BACKDROP_PIXELS });
  const { autoOrient, pages } = await background.metadata();
  if (
    !autoOrient ||
    (pages ?? 1) > 1 ||
    autoOrient.width < 16 ||
    autoOrient.height < 16
  ) {
    throw new Error("Expected a still image with a readable backdrop");
  }
  const { width, height } = autoOrient;
  const fraction = (value: number | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(value)
      ? Math.min(1, Math.max(0, value))
      : fallback;
  const bounds = await requireVisibleBounds(cutout);
  const product = await sharp(cutout, { limitInputPixels: MAX_CUTOUT_PIXELS })
    .autoOrient()
    .extract(bounds)
    .resize({
      width: Math.max(
        1,
        Math.floor(width * fraction(placement.maxWidth, 0.56)),
      ),
      height: Math.max(
        1,
        Math.floor(height * fraction(placement.maxHeight, 0.55)),
      ),
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .toBuffer({ resolveWithObject: true });
  const w = product.info.width;
  const h = product.info.height;
  const left = Math.max(
    0,
    Math.min(
      width - w,
      Math.floor(width * fraction(placement.centerX, 0.5) - w / 2),
    ),
  );
  // Keep a small, unscaled packshot near the optical center of its setting.
  const baseline = placement.grounded
    ? Math.min(0.86, 0.55 + h / (2 * height))
    : 0.86;
  const top = Math.max(
    0,
    Math.min(
      height - h,
      Math.floor(height * fraction(placement.baseline, baseline)) - h,
    ),
  );
  const layers: import("sharp").OverlayOptions[] = [];
  if (placement.grounded) {
    const cx = left + w / 2;
    const cy = top + h - 1;
    const shadow = Buffer.from(
      `<svg width="${width}" height="${height}"><defs><radialGradient id="s"><stop stop-color="#161317" stop-opacity=".44"/><stop offset=".55" stop-color="#211c20" stop-opacity=".22"/><stop offset="1" stop-opacity="0"/></radialGradient></defs><ellipse cx="${cx}" cy="${cy}" rx="${w * 0.57}" ry="${Math.max(2, Math.min(w * 0.08, h * 0.07))}" fill="url(#s)"/></svg>`,
    );
    layers.push({ input: shadow, left: 0, top: 0 });
  }
  layers.push({ input: product.data, left, top });
  const composed = background.autoOrient().composite(layers);
  const format =
    outputFormat === "jpeg" || outputFormat === "webp" ? outputFormat : "png";
  return {
    bytes: await composed.toFormat(format).toBuffer(),
    contentType: `image/${format}`,
  };
}
