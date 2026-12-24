import { cn } from "@/lib/utils";

/** The list item of an email. Not in a client module: the page calls it. */
export const elementId = (emailId: string) => `email-${emailId}`;

/**
 * The card of an email across the whole pane: ours tinted, theirs gray. Say sent or received in words too, for screen readers.
 */
export function emailCardClass(isOurs: boolean) {
  return cn(
    "flex w-full min-w-0 flex-col gap-3 rounded-xl p-4",
    isOurs ? "bg-mail-ours" : "bg-card-background",
  );
}
