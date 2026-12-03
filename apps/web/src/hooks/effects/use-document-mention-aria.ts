"use client";

import { type RefObject, useEffect } from "react";

/**
 * Ties the Document editor's text box to its @ menu for screen readers.
 * Focus stays in the editor while arrows move through the menu, so the text
 * box names the list it completes from (`aria-controls`) and the option
 * that is active (`aria-activedescendant`). The editor is CodeMirror, an
 * external DOM, so the attributes are set on its content element.
 */
export function useDocumentMentionAria(
  view: RefObject<{ contentDOM: HTMLElement } | null>,
  aria: { listId: string; activeId: string | null },
): void {
  const { listId, activeId } = aria;
  useEffect(() => {
    const content = view.current?.contentDOM;
    if (!content) return;
    content.setAttribute("aria-autocomplete", "list");
    if (activeId) {
      content.setAttribute("aria-controls", listId);
      content.setAttribute("aria-activedescendant", activeId);
    } else {
      content.removeAttribute("aria-controls");
      content.removeAttribute("aria-activedescendant");
    }
  }, [view, listId, activeId]);
}
