# 02: One shared Mailbox receives mail and its roster reads it

**Status:** done (#9926, #9961, #9966, #9969, #9979).

Tables, webhook handler with caps and sender checks, the access guard, organization-exit cleanup, the operator script, and a plain-text thread list and thread.

Changed while building:

- No per-email sender mark, only the thread-wide caution (#9961). Threads page by size.
- A reserved address can be registered with `--allow-reserved "<why>"`, never Cuso's (#9966).
- Mailboxes is its own navigation section (#9969).
- `MAILBOX_ALLOWLIST` is gone (owner, 2026-12-22, #9979).
