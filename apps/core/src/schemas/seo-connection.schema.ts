import { z } from "@hono/zod-openapi";

/** Web analytics products that connect with a read-only API key, not with Google consent. */
export const seoWebAnalyticsProviderSchema = z.enum([
  "plausible",
  "vercel_analytics",
  "cloudflare_analytics",
]);
export type SeoWebAnalyticsProvider = z.infer<
  typeof seoWebAnalyticsProviderSchema
>;
export type SeoGoogleConnectionProvider = "ga4" | "search_console";
export const seoConnectionProviderSchema = z.enum([
  "ga4",
  "search_console",
  ...seoWebAnalyticsProviderSchema.options,
]);
export type SeoConnectionProvider = z.infer<typeof seoConnectionProviderSchema>;
export const SEO_CONNECTION_PROVIDERS = {
  ga4: { toolkit: "google_analytics", name: "Google Analytics" },
  search_console: { toolkit: "google_search_console", name: "Search Console" },
  plausible: { toolkit: "plausible_analytics", name: "Plausible" },
  vercel_analytics: { toolkit: "vercel", name: "Vercel Web Analytics" },
  cloudflare_analytics: {
    toolkit: "cloudflare_api_key",
    name: "Cloudflare Web Analytics",
  },
} as const satisfies Record<
  SeoConnectionProvider,
  { toolkit: string; name: string }
>;
/** An API-key provider has no Google identity, no OAuth session and no inherited assistant account. */
export function isApiKeySeoProvider(
  provider: string,
): provider is SeoWebAnalyticsProvider {
  return seoWebAnalyticsProviderSchema.safeParse(provider).success;
}
export const seoConnectionParamsSchema = z.object({
  provider: seoConnectionProviderSchema,
});
export const seoConnectionStatusSchema = z
  .object({
    provider: seoConnectionProviderSchema,
    name: z.string(),
    status: z.enum([
      "not_connected",
      "pending",
      "connected",
      "needs_reconnect",
      "unavailable",
    ]),
    source: z.enum(["native", "personal", "none"]),
    pendingConnectionId: z.string().nullable().optional(),
    canResume: z.boolean().optional(),
    /** The Google account behind a native connection, when Google shared it. */
    account: z
      .union([
        z.object({
          email: z.string(),
          name: z.string().nullable(),
          pictureUrl: z.string().nullable(),
        }),
        z.null(),
      ])
      .optional(),
    /** Opaque cache identity for this account selection. It changes after reconnection. */
    connectionVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .openapi("SeoConnectionStatus");
export const connectSeoConnectionSchema = z
  .object({ callbackUrl: z.url().optional() })
  .strict()
  .openapi("ConnectSeoConnectionRequest");
export const connectSeoConnectionResponseSchema = z
  .object({ connectionId: z.string(), redirectUrl: z.url() })
  .openapi("ConnectSeoConnectionResponse");
export const finalizeSeoConnectionSchema = z
  .object({
    connectionId: z.string().min(1).max(200).optional(),
    sessionUri: z.string().min(1).max(8_192).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.connectionId || value.sessionUri), {
    message: "A connection or provider callback is required",
  })
  .openapi("FinalizeSeoConnectionRequest");
export const disconnectSeoConnectionSchema = z
  .object({ disconnected: z.literal(true) })
  .openapi("DisconnectSeoConnectionResponse");
