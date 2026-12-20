import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";

export const CMO_VIDEO_FORMAT_KINDS = [
  "brand_ident",
  "product_demo",
  "hook",
  "list",
  "story",
  "meme",
] as const;

export const cmoVideoFormatKindSchema = z
  .enum(CMO_VIDEO_FORMAT_KINDS)
  .openapi("CmoVideoFormatKind");

export const cmoVideoFormatStatusSchema = z
  .enum(["ANALYZING", "READY", "FAILED"])
  .openapi("CmoVideoFormatStatus");

export const cmoVideoFormatCardSchema = z
  .object({
    name: z
      .string()
      .describe(
        "A 2 to 5 word name for the format, without the brand, e.g. Logo-locked rapid montage",
      ),
    summary: z.string(),
    durationSec: z.number(),
    constants: z.array(z.string()),
    palette: z.string(),
    typography: z.string(),
    sound: z.string(),
    beats: z.array(
      z.object({
        startSec: z.number(),
        durationSec: z.number(),
        kind: z.string(),
        picture: z.string(),
        motion: z.string(),
        text: z.string(),
      }),
    ),
  })
  .openapi("CmoVideoFormatCard");

export const cmoVideoSoundCardSchema = z
  .object({
    summary: z.string(),
    bpm: z.number(),
    genre: z.array(z.string()),
    sections: z.array(
      z.object({
        startSec: z.number(),
        endSec: z.number(),
        text: z.string(),
        styles: z.array(z.string()),
      }),
    ),
  })
  .openapi("CmoVideoSoundCard");

export const adminCmoVideoFormatSchema = z
  .object({
    id: z.uuid(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    createdById: z.string(),
    sourceUrl: z.string(),
    title: z.string(),
    kinds: z.array(cmoVideoFormatKindSchema),
    needsPresenter: z.boolean(),
    aspectRatio: z.string().nullable(),
    durationSec: z.number().nullable(),
    cutTimes: z.array(z.number()).nullable(),
    card: z.union([cmoVideoFormatCardSchema, z.null()]),
    soundCard: z.union([cmoVideoSoundCardSchema, z.null()]),
    status: cmoVideoFormatStatusSchema,
    error: z.string().nullable(),
    enabled: z.boolean(),
  })
  .openapi("AdminCmoVideoFormat");

export type AdminCmoVideoFormat = z.infer<typeof adminCmoVideoFormatSchema>;

const kindsSchema = z
  .array(cmoVideoFormatKindSchema)
  .max(CMO_VIDEO_FORMAT_KINDS.length);

export const createAdminCmoVideoFormatRequestSchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
    kinds: kindsSchema.optional(),
    needsPresenter: z.boolean().optional(),
  })
  .openapi("CreateAdminCmoVideoFormatRequest");

export const updateAdminCmoVideoFormatRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    kinds: kindsSchema.optional(),
    needsPresenter: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .openapi("UpdateAdminCmoVideoFormatRequest");

export const cmoVideoFormatParamsSchema = z.object({ id: z.uuid() });
