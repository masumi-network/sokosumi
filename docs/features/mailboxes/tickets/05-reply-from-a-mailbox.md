# 05: Reply from a Mailbox

**Status:** done (#9981).

Plain-text reply to one inbound email, to one target the person saw ([spec](../spec.md#replies), T11, T14). The target is fetched when Reply is clicked. No `Auto-Submitted` header: a person wrote the reply. Draft state lives in `mailbox_email`, so there was no migration.
