/**
 * The Task a link points at: a uuid, `SOK-12` or `SOK-12-slug`, which Core
 * resolves all three. Sokosumi hosts and relative links count; `sameHost`
 * adds the page's own host, so a link copied on a preview counts there.
 */
export function taskLinkRef(href: string, sameHost?: string): string | null {
  if (href.startsWith("//")) return null;
  let url: URL;
  try {
    url = new URL(href, "https://sokosumi.com");
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const ours =
    host === "sokosumi.com" ||
    host.endsWith(".sokosumi.com") ||
    (!!sameHost && url.host.toLowerCase() === sameHost.toLowerCase());
  if (!ours) return null;
  const match = /^\/tasks\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  let ref: string;
  try {
    ref = decodeURIComponent(match[1]);
  } catch {
    // A bad escape is no Task we can name.
    return null;
  }
  return ref !== "archived" ? ref : null;
}
