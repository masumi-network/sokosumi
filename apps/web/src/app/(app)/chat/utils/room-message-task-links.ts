import { findMarkdownLinks, unescapeMarkdownLinkUrl } from "@sokosumi/utils";

/** More would turn one message into a board. */
const MAX_TASK_LINK_CARDS = 3;

/** Uuid, `SOK-12` or `SOK-12-slug`: Core resolves all three. */
export function taskRef(href: string): string | null {
  if (href.startsWith("//")) return null;
  let url: URL;
  try {
    url = new URL(href, "https://sokosumi.com");
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "sokosumi.com" && !host.endsWith(".sokosumi.com")) return null;
  const match = /^\/tasks\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  let ref: string;
  try {
    ref = decodeURIComponent(match[1]);
  } catch {
    // A bad escape is no Task we can name: no card, and the message renders.
    return null;
  }
  return ref !== "archived" ? ref : null;
}

function lineHref(line: string): string | null {
  const [link, ...others] = findMarkdownLinks(line);
  if (link && others.length === 0 && link.match.length === line.length) {
    return unescapeMarkdownLinkUrl(link.rawUrl);
  }
  return /^\S+$/.test(line) ? line : null;
}

/**
 * The Tasks a message links on lines of their own, in order, each once. A
 * link inside a sentence stays only a link, like a file link does.
 */
export function standaloneTaskLinkRefs(content: string): string[] {
  const refs = new Set<string>();
  let inFence = false;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) inFence = !inFence;
    if (inFence || line.startsWith("```")) continue;
    const href = lineHref(line);
    const ref = href ? taskRef(href) : null;
    if (ref) refs.add(ref);
    if (refs.size === MAX_TASK_LINK_CARDS) break;
  }
  return [...refs];
}
