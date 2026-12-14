import { ImageStudioRoute } from "@sokosumi/core-client";
import {
  studioImageIntentSchema,
  studioPlacementSchema,
} from "@sokosumi/utils";
import { defineTool } from "eve/tools";
import { z } from "zod";

import { startGeneration } from "../lib/core";
import {
  idempotencyKeyFor,
  identityFrom,
  studioUserBrief,
} from "../lib/identity";
import {
  CURATED_IMAGE_MODEL_IDS,
  STUDIO_RASTER_MODEL_GUIDANCE,
  studioRasterRouting,
} from "../lib/models";
import { productCutoutFields } from "../lib/product-cutout";
import { studioRouterForSession } from "../lib/router-trial";

export default defineTool({
  description:
    "Generate a new image from a description. Use this for a genuinely new idea. For a brief that specifically requires a vector layout scaffold, choose route make_realistic. Core generates a Recraft vector and automatically edits its rendered PNG with Gemini Pro in the same request. To change an image that already exists, use refine_image instead so the original is preserved and the lineage stays intact.",
  inputSchema: z.object({
    route: z.enum(ImageStudioRoute).optional(),
    brandAssetIds: z
      .array(z.uuid())
      .max(4)
      .optional()
      .describe(
        "Relevant image IDs from read_brand_context. Allow four references total, including the source version and product photo.",
      ),
    ...productCutoutFields,
    catalogProductId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Use a saved product id from list_products when the user wants to feature that product. Core applies its approved details. The make_realistic route uses the product brief alone for the vector layout. Other routes can also use the product photo.",
      ),
    prompt: z
      .string()
      .min(1)
      .max(4000)
      .describe(
        "Describe the exact subject count and state, composition and lighting. For required copy, quote each line exactly and reserve a mobile-legible headline zone inside the scene. Fit single-line copy on one horizontal baseline and preserve reference geometry. Describe Stories as continuous sky above and ground below with centrally placed type. Give abstract visuals tactile foreground, midground and background planes with reflected light. Keep singular subjects together. State which other marks or text to exclude.",
      ),
    variant: z
      .number()
      .int()
      .min(1)
      .max(3)
      .default(1)
      .describe(
        "Requested variant index within this turn; use 1 unless the user requested multiple images.",
      ),
    modelId: z
      .enum(CURATED_IMAGE_MODEL_IDS)
      .default("gemini-pro")
      .describe(
        STUDIO_RASTER_MODEL_GUIDANCE +
          " For an explicitly low-cost draft product hero with a reference photo and short headline, use muse-image at 1K. Use recraft-v4-1-text-to-vector only for logos, icons and flat diagrams, with PNG output and no seed.",
      ),
    intent: studioImageIntentSchema
      .optional()
      .describe(
        "Carry exact requested headline lines, physical line lock, subject count and normalized clearance rectangle from the brief. Coordinates measure from top left. Supply safeArea only for an explicit placement clearance in the user request. Keep your own compositional suggestions in the prompt. Omit unspecified requirements.",
      ),
    placementId: studioPlacementSchema
      .nullable()
      .default(null)
      .describe(
        "Placement ID from list_image_options or the user's selected target context. Core applies its aspect ratio.",
      ),
    outputFormat: z.enum(["png", "jpeg", "webp"]).default("png"),
    seed: z.number().int().min(0).max(2147483647).nullable().default(null),
    aspectRatio: z
      .enum(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "4:5", "5:4"])
      .optional()
      .describe(
        "Omit when placement specifies the shape. Defaults to square when neither is supplied.",
      ),
    resolution: z
      .enum(["0.5K", "1K", "2K"])
      .default("1K")
      .describe(
        "Pass the exact tier the person selected. Use the 1K default for an unspecified new brief. Choose 2K only for an explicitly requested high-resolution output or a placement minimum.",
      ),
  }),
  label: { start: ({ prompt }) => `Generate: ${prompt.slice(0, 60)}` },
  async execute(input, ctx) {
    const identity = identityFrom(ctx);
    const brief = studioUserBrief(ctx.messages);
    // A selected canvas tier can precede any description ("1K product ad").
    // Exclude quoted artwork copy, audience counts and explicitly rejected tiers.
    const tiers = brief
      ?.replace(/“[^”]*”|"[^"]*"|‘[^’]*’/gu, "")
      .replace(
        /\b(?:not|avoid|instead of|rather than|from)\s+(?:0\.5|1|2)k\b/gi,
        "",
      )
      .match(
        /\b(?:0\.5|1|2)k\b(?![-\s]+(?:followers|customers|subscribers|users|views|sales|downloads|likes|visits)\b)/gi,
      );
    const { job } = await startGeneration(identity, {
      prompt: input.prompt,
      useProductCutout: input.useProductCutout,
      groundedProduct: input.groundedProduct,
      backdropPrompt: input.backdropPrompt,
      qaBrief: brief,
      intent: input.intent,
      experimentArm: studioRouterForSession(ctx.session.id).arm,
      parentAssetId: null,
      referenceAssetIds: [],
      aspectRatio: input.aspectRatio,
      resolution:
        tiers?.length && tiers.every((tier) => tier.toUpperCase() === "1K")
          ? "1K"
          : input.resolution,
      ...studioRasterRouting(
        input,
        Boolean(input.catalogProductId || input.brandAssetIds?.length),
        false,
        ctx.messages,
      ),
      ...(input.brandAssetIds?.length
        ? { brandAssetIds: input.brandAssetIds }
        : {}),
      ...(input.catalogProductId
        ? { catalogProductId: input.catalogProductId }
        : {}),
      placementId: input.placementId,
      outputFormat: input.outputFormat,
      seed: input.seed,
      idempotencyKey: idempotencyKeyFor(
        ctx,
        `generate:${JSON.stringify(input)}`,
      ),
    });
    return {
      jobId: job.id,
      status: job.status,
      model: job.model,
      settings: job.settings,
      note: job.note,
    };
  },
});
