import { z } from "@hono/zod-openapi";

/** Who puts approved SEO changes on the site, and the page they open. */
export const cmoSiteBuilderSchema = z
  .object({
    name: z.string().nullable(),
    /** Null when the owner changes the site themselves. */
    email: z.string().nullable(),
    /** When the builder was last emailed the link. */
    sentAt: z.string().datetime().nullable(),
    /** Opens the approved changes without an account. */
    shareUrl: z.string().url(),
  })
  .openapi("CmoSiteBuilder");
export type CmoSiteBuilder = z.infer<typeof cmoSiteBuilderSchema>;

export const cmoSiteBuilderUpdateSchema = z
  .object({
    name: z.string().trim().max(120).nullable(),
    email: z.string().trim().toLowerCase().email().max(254).nullable(),
    /** True replaces the link to the changes: the old one stops opening. */
    newLink: z.boolean().optional(),
  })
  .strict()
  .openapi("CmoSiteBuilderUpdate");
export type CmoSiteBuilderUpdate = z.infer<typeof cmoSiteBuilderUpdateSchema>;

export const sharedCmoSeoChangesSchema = z
  .object({
    businessName: z.string(),
    websiteUrl: z.string(),
    /** Every approved change, also those past the ones listed. */
    total: z.number().int().optional(),
    changes: z.array(
      z.object({
        id: z.string().uuid(),
        title: z.string(),
        pageUrl: z.string().nullable(),
        element: z.enum(["title", "description", "heading", "text"]).nullable(),
        currentText: z.string().nullable(),
        newText: z.string().nullable(),
        /** The audit's own wording: of the edit when it gave no current text, of a technical fix when it has no text to paste. */
        note: z.string().nullable(),
      }),
    ),
  })
  .openapi("SharedCmoSeoChanges");
export type SharedCmoSeoChanges = z.infer<typeof sharedCmoSeoChangesSchema>;
