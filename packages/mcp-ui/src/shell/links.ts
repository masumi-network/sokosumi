/**
 * Whether `url` is under the Web base URL Core puts on the result.
 * A view opens only these links (ADR 0083).
 */
export function isUnderBase(url: string, base: string | undefined): boolean {
  if (!base) return false;
  try {
    const target = new URL(url);
    const root = new URL(base);
    if (root.protocol !== "https:" && root.protocol !== "http:") return false;
    const prefix = root.pathname.endsWith("/")
      ? root.pathname
      : `${root.pathname}/`;
    return (
      target.origin === root.origin &&
      (target.pathname === root.pathname || target.pathname.startsWith(prefix))
    );
  } catch {
    return false;
  }
}
