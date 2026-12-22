# 08: Unread state and unread badges

**What to build:** unread state per person, Gmail style. An unread thread is bold in the thread list, each Mailbox shows its unread thread count, and the Mailboxes navigation entry shows a dot, like chat's, while any Mailbox the person can read has an unread thread. The entry shows no number (owner decision). Opening a thread reads it for that person only.

**Blocked by:** 07.

**Status:** ready-for-agent

**Migration:** yes, the owner approves it before merge. One migration adds a per-person, per-thread read table (shared schema), for example `mailbox_thread_read_state` with `userId` (cascade), `mailboxId` (cascade), `resendThreadId` and `lastReadAt`, unique on the first three, plus its `network-tables.json` entry. It cannot be a column on `mailbox_member`: a Mailbox shared with everyone is read by people with no roster row. **Outside settings:** none.

## Decisions (owner)

1. Counts are unread threads, not emails.
2. Only new mail is unread: no history, and nothing from before the person got access or before this ships.
3. Only incoming mail makes a thread unread. A teammate's reply does not.
4. Auto-replies and bounces do not.
5. No mark-as-unread and no mark-all-as-read.
6. The dot covers the active Workspace only.
7. No tab title or Apple app changes.

## Reuse from chat

- Shape of the read state: `ChatRoomThreadReadState` (one `lastReadAt` per person and thread). Copy the shape; chat's tables and `Notification` rows stay chat's.
- Mark read: `POST /v1/chats/rooms/{id}/read` upserts `lastReadAt` for the caller after the access check.
- Per-Mailbox count: `MentionBadge` (in `chat-room-sidebar-row.tsx`, not exported yet) and `ROOM_COUNT_CAP` (`room-count-label.ts`, 99).
- Screen readers: the `sr-only` text of `RoomUnreadCount` (`room-row-attention.tsx`), and the rail button's `aria-label` in `global-rail.client.tsx`.
- Rail dot: `global-rail.client.tsx` draws chat's, fed by `useChatTabUnreadPresence`; phones use `ChatMobileBottomNav`. Chat's dot is kept live by Ably. Mailboxes have no realtime, and their navigation data is read on the server (`mailboxService.navigation()`).

## Done means

- [ ] A thread is unread for a person when it has a recorded inbound `mailbox_email` row with no loop-guard reason (`guard` is null) that is newer than both their `lastReadAt` for that Mailbox and thread and their baseline.
- [ ] The baseline is the later of this ticket's release and the start of the person's current access: their roster row's `createdAt`, or, through sharing, the later of the time sharing was switched on and their Organization `Member.createdAt`; with both, the earlier of the two. Sharing has no timestamp today, so the migration adds one.
- [ ] Core answers the unread flag per listed thread and the unread thread count per readable Mailbox, from the database only (no Resend call, warm p95 under 300 ms). Only Mailboxes the caller reads count: a manager without read access gets no count.
- [ ] A mark-read route behind the same access check as the thread read. Web calls it when the thread is actually shown, not from a server render that a prefetch can trigger.
- [ ] Web: unread threads in bold, a count on each Mailbox (list and navigation rows), and the dot on the Mailboxes navigation entry, desktop and phone, with accessible text. Counts and the dot update without a full reload.
- [ ] Ticket 07's cleanup deletes a closed Mailbox's read rows with its email rows.
- [ ] Generated client regenerated; the routes stay off the agent surface.

Known limits: an email without a row (over an hourly cap, Redis down, or an attempt that died, spec T15) never turns a thread unread, though the thread list still shows it. An auto-reply or bounce recorded without running the loop guards (over a sender limit, Resend unavailable, or a `From` that does not parse) has no `guard`, so it does turn a thread unread.

## Test plan

- Route tests: read state is per person; no access answers 404; a manager without read gets no count; the same thread id in two Mailboxes is independent; newer inbound mail makes a read thread unread again; a teammate's reply, loop-guard mail and mail from before the baseline (release, roster add, sharing, joining the Organization) do not.
- `*.postgres.test.ts`: two concurrent mark-reads leave one row; counts follow roster removal and unsharing.
- Component tests: bold row, counts, dot and its accessible name.
- One `verify-sokosumi` journey with Resend mocked: new mail shows bold and counted, opening it clears both.
