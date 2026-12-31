/**
 * A trimmed http(s) address, else null. `https://` is prefixed unless the text
 * starts with a literal lowercase `http`, so `httpfoo.com` returns null.
 */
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
