import { z } from "zod";

export const studioPlacementRatios = {
  story: "9:16",
  feed: "4:5",
  landscape: "16:9",
  square: "1:1",
  "x-square": "1:1",
  "pinterest-pin": "2:3",
} as const;

export const studioPlacementSchema = z.enum(
  Object.keys(studioPlacementRatios) as (keyof typeof studioPlacementRatios)[],
);

const fraction = z.number().min(0).max(1);
export const studioImageIntentSchema = z.object({
  noText: z.boolean().optional(),
  requiredLines: z.array(z.string().min(1).max(200)).max(8).optional(),
  lineLock: z.enum(["single", "multiple"]).optional(),
  subjectCount: z.number().int().min(1).max(20).optional(),
  safeArea: z
    .object({
      left: fraction,
      right: fraction,
      top: fraction,
      bottom: fraction,
    })
    .refine(
      (r) => r.left < r.right && r.top < r.bottom,
      "Use an ordered rectangle in normalized image coordinates.",
    )
    .optional(),
});
export type StudioImageIntent = z.infer<typeof studioImageIntentSchema>;

export function studioBriefExcludesText(brief: string) {
  return /\b(?:no[- ](?:on[- ]image |visible )?(?:text|copy|words|lettering|headline|typography|letters)|wordless|text[- ]?(?:free|less)|without (?:any )?(?:text|copy|words|lettering)|(?:do not|don't|never) (?:add|include|render|print) (?:any )?(?:text|words|copy|lettering))\b/i.test(
    brief,
  );
}
