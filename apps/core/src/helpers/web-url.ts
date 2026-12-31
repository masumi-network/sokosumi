/** A trimmed http(s) address, `https://` assumed when no scheme; else null. */
export function url(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim().slice(0, 2000) : "";
  if (!text) return null;
  try {
    const parsed = new URL(text.startsWith("http") ? text : `https://${text}`);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}
