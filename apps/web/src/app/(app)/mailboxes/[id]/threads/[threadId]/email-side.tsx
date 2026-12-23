import { cn } from "@/lib/utils";

/** The list item of an email. Not in a client module: the page calls it. */
export const elementId = (emailId: string) => `email-${emailId}`;

/**
 * The bubble of an email, as in a chat: ours on the right and tinted, theirs on
 * the left and gray. Say sent or received in words too, for screen readers.
 */
export function bubbleClass(isOurs: boolean) {
  return cn(
    "flex w-11/12 min-w-0 flex-col gap-3 rounded-xl p-4 md:w-3/4",
    isOurs ? "bg-mail-ours self-end" : "bg-card-background self-start",
  );
}
