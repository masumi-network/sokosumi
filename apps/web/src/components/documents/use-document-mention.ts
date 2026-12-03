"use client";

import type { Contact } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { contactsService } from "@/lib/services/contacts.client";
import { mentionMenuPosition, mentionQuery } from "./mention";

/** How many Contacts the @ menu offers at once. */
const MENTION_LIMIT = 6;

export type MentionKey = "down" | "up" | "enter" | "escape";

/** What the editor knows about the caret after each change. */
export interface MentionCaret {
  /** The line's text before the caret. */
  before: string;
  /** Where that line starts in the document. */
  lineFrom: number;
  /** Another menu is open or text is selected. */
  blocked: boolean;
  coords: { left: number; bottom: number } | null;
  viewport: { width: number; height: number };
}

/**
 * The Document editor's @ menu: which Contacts it offers, the active one,
 * and what the keys do. Only results for the query on screen are offered,
 * so a key never picks a contact from an earlier query.
 */
export function useDocumentMention(input: {
  organizationId: string | null;
  /** Insert the contact where the `@` starts. */
  onPick(contact: Contact, from: number): void;
}) {
  const [open, setOpen] = useState<{
    position: ReturnType<typeof mentionMenuPosition>;
    from: number;
    query: string;
  } | null>(null);
  const [index, setIndex] = useState(0);
  /** Where a menu was closed with Escape, so typing on does not reopen it. */
  const dismissed = useRef<number | null>(null);
  const listId = useId();
  const contacts = useQuery({
    queryKey: ["document-mention", input.organizationId, open?.query ?? ""],
    queryFn: async () =>
      (
        await contactsService.list(
          open?.query
            ? { search: open.query, limit: MENTION_LIMIT }
            : { limit: MENTION_LIMIT },
        )
      ).contacts,
    enabled: open !== null,
    staleTime: 30_000,
  });
  const list = open ? (contacts.data ?? []) : [];
  const active = Math.min(index, list.length - 1);
  const latest = useLatestRef({ open, list, active, onPick: input.onPick });

  function pick(contact: Contact) {
    const current = latest.current.open;
    if (!current) return;
    latest.current.onPick(contact, current.from);
    setOpen(null);
  }

  /** Opens, moves or closes the menu after an editor change. */
  function sync(caret: MentionCaret) {
    const at = caret.blocked ? null : mentionQuery(caret.before);
    const from = at ? caret.lineFrom + at.offset : null;
    if (!at || from === null || from === dismissed.current || !caret.coords) {
      setOpen(null);
      if (from === null) dismissed.current = null;
      return;
    }
    if (latest.current.open?.query !== at.query) setIndex(0);
    setOpen({
      position: mentionMenuPosition(caret.coords, caret.viewport),
      from,
      query: at.query,
    });
  }

  /** A key while the menu is open; true when the menu used it. */
  function key(pressed: MentionKey): boolean {
    const { open: current, list: shown, active: at } = latest.current;
    if (!current) return false;
    if (pressed === "escape") {
      dismissed.current = current.from;
      setOpen(null);
      return true;
    }
    if (shown.length === 0) return false;
    if (pressed === "down") setIndex((at + 1) % shown.length);
    else if (pressed === "up") setIndex((at + shown.length - 1) % shown.length);
    else pick(shown[at]!);
    return true;
  }

  const menuOpen = open !== null && list.length > 0;
  const optionId = (i: number) => `${listId}-option-${i}`;
  return {
    position: open?.position ?? null,
    /** Where the menu draws, or null while it shows nothing. */
    menuPosition: menuOpen ? open.position : null,
    /** The active option's id while the menu shows, for `aria-activedescendant`. */
    activeId: menuOpen ? optionId(active) : null,
    contacts: list,
    active,
    listId,
    optionId,
    sync,
    key,
    pick,
  };
}
