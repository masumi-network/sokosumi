"use client";

import type { Contact } from "@sokosumi/core-client";
import { ContactAvatar } from "@/app/contacts/components/contact-visuals";
import { primaryEmail } from "@/app/contacts/contacts-view";

export function MentionMenu(props: {
  /** From `mentionMenuPosition`; null while the menu is closed. */
  position: { left: number; top?: number; bottom?: number } | null;
  /** The editor's `aria-controls` and `aria-activedescendant` point here. */
  listId: string;
  optionId(index: number): string;
  contacts: Contact[];
  index: number;
  labels: Record<string, string>;
  onPick(contact: Contact): void;
}) {
  if (!props.position) return null;
  return (
    <div
      id={props.listId}
      role="listbox"
      aria-label={props.labels.mentionTitle}
      className="fixed z-50 max-h-72 w-72 overflow-auto rounded-lg border bg-popover p-1 text-sm shadow-lg"
      style={props.position}
      onMouseDown={(e) => e.preventDefault()}
    >
      {props.contacts.map((contact, i) => (
        <button
          key={contact.id}
          id={props.optionId(i)}
          type="button"
          tabIndex={-1}
          role="option"
          aria-selected={i === props.index}
          className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left aria-selected:bg-accent"
          onClick={() => props.onPick(contact)}
        >
          <ContactAvatar
            name={contact.name}
            src={contact.avatarUrl}
            email={primaryEmail(contact.channels)}
            kind={contact.kind}
          />
          <span className="min-w-0 flex-1 truncate">{contact.name}</span>
          <span className="text-muted-foreground shrink-0 text-xs">
            {props.labels.mentionContact}
          </span>
        </button>
      ))}
    </div>
  );
}
