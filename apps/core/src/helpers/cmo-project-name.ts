/** Prefix added to every Cuso Project name in Sokosumi (`"CMO.xyz · acme.io"`). */
export const CMO_PROJECT_PREFIX = "CMO.xyz · ";

/** Builds the Sokosumi internal Project name (`"CMO.xyz · Acme"`) from a brand name. */
export function cmoProjectName(businessName: string): string {
  return `${CMO_PROJECT_PREFIX}${businessName}`.slice(0, 120);
}

/**
 * Strips the internal `"CMO.xyz · "` Project prefix so viewer-facing copy,
 * end cards, and commercial overlays show the brand itself instead of CMO.xyz.
 */
export function projectBrandName(
  projectName: string | null | undefined,
): string {
  const trimmed = (projectName ?? "").trim();
  return trimmed.startsWith(CMO_PROJECT_PREFIX)
    ? trimmed.slice(CMO_PROJECT_PREFIX.length).trim()
    : trimmed;
}
