# Mailbox actions and where they live

Every action has one place. Check this table before adding one. "Wide" means the page has room for the list and the thread side by side; "narrow" shows one of them at a time.

## Places

- **Above the list**: what concerns the whole Mailbox. The view tabs (Inbox, Mine, Done, Sent) and New email.
- **List row**: state only (unread, caution, done, assignee). The row is one link, so it holds no buttons.
- **Thread header**: what concerns the whole thread. Subject, assignee, Done or Reopen. Wide: it stays in view while the emails scroll. Narrow: it is at the top, below "All threads".
- **Under an email**: what answers that email.
- **End of the thread**: the actions of the newest received email, also when our own emails follow it.

## Built

| Action              | In the list                | In the thread                                                                   | Wide and narrow                                                         | Who                                                                    |
| ------------------- | -------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| New email           | Button above the list      | –                                                                               | Wide: the form opens beside the list. Narrow: its own page              | Who may reply, with `canCompose`                                       |
| Switch view         | Tabs above the list        | –                                                                               | Same; a tab closes the open thread, and asks first when a draft is open | Inbox and Done: everyone. Mine: who may reply. Sent: with `canCompose` |
| Reply               | –                          | Under each received email no loop guard caught; for the newest, at the end      | Same                                                                    | Who may reply                                                          |
| Reply all           | –                          | In the open reply form, only when it adds someone                               | Same                                                                    | Who may reply, with `canCompose`                                       |
| Forward             | –                          | Beside Reply, under every received email                                        | Same                                                                    | Who may reply, with `canCompose`                                       |
| Attach files        | –                          | In the reply form (and the new email form)                                      | Same                                                                    | Who may reply, with `canAttach`                                        |
| Assign              | Assignee's name on the row | Thread header                                                                   | Same                                                                    | Who may reply. Readers see the name                                    |
| Done, Reopen        | "Done" on the row in Mine  | Thread header; Done only on the last page, once the thread has a received email | Same                                                                    | Who may reply. Readers see the state                                   |
| Mark read           | Bold with a dot until read | Happens on opening the last page                                                | Same                                                                    | Everyone, each for themselves                                          |
| Members and sharing | – (on "All mailboxes")     | –                                                                               | Full page, without the list                                             | Managers                                                               |

## Planned, not built and not shown

| Action        | In the list                                                      | In the thread                                                                                        | Wide and narrow | Who                           |
| ------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------- | ----------------------------- |
| Internal note | –                                                                | End of the thread, beside Reply and Forward; the note is a card between the emails, in its own color | Same            | Who may reply                 |
| Search        | A field between the tabs and the rows                            | –                                                                                                    | Same            | Everyone                      |
| Archive       | –                                                                | Thread header, in a "More" menu after Done                                                           | Same            | Who may reply                 |
| Delete        | –                                                                | Same menu, last, with a confirmation                                                                 | Same            | To decide                     |
| Spam          | –                                                                | Same menu                                                                                            | Same            | Who may reply                 |
| Mark unread   | –                                                                | Same menu                                                                                            | Same            | Everyone, each for themselves |
| Saved drafts  | "Draft" on the row; drafts of new emails in a tab after Sent     | The form opens again where it was left                                                               | Same            | Who wrote it                  |
| Notifications | One switch per Mailbox, above the list beside the Mailbox's name | –                                                                                                    | Same            | Everyone, each for themselves |

Acting on several threads at once is not planned. It would need a checkbox before the row's link and a bar in place of the tabs.
