import { ImageStudioRoute } from "@sokosumi/core-client";
import {
  studioImageIntentSchema,
  studioPlacementRatios,
  studioPlacementSchema,
} from "@sokosumi/utils";
import { defineTool } from "eve/tools";
import { z } from "zod";

import { listVersions, startGeneration } from "../lib/core";
import {
  idempotencyKeyFor,
  identityFrom,
  studioUserBrief,
} from "../lib/identity";
import {
  CURATED_EDIT_MODEL_IDS,
  STUDIO_RASTER_MODEL_GUIDANCE,
  studioRasterRouting,
} from "../lib/models";
import { productCutoutFields } from "../lib/product-cutout";
import { studioRouterForSession } from "../lib/router-trial";

const editGeometry = z.object({
  aspectRatio: z.enum([
    "1:1",
    "4:3",
    "3:4",
    "16:9",
    "9:16",
    "3:2",
    "2:3",
    "4:5",
    "5:4",
  ]),
  resolution: z.enum(["0.5K", "1K", "2K"]),
});

export default defineTool({
  description:
    "Make a new version from an existing one, using it as a visual reference. The original is never altered: this always produces a new version.",
  inputSchema: z.object({
    route: z.enum(ImageStudioRoute).optional(),
    brandAssetIds: z
      .array(z.uuid())
      .max(4)
      .optional()
      .describe(
        "Relevant image IDs from read_brand_context. Use gemini-pro with references; allow four total, including the source version and product photo.",
      ),
    ...productCutoutFields,
    catalogProductId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "When swapping to a saved product, use its id from list_products. Core applies its approved details and photo.",
      ),
    sourceVersionId: z
      .string()
      .uuid()
      .describe("The id of the version to refine, from list_versions."),
    prompt: z
      .string()
      .min(1)
      .max(4000)
      .describe(
        "Name only the requested SKU or lighting change. Lock camera, framing, crop, landmark positions and handedness to their respective references. Preserve label hues under warmer light.",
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
      .enum(CURATED_EDIT_MODEL_IDS)
      .default("gemini-pro")
      .describe(STUDIO_RASTER_MODEL_GUIDANCE),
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
    aspectRatio: editGeometry.shape.aspectRatio
      .optional()
      .describe(
        "Omit to inherit the parent aspect ratio. Set only for a requested change.",
      ),
    resolution: editGeometry.shape.resolution
      .optional()
      .describe(
        "Omit to inherit the parent resolution tier. Set only for a requested change.",
      ),
  }),
  label: { start: ({ prompt }) => `Refine: ${prompt.slice(0, 60)}` },
  async execute(input, ctx) {
    const identity = identityFrom(ctx);
    const requestedRatio =
      input.aspectRatio ??
      (input.placementId
        ? studioPlacementRatios[input.placementId]
        : undefined);
    let geometry = editGeometry.safeParse({
      ...input,
      aspectRatio: requestedRatio,
    });
    if (!geometry.success) {
      const { versions } = await listVersions(identity);
      const parent = versions.find(
        (version) => version.id === input.sourceVersionId,
      );
      const settings = parent?.settings;
      geometry = editGeometry.safeParse({
        ...(typeof settings === "object" ? settings : {}),
        ...(requestedRatio && { aspectRatio: requestedRatio }),
        ...(input.resolution && { resolution: input.resolution }),
      });
      if (!geometry.success)
        throw new Error(
          "Cannot inherit canvas settings for this version. Ask for the missing aspect ratio or resolution before generating.",
        );
    }
    const { job } = await startGeneration(identity, {
      prompt: input.prompt,
      useProductCutout: input.useProductCutout,
      groundedProduct: input.groundedProduct,
      backdropPrompt: input.backdropPrompt,
      qaBrief: studioUserBrief(ctx.messages),
      intent: input.intent,
      experimentArm: studioRouterForSession(ctx.session.id).arm,
      parentAssetId: input.sourceVersionId,
      // The same version is both the lineage parent and the visual reference.
      referenceAssetIds: [input.sourceVersionId],
      ...(input.brandAssetIds?.length
        ? { brandAssetIds: input.brandAssetIds }
        : {}),
      ...(input.catalogProductId
        ? { catalogProductId: input.catalogProductId }
        : {}),
      ...geometry.data,
      aspectRatio: input.placementId
        ? input.aspectRatio
        : geometry.data.aspectRatio,
      ...studioRasterRouting(input, true, true, ctx.messages),
      placementId: input.placementId,
      outputFormat: input.outputFormat,
      seed: input.seed,
      idempotencyKey: idempotencyKeyFor(ctx, `refine:${JSON.stringify(input)}`),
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
