const CMO_PROJECT_PREFIX = "CMO.xyz · ";
const CMO_PROJECT_PREFIX_RE = /^(?:cmo\.xyz\s*·(?:\s+|$))+/i;

/** Builds the Sokosumi internal Project name (`"CMO.xyz · Acme"`) from a brand name. */
export function cmoProjectName(businessName: string): string {
  return `${CMO_PROJECT_PREFIX}${businessName}`.slice(0, 120);
}

/**
 * Strips internal `"CMO.xyz · "` Project prefix(es) so viewer-facing copy,
 * end cards, and commercial overlays show the brand itself instead of CMO.xyz.
 */
export function projectBrandName(
  projectName: string | null | undefined,
): string {
  return (projectName ?? "").trim().replace(CMO_PROJECT_PREFIX_RE, "").trim();
}
