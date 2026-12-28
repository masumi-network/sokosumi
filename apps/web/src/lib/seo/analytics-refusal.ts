import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

const refusals = new Set<string>([
  CORE_API_ERROR_KINDS.SEO_GA4_NOT_CONNECTED,
  CORE_API_ERROR_KINDS.SEO_GA4_RECONNECT,
  CORE_API_ERROR_KINDS.SEO_GA4_PROPERTY,
  CORE_API_ERROR_KINDS.SEO_GA4_UNAVAILABLE,
]);

/** Core stopped a request because it could not read the Google Analytics property the request requires. */
export function seoAnalyticsRefused(kind?: string) {
  return kind !== undefined && refusals.has(kind);
}
