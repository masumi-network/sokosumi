export interface MailboxInboundEvent {
  inboxId: string;
  threadId: string;
  emailId: string;
}

/**
 * Hands an inbound email to the Mailbox that owns its Resend inbox
 * (docs/features/mailboxes). No Mailbox exists yet, so every email is
 * dropped, as before; ticket 02 adds the lookup and the handler.
 */
export function dispatchMailboxInboundEmail(
  _event: MailboxInboundEvent,
): void {}
