import { z } from "zod";

export const productCutoutFields = {
  useProductCutout: z
    .boolean()
    .optional()
    .describe(
      "Use true for exact placement of a saved isolated product in its original view. Use false for occlusion, handheld scenes or a change of viewing angle.",
    ),
  backdropPrompt: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .optional()
    .describe(
      "For cutout placement, describe only the empty setting, light, surface and camera. Omit all product names, marks, shapes, product shadows and placement instructions. On a swap with unchanged setting ask to keep the empty backdrop unchanged.",
    ),
  groundedProduct: z
    .boolean()
    .optional()
    .describe(
      "Set true when the cutout rests on a tabletop or other surface. Set false for a floating or abstract placement.",
    ),
};
