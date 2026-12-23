# 07: Close a Mailbox for good

**Status:** done (#9991).

Platform admins close at `/admin/mailboxes` with a reason ([spec](../spec.md#provisioning), T13). Disconnect stays the way to keep the inbox. `/sync/mailboxes` only warns about an unfinished close: a cron cannot recheck the admin before an irreversible delete. A deleted Organization's Mailboxes are not closed automatically.
