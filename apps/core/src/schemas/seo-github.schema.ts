import { z } from "@hono/zod-openapi";
import { spotCheckSource } from "./cmo-spot-check.schema";

export const seoGithubSettings = z
  .object({
    githubAppConfigured: z.boolean(),
    accounts: z.array(
      z.object({
        id: z.uuid(),
        botName: z.string().nullable(),
        personal: z.boolean(),
      }),
    ),
    grant: z
      .object({
        id: z.uuid(),
        repository: z.string().nullable(),
        shared: z.boolean().optional(),
        canRevoke: z.boolean(),
        available: z.boolean(),
      })
      .nullable(),
  })
  .openapi("SeoGithubSettings");

export const seoGithubChange = z
  .union([
    z.strictObject({
      integrationId: z.uuid(),
      repository: spotCheckSource.shape.repository,
    }),
    z.strictObject({ revoke: z.uuid() }),
  ])
  .openapi("SeoGithubChange");
