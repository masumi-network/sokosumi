import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

export type SearchConsoleWarning =
  | "notConnected"
  | "reconnect"
  | "property"
  | "unavailable";

const warnings = new Map<string, SearchConsoleWarning>([
  [CORE_API_ERROR_KINDS.SEO_GSC_NOT_CONNECTED, "notConnected"],
  [CORE_API_ERROR_KINDS.SEO_GSC_RECONNECT, "reconnect"],
  [CORE_API_ERROR_KINDS.SEO_GSC_PROPERTY, "property"],
  [CORE_API_ERROR_KINDS.SEO_GSC_UNAVAILABLE, "unavailable"],
]);

export function seoSearchConsoleWarning(kind?: string) {
  return kind ? warnings.get(kind) : undefined;
}

/** The focus page of a batch whose full audit needs its own Search Console property, and the properties that cover it. */
export type SeoSearchConsolePropertyChoice = {
  focusPageId: string;
  propertyIds: string[];
};

/**
 * Reads the property choice from a Core refusal body; a refusal without a focus page uses the one-property flow. An
 * empty list still names the site: no property the reader can read covers it yet.
 */
export function seoSearchConsolePropertyChoice(
  kind: string | undefined,
  body: unknown,
): SeoSearchConsolePropertyChoice | undefined {
  if (
    kind !== CORE_API_ERROR_KINDS.SEO_GSC_PROPERTY ||
    typeof body !== "object" ||
    body === null
  )
    return undefined;
  const { focusPageId, searchConsolePropertyIds: ids } = body as Record<
    string,
    unknown
  >;
  return typeof focusPageId === "string" &&
    Array.isArray(ids) &&
    ids.every((id) => typeof id === "string")
    ? { focusPageId, propertyIds: ids }
    : undefined;
}
