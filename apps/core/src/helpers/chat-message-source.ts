/**
 * Where a member message came from, as its metadata names it: `mcp` (an
 * external agent), `cmo_cli` (the CMO CLI) or `email` (an email to Cuso).
 * Null for a message typed in the app.
 */
export function chatMessageSource(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const source = (metadata as Record<string, unknown>).source;
  return typeof source === "string" ? source : null;
}
