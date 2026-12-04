import { findMarkdownLinks, unescapeMarkdownLinkUrl } from "@sokosumi/utils";
import { taskLinkRef } from "@/lib/tasks/task-link-ref";

/** More would turn one message into a board. */
const MAX_TASK_LINK_CARDS = 3;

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
    const ref = href ? taskLinkRef(href) : null;
    if (ref) refs.add(ref);
    if (refs.size === MAX_TASK_LINK_CARDS) break;
  }
  return [...refs];
}
