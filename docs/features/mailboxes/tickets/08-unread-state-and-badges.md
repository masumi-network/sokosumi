# 08: Unread state and unread badges

**Status:** done (#9992).

## Decisions (owner)

1. Counts are unread threads, not emails.
2. Only new mail is unread: nothing from before the person got access or before this shipped.
3. Only incoming mail makes a thread unread, not a teammate's reply.
4. Auto-replies and bounces do not.
5. No mark-as-unread and no mark-all-as-read.
6. The dot covers the active Workspace only, with no number.
7. No tab title or Apple app changes.

## As built

A thread is unread when a recorded inbound email without a loop-guard reason is newer than the person's read mark and the start of their access. Opening the thread marks it read, never on prefetch. Counts stop at 100 per Mailbox and refresh every 60 seconds, on tab return and after reading. Database only, no Resend call.
