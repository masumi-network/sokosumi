# 08: Unread state and unread badges

**What to build:** unread state per person, Gmail style. An unread thread is bold in the thread list, each Mailbox shows its unread thread count, and the Mailboxes navigation entry shows a badge summing the Mailboxes the person can read, like the chat badge. Opening a thread reads it for that person only.

**Blocked by:** 07.

**Status:** needs-info (see Open questions)

**Migration:** yes, the owner approves it before merge. One migration adds a per-person, per-thread read table (shared schema), for example `mailbox_thread_read_state` with `userId` (cascade), `mailboxId` (cascade), `resendThreadId` and `lastReadAt`, unique on the first three, plus its `network-tables.json` entry. It cannot be a column on `mailbox_member`: a Mailbox shared with everyone is read by people with no roster row. **Outside settings:** none.

## Reuse from chat

- Shape of the read state: `ChatRoomThreadReadState` (one `lastReadAt` per person and thread). Copy the shape; chat's tables and `Notification` rows stay chat's.
- Mark read: `POST /v1/chats/rooms/{id}/read` upserts `lastReadAt` for the caller after the access check.
- Count badge: `MentionBadge` (in `chat-room-sidebar-row.tsx`, not exported yet) and `ROOM_COUNT_CAP` (`room-count-label.ts`, 99).
- Screen readers: the `sr-only` text of `RoomUnreadCount` (`room-row-attention.tsx`), and the rail button's `aria-label` in `global-rail.client.tsx`.
- Rail badge: `global-rail.client.tsx` draws the chat one, a dot fed by `useChatTabUnreadPresence`; phones use `ChatMobileBottomNav`. Chat's dot is kept live by Ably. Mailboxes have no realtime, and their navigation data is read on the server (`mailboxService.navigation()`).

## Done means

- [ ] A thread is unread for a person when it has a recorded inbound `mailbox_email` row newer than their `lastReadAt` for that Mailbox and thread.
- [ ] Core answers the unread flag per listed thread and the unread thread count per readable Mailbox, from the database only (no Resend call, warm p95 under 300 ms). Only Mailboxes the caller reads count: a manager without read access gets no count.
- [ ] A mark-read route behind the same access check as the thread read. Web calls it when the thread is actually shown, not from a server render that a prefetch can trigger.
- [ ] Web: unread threads in bold, a count on each Mailbox (list and navigation rows), and the summed badge on the Mailboxes navigation entry, desktop and phone, with accessible text. Counts update without a full reload.
- [ ] Ticket 07's cleanup deletes a closed Mailbox's read rows with its email rows.
- [ ] Generated client regenerated; the routes stay off the agent surface.

Known limit: an email without a row (over an hourly cap, Redis down, or an attempt that died, spec T15) never turns a thread unread, though the thread list still shows it.

## Open questions

1. **Number or dot on the navigation entry?** Chat's rail shows a dot; its numbers are on the room rows.
2. **Count threads or emails?** This ticket says unread threads.
3. **What is unread on day one,** and for a person newly added to a roster or a newly shared Mailbox: all earlier mail, or only mail after that moment? With no read row, everything would be bold.
4. **Does a teammate's reply make a thread unread** for the others? As written, only inbound mail does.
5. **Loop-guard mail** (auto-replies, bounces): should it make a thread unread?
6. **Mark as unread** by hand, or mark all as read?
7. **Other workspaces:** the badge covers the active Workspace's Mailboxes. Should it include other workspaces, as the chat dot does?
8. **Tab title and the Apple app:** out unless the owner asks.

## Test plan

- Route tests: read state is per person; no access answers 404; a manager without read gets no count; the same thread id in two Mailboxes is independent; newer inbound mail makes a read thread unread again.
- `*.postgres.test.ts`: two concurrent mark-reads leave one row; counts follow roster removal and unsharing.
- Component tests: bold row, counts, badge and its accessible name.
- One `verify-sokosumi` journey with Resend mocked: new mail shows bold and counted, opening it clears both.
