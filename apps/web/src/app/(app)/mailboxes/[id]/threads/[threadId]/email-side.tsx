import { cn } from "@/lib/utils";

/** The list item of an email. Not in a client module: the page calls it. */
export const elementId = (emailId: string) => `email-${emailId}`;

const CARD = "flex w-full min-w-0 flex-col gap-3 rounded-xl p-4";

/** An internal note, and the form that writes one. Say so in words too. */
export const noteCardClass = cn(CARD, "bg-mail-note");

/**
 * The card of an email across the whole pane: ours tinted, theirs gray. Say sent or received in words too, for screen readers.
 */
export function emailCardClass(isOurs: boolean) {
  return cn(CARD, isOurs ? "bg-mail-ours" : "bg-card-background");
}

/** The form of an answer: the card it becomes, with fields no wider than one reads. */
export const emailFormClass = cn(
  emailCardClass(true),
  "*:max-w-3xl **:[input,textarea]:bg-background",
);
