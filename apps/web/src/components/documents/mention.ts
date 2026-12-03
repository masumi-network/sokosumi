import type { Contact } from "@sokosumi/core-client";
import { escapeMarkdownLinkLabel } from "@sokosumi/utils";

/** Text before the caret that opens the menu: `@` at a word start, then up to two words. */
const MENTION_TRIGGER = /(?:^|\s)@([\p{L}\p{N}.'-]*(?: [\p{L}\p{N}.'-]*)?)$/u;

/** The query after `@` and where the `@` sits in `before`, or null. */
export function mentionQuery(
  before: string,
): { query: string; offset: number } | null {
  const m = MENTION_TRIGGER.exec(before);
  if (!m) return null;
  const query = m[1] ?? "";
  return { query, offset: before.length - query.length - 1 };
}

/** The Markdown an @ mention inserts: a link Contacts opens and its panel finds. */
export function contactMention(contact: Pick<Contact, "id" | "name">): string {
  return `[@${escapeMarkdownLinkLabel(contact.name)}](/contacts?contact=${contact.id}) `;
}

/** The menu's fixed position under the caret, or above it near the window's bottom. */
export function mentionMenuPosition(
  caret: { left: number; bottom: number },
  viewport: { width: number; height: number },
): { left: number; top?: number; bottom?: number } {
  const left = Math.max(8, Math.min(caret.left, viewport.width - 296));
  return viewport.height - caret.bottom > 320
    ? { left, top: caret.bottom + 6 }
    : { left, bottom: viewport.height - caret.bottom + 28 };
}
