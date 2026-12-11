import { siteConfig } from "@/config/site";

export function getHostname(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function getFileNameFromUrl(url: string): string | null {
  try {
    return new URL(url).pathname.split("/").pop() ?? null;
  } catch {
    return url.split("/").pop() ?? null;
  }
}

/**
 * Favicon URLs to try in order. `siteOnly` keeps to the site's own files:
 * Google's service answers a missing icon with a stock globe, not an error.
 */
export function buildFaviconCandidates(
  rawUrl: string,
  { siteOnly = false }: { siteOnly?: boolean } = {},
): string[] {
  try {
    const u = new URL(rawUrl);
    const base = `${u.protocol}//${u.hostname}`;
    const host = u.hostname;
    const own = [`${base}/favicon.ico`, `${base}/favicon.png`];
    if (siteOnly) return own;
    return [
      ...own,
      `https://www.google.com/s2/favicons?domain=${host}&sz=64`,
      `https://icons.duckduckgo.com/ip3/${host}.ico`,
    ];
  } catch {
    return [];
  }
}

/**
 * Returns the current location (pathname + search) suitable for use as returnUrl
 * in sign-in redirects. Keeps `/` as Welcome (authenticated landing).
 */
export function getReturnUrlFromCurrentLocation(): string {
  const path =
    typeof window !== "undefined"
      ? window.location.pathname + window.location.search
      : "/";
  return path === "" ? "/" : path;
}

export function buildJobTransactionUrl(
  hash: string,
  isMainnet: boolean,
): string {
  return isMainnet
    ? siteConfig.links.jobTransactionMainnet.concat(hash)
    : siteConfig.links.jobTransactionPreprod.concat(hash);
}
