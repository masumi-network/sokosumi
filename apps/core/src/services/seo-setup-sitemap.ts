import { ssrfSafeFetch, ssrfSafeStreamFetch } from "@sokosumi/net";
import { Parser } from "htmlparser2";
import { requireSeoEvidenceUrl } from "@/lib/seo/related-page-selection";

export function sitemapCandidates(seed: string, robots: string) {
  const page = new URL(seed);
  const candidates = new Set<string>();
  for (const match of robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)) {
    const url = URL.parse(match[1], page.origin);
    if (
      !url ||
      url.origin !== page.origin ||
      url.href.length > 2048 ||
      !/\.xml$/i.test(url.pathname)
    )
      continue;
    try {
      requireSeoEvidenceUrl(url.href, seed, true, undefined, page.origin);
      candidates.add(url.href);
      if (candidates.size === 2) break;
    } catch {
      /* A private or signed address cannot be offered as public evidence. */
    }
  }
  for (const path of [
    "/sitemap.xml",
    "/sitemap_index.xml",
    "/sitemap-index.xml",
    "/wp-sitemap.xml",
  ])
    candidates.add(new URL(path, page).href);
  return [...candidates];
}

// Inspect only the beginning of large indexes. A 200 HTML fallback is not a sitemap.
function xmlRoot(prefix: string) {
  let root: string | undefined;
  const parser = new Parser(
    {
      onopentag(name) {
        root ??= name;
      },
    },
    { xmlMode: true },
  );
  parser.end(prefix);
  return root;
}
export function sitemapRoot(prefix: string) {
  const root = xmlRoot(prefix);
  return root === "urlset" || root === "sitemapindex";
}
async function check(url: string, signal: AbortSignal) {
  try {
    const response = await ssrfSafeStreamFetch(url, {
      signal,
      headers: {
        Accept: "application/xml,text/xml",
        "Accept-Encoding": "identity",
      },
      maxResponseBytes: 2 * 1024 * 1024,
    });
    const reader = response.body?.getReader();
    if (!reader) return false;
    try {
      if (!response.ok) return false;
      const decoder = new TextDecoder();
      let prefix = "";
      while (prefix.length < 16384) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value.subarray(0, 16384 - prefix.length), {
          stream: true,
        });
        prefix += chunk;
        if (chunk.includes(">") && xmlRoot(prefix)) return sitemapRoot(prefix);
      }
    } finally {
      await reader.cancel();
    }
  } catch {
    /* Missing and unavailable maps stay manual. */
  }
  return false;
}

export async function detectSetupSitemap(seed: string) {
  const signal = AbortSignal.timeout(3500);
  let robots = "";
  try {
    const res = await ssrfSafeFetch(new URL("/robots.txt", seed), {
      maxResponseBytes: 256 * 1024,
      signal: AbortSignal.timeout(1200),
      redirect: "manual",
    });
    if (res.ok) robots = await res.text();
  } catch {
    /* Try the usual paths when robots.txt is unavailable. */
  }
  const candidates = sitemapCandidates(seed, robots);
  for (let i = 0; i < candidates.length && !signal.aborted; i += 2) {
    const pair = candidates.slice(i, i + 2);
    const ok = await Promise.all(pair.map((url) => check(url, signal)));
    const found = pair.find((_, index) => ok[index]);
    if (found) return found;
  }
}
