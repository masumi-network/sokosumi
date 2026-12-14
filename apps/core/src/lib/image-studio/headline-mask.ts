import {
  chooseStudioHeadlineBand,
  type StudioHeadlineBand,
  studioHeadlineRect,
} from "@sokosumi/utils";
/**
 * Headline-area mask for fal-ai/ideogram/v3/edit.
 *
 * Official Ideogram edit (and therefore fal's wrapper) treats black as the
 * region to change and white as the region to keep — the opposite of the usual
 * inpaint convention. The mask must be the exact width and height of
 * `image_url`.
 *
 * https://developer.ideogram.ai/v1/api-reference/legacy-endpoints/edit-v3
 * https://fal.ai/models/fal-ai/ideogram/v3/edit/api
 */

/** Black pixels are the area Ideogram will letter. */
export const IDEOGRAM_MASK_EDIT = 0;
/** White pixels are copied through from the Gemini scene. */
export const IDEOGRAM_MASK_KEEP = 255;

export interface HeadlineMask {
  bytes: Uint8Array;
  width: number;
  height: number;
  band: StudioHeadlineBand;
  /** Inclusive start row of the black (edit) band. */
  y0: number;
  /** Exclusive end row of the black (edit) band. */
  y1: number;
}

/**
 * Pick the emptier horizontal band so lettering lands in leftover space.
 *
 * Variance of luma is the emptiness score: a flat sky or empty dark field is
 * low, a busy product shot is high. When the two bands are close, the top
 * wins — that is the space the textless Gemini brief is asked to leave, and
 * the fallback overlay uses it too.
 */
export async function chooseHeadlineBand(
  source: Uint8Array,
): Promise<StudioHeadlineBand> {
  const { default: sharp } = await import("sharp");
  const { data, info } = await sharp(source)
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  // Prefer top unless the bottom is clearly emptier. An absolute margin
  // keeps two nearly-flat bands from flipping on rounding noise: a busy
  // product and an empty field differ by thousands of variance units.
  return chooseStudioHeadlineBand(data, width, height, channels);
}

/**
 * Build a same-size PNG mask: a black headline band, white everywhere else.
 */
export async function renderHeadlineMask(
  source: Uint8Array,
  band?: StudioHeadlineBand,
): Promise<HeadlineMask> {
  const { default: sharp } = await import("sharp");
  const image = sharp(source).rotate().ensureAlpha();
  const { width, height } = (await image.metadata()).autoOrient;
  if (!width || !height) {
    throw new Error(
      "Cannot read the backdrop dimensions for a lettering mask.",
    );
  }
  const chosen = band ?? (await chooseHeadlineBand(source));
  const rect = studioHeadlineRect(width, height, chosen);
  const y0 = rect.y;
  const y1 = y0 + rect.height;
  const pixels = Buffer.alloc(width * height, IDEOGRAM_MASK_KEEP);
  for (let y = y0; y < y1; y += 1) {
    pixels.fill(
      IDEOGRAM_MASK_EDIT,
      y * width + rect.x,
      y * width + rect.x + rect.width,
    );
  }
  const bytes = await sharp(pixels, {
    raw: { width, height, channels: 1 },
  })
    .png()
    .toBuffer();
  return { bytes, width, height, band: chosen, y0, y1 };
}
