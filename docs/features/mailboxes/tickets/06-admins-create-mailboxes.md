# 06: Platform admins create Mailboxes

**Status:** done (#9976, #9990).

Platform admins (not Organization owners or admins) create, connect and disconnect at `/admin/mailboxes` ([spec](../spec.md#provisioning)). `--reconcile` only releases a claim; connecting then runs every check. Refusals say why, and failed attempts are not rate-limited.
