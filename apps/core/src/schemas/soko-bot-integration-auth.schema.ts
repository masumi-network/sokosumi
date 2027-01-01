import { z } from "@hono/zod-openapi";

export const completeSokoBotIntegrationAuthRequestSchema = z
  .object({
    // Deliberately unbounded beyond non-empty: the value is opaque and minted
    // upstream, so a guessed length cap would fail every connect if it grew.
    sessionUri: z
      .string()
      .min(1)
      .describe("The single-use session URI Composio hands to the verifier"),
  })
  .openapi("CompleteSokoBotIntegrationAuthRequest");

export const completeSokoBotIntegrationAuthResponseSchema = z
  .object({
    provider: z.string(),
    status: z.enum(["DISCONNECTED", "PENDING", "ACTIVE", "FAILED", "REVOKED"]),
  })
  .openapi("CompleteSokoBotIntegrationAuthResponse");

const githubAppAccess = z.enum(["read_only", "read_write"]);
const githubAccessSchema = githubAppAccess.or(z.literal("managed_read_only"));
export type GithubAccess = z.infer<typeof githubAccessSchema>;

export const githubAccessStatusSchema = githubAccessSchema.or(
  z.enum(["reconnect", "unavailable"]),
);
export const sokoBotIntegrationSchema = z
  .object({
    provider: z.string(),
    name: z.string(),
    logoUrl: z.string().nullable(),
    kinds: z.array(z.enum(["email", "calendar"])),
    status: z.enum(["DISCONNECTED", "PENDING", "ACTIVE", "FAILED", "REVOKED"]),
    connectedAt: z.coerce.date().nullable(),
    lastIngestAt: z.coerce.date().nullable(),
    lastError: z.string().nullable(),
    githubAccess: githubAccessStatusSchema.optional(),
    lastErrorAt: z.coerce.date().nullable().optional(),
  })
  .openapi("SokoBotIntegration");

export const sokoBotIntegrationsSchema = z
  .object({
    /** False when Composio is not configured on this environment. */
    configured: z.boolean(),
    githubManagedAvailable: z.boolean().optional(),
    githubApps: z
      .array(z.object({ access: githubAppAccess, installUrl: z.url() }))
      .optional(),
    integrations: z.array(sokoBotIntegrationSchema),
  })
  .openapi("SokoBotIntegrations");

export const connectSokoBotIntegrationRequestSchema = z
  .object({
    returnUrl: z.string().url(),
    githubAccess: githubAccessSchema.optional(),
  })
  .openapi("ConnectSokoBotIntegrationRequest");

export const connectSokoBotIntegrationResponseSchema = z
  .object({ redirectUrl: z.string().url() })
  .openapi("ConnectSokoBotIntegrationResponse");
