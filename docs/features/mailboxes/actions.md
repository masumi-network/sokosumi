# Mailbox actions and where they live

Every action has one place. Check this table before adding one. "Wide" means the page has room for the list and the thread side by side; "narrow" shows one of them at a time.

## Places

- **Above the list**: what concerns the whole Mailbox. The view tabs (Inbox, Mine, Done, Sent), New email and, right above the rows, Search.
- **List row**: state only (unread, caution, done, assignee). The row is one link, so it holds no buttons.
- **Thread header**: what concerns the whole thread. Subject, assignee, Done or Reopen, then a "More" menu (⋮) for what is needed less often. The menu is there only when it holds something. Wide: it stays in view while the emails scroll. Narrow: it is at the top, below "All threads".
- **Email header**: what answers that email. A reply icon and a ⋮ menu, both with a spoken name that says whose email it is. They only choose the email; the form opens at the end of the thread.
- **End of the thread**: every reply and forward form, after the last email and above the reply bar, in the order of the emails, then the internal note form. An open form never moves. The first line of a reply or forward says which email it is about: sender and time. Never a floating window. Nothing while it is closed.
- **Reply bar**: at the end of the thread, one slim box "Reply to <name>…" with labelled buttons beside it. It answers the newest received email that takes a reply, also when our own or automatic emails follow it. It stays while forms are open. Only on the last page of a long thread. A thread nobody can answer, such as one with only our own emails, still has it with Internal note alone.
- **Between the emails**: internal notes, each a yellow card at its time, with the words "Internal note", its author and its time.

An email has one reply and one forward at most, each with its own draft. Asking opens the form, scrolls to it and puts the focus in it; asking again goes to the open form and keeps its text. The button that was pressed shows the loading. A form that closes gives the focus back to the button that opened it.

## Built

| Action              | In the list                | In the thread                                                                        | Wide and narrow                                            | Who                                                                    |
| ------------------- | -------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| New email           | Button above the list      | –                                                                                    | Wide: the form opens beside the list. Narrow: its own page | Who may reply, with `canCompose`                                       |
| Switch view         | Tabs above the list        | –                                                                                    | Same; a tab closes the open thread                         | Inbox and Done: everyone. Mine: who may reply. Sent: with `canCompose` |
| Search              | Field above the rows       | –                                                                                    | Same; a search closes the open thread                      | Everyone. Readers do not find threads with only sent mail              |
| Reply               | –                          | Reply bar: the box. Header of each received email no loop guard caught: the icon     | Same                                                       | Who may reply                                                          |
| Reply all           | –                          | Reply bar: button. Email header: ⋮ menu. In an open reply, only when it adds someone | Same                                                       | Who may reply, with `canCompose`                                       |
| Forward             | –                          | Reply bar: button. Header of every received email: ⋮ menu                            | Same                                                       | Who may reply, with `canCompose`                                       |
| Internal note       | –                          | Reply bar: button, last. The note is a card between the emails                       | Same                                                       | Who may reply. Readers see the cards                                   |
| Delete a note       | –                          | On the card, with a confirmation                                                     | Same                                                       | Its author, while they may reply                                       |
| Attach files        | –                          | In the reply form (and the new email form)                                           | Same                                                       | Who may reply, with `canAttach`                                        |
| Assign              | Assignee's name on the row | Thread header                                                                        | Same                                                       | Who may reply. Readers see the name                                    |
| Done, Reopen        | "Done" on the row in Mine  | Thread header; Done only on the last page, once the thread has a received email      | Same                                                       | Who may reply. Readers see the state                                   |
| Mark read           | Bold with a dot until read | Happens on opening the last page                                                     | Same                                                       | Everyone, each for themselves                                          |
| Mark unread         | –                          | Thread header, "More" menu. Leads back to the list. Not on a done thread             | Same                                                       | Everyone, each for themselves                                          |
| Members and sharing | – (on "All mailboxes")     | –                                                                                    | Full page, without the list                                | Managers                                                               |

## Planned, not built and not shown

| Action        | In the list                                                      | In the thread                           | Wide and narrow | Who                           |
| ------------- | ---------------------------------------------------------------- | --------------------------------------- | --------------- | ----------------------------- |
| Archive       | –                                                                | Thread header, "More" menu, beside Done | Same            | Who may reply                 |
| Delete        | –                                                                | Same menu, last. Moves to the trash     | Same            | Who may reply                 |
| Spam          | –                                                                | Same menu                               | Same            | Who may reply                 |
| Saved drafts  | "Draft" on the row; drafts of new emails in a tab after Sent     | The form opens again where it was left  | Same            | Who wrote it                  |
| Notifications | One switch per Mailbox, above the list beside the Mailbox's name | –                                       | Same            | Everyone, each for themselves |

Core already moves threads to archive, spam and trash and lists them ([spec](./spec.md#folders)); only the page is missing.

Acting on several threads at once is not planned. It would need a checkbox before the row's link and a bar in place of the tabs.
