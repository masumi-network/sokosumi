export const CURATED_EDIT_MODEL_IDS = ["gemini-pro", "ideogram-v3"] as const;
export const CURATED_IMAGE_MODEL_IDS = [
  ...CURATED_EDIT_MODEL_IDS,
  "muse-image",
  "recraft-v4-1-text-to-vector",
] as const;

export const STUDIO_RASTER_MODEL_GUIDANCE =
  "Default to gemini-pro for product heroes, photography, physical materials and editorial ads, including one or two lines of copy. Use ideogram-v3 for typography-first designs without a photographic hero or an explicit Ideogram request.";
