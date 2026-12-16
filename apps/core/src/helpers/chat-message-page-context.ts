/**
 * The page a sender was on when they wrote (`pageContext` on a room message),
 * kept in the message's metadata under this key. Only AI readers get it:
 * room readers never see it.
 */
export const PAGE_CONTEXT_KEY = "page_context";

export interface ChatMessagePageContext {
  title: string;
  path: string;
  summary?: string;
}

/** Soft-parses `metadata.page_context`; null when it is missing or malformed. */
export function readPageContextFromMetadata(
  metadata: unknown,
): ChatMessagePageContext | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const raw = (metadata as Record<string, unknown>)[PAGE_CONTEXT_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { title, path, summary } = raw as Record<string, unknown>;
  if (typeof title !== "string" || typeof path !== "string") return null;
  return {
    title,
    path,
    ...(typeof summary === "string" && summary ? { summary } : {}),
  };
}

/**
 * Tells an AI reader which page the sender is looking at, below what they
 * said, so "this", "here" and "this page" mean that page.
 */
export function withPageNote(
  prompt: string,
  page: ChatMessagePageContext | null,
): string {
  if (!page) return prompt;
  const shows = page.summary ? ` It shows: ${page.summary}` : "";
  return `${prompt}\n\nSent from the ${page.title} page (${page.path}).${shows} When they say "this", "here" or "this page", they mean it.`;
}
