import { z } from "zod";

/** The longest description a brand picture is saved with. */
export const BRAND_PICTURE_DESCRIPTION_MAX = 80;

/** Changes a Project's own brand pictures and logo, when the owner asks. */
export const manageBrandPicturesInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z
    .object({
      action: z.literal("save"),
      fileId: z.uuid(),
      description: z.string().trim().min(3).max(BRAND_PICTURE_DESCRIPTION_MAX),
      /** The brand picture this one takes the place of. */
      replacesFileId: z.uuid().optional(),
    })
    .strict(),
  z.object({ action: z.literal("remove"), fileId: z.uuid() }).strict(),
  z.object({ action: z.literal("set_logo"), fileId: z.uuid() }).strict(),
  z.object({ action: z.literal("clear_logo") }).strict(),
]);
