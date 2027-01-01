import { z } from "@hono/zod-openapi";

/** Web analytics products that connect with an API key, not with Google consent. */
export const seoWebAnalyticsProviderSchema = z.enum([
  "plausible",
  "umami",
  "vercel_analytics",
  "cloudflare_analytics",
]);
export type SeoWebAnalyticsProvider = z.infer<
  typeof seoWebAnalyticsProviderSchema
>;
export const seoGoogleConnectionProviderSchema = z.enum([
  "ga4",
  "search_console",
]);
export type SeoGoogleConnectionProvider = z.infer<
  typeof seoGoogleConnectionProviderSchema
>;
export const seoConnectionProviderSchema = z.enum([
  ...seoGoogleConnectionProviderSchema.options,
  ...seoWebAnalyticsProviderSchema.options,
]);
export type SeoConnectionProvider = z.infer<typeof seoConnectionProviderSchema>;
export const SEO_CONNECTION_PROVIDERS = {
  ga4: { toolkit: "google_analytics", name: "Google Analytics" },
  search_console: { toolkit: "google_search_console", name: "Search Console" },
  plausible: { name: "Plausible" },
  umami: { name: "Umami" },
  vercel_analytics: { name: "Vercel Web Analytics" },
  cloudflare_analytics: { name: "Cloudflare Web Analytics" },
} as const satisfies Record<
  SeoGoogleConnectionProvider,
  { toolkit: string; name: string }
> &
  Record<SeoWebAnalyticsProvider, { name: string }>;
/** An API-key provider has no Google identity, no OAuth session and no inherited assistant account. */
export function isApiKeySeoProvider(
  provider: string,
): provider is SeoWebAnalyticsProvider {
  return seoWebAnalyticsProviderSchema.safeParse(provider).success;
}
export const seoConnectionParamsSchema = z.object({
  provider: seoConnectionProviderSchema,
});
export const seoGoogleConnectionParamsSchema = z.object({
  provider: seoGoogleConnectionProviderSchema,
});
export const seoKeyConnectionParamsSchema = z.object({
  provider: seoWebAnalyticsProviderSchema,
});
export const saveSeoConnectionKeySchema = z
  .object({
    key: z
      .string()
      .trim()
      // Printable ASCII: the key becomes an HTTP header value.
      .regex(/^[\x21-\x7e]{1,4096}$/, "Enter the key without spaces")
      .openapi({ description: "The API key or token. No route returns it." }),
    address: z.string().trim().min(1).max(2048).optional().openapi({
      description:
        "The https address of the Umami installation. Umami needs it, no other provider takes it.",
    }),
  })
  .strict()
  .openapi("SaveSeoConnectionKeyRequest");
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
