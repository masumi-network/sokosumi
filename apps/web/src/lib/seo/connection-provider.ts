import { z } from "zod";

/** Search Console first: it is the first Google approval and the one most views need. */
export const SEO_GOOGLE_PROVIDERS = ["search_console", "ga4"] as const;
/** Sources that a key connects instead of a Google approval. Sokosumi stores that key. */
export const SEO_KEY_PROVIDERS = [
  "plausible",
  "umami",
  "vercel_analytics",
  "cloudflare_analytics",
] as const;

export type SeoGoogleProvider = (typeof SEO_GOOGLE_PROVIDERS)[number];
export type SeoKeyProvider = (typeof SEO_KEY_PROVIDERS)[number];

export const seoGoogleProviderSchema = z.enum(SEO_GOOGLE_PROVIDERS);
export const seoKeyProviderSchema = z.enum(SEO_KEY_PROVIDERS);
export const seoConnectionProviderSchema = z.enum([
  ...SEO_GOOGLE_PROVIDERS,
  ...SEO_KEY_PROVIDERS,
]);
export type SeoConnectionProvider = z.infer<typeof seoConnectionProviderSchema>;

/** Product names, the same in every language. */
export const SEO_CONNECTION_NAMES: Record<SeoConnectionProvider, string> = {
  search_console: "Search Console",
  ga4: "Google Analytics",
  plausible: "Plausible",
  umami: "Umami",
  vercel_analytics: "Vercel Web Analytics",
  cloudflare_analytics: "Cloudflare Web Analytics",
};

/** The messages that name Google. A key source has its own text for each of them. */
const GOOGLE_MESSAGES = [
  "checking",
  "needsReconnect",
  "needsReconnectShort",
  "signInRequired",
] as const;

/** The key of a message under `App.Seo.connections` for this provider. */
export function seoConnectionMessage(
  provider: SeoConnectionProvider,
  key: string,
) {
  const own = GOOGLE_MESSAGES.find((name) => name === key);
  return own && seoKeyProviderSchema.safeParse(provider).success
    ? `keySource.${own}`
    : key;
}
