# Recovery emails

Spec: [`docs/features/cmo-recovery-emails.md`](../../../docs/features/cmo-recovery-emails.md). Phase 1 covers three steps of hiring, phase 3 a founder who stopped opening CMO; `cmo-v40` and later only.

**Cuso does**

- When hiring stops at a step, emails the person who hired him, on his own: a strategy written but not approved (1 hour, then 2 days), a strategy approved but no plan paid (2 hours, 24 hours, 3 days), a plan paid but no social account connected (24 hours, 3 days, 7 days). After hiring, while his posts go out but the hirer hasn't opened CMO or used him through CMO MCP (Claude, Cursor, Codex) for 14 days, he emails at day 14 and day 28, then stops; a visit or an MCP use starts the count again.
- Core starts one turn per email with a brief: the step, which email it is, and the facts (the strategy sentence and cadence; the networks and first pieces; the network with the most waiting posts, their count and the first day; for a founder who stopped opening CMO, the posts out in the last 14 days, the best of them with the numbers Results ranks it by, and the first thing that needs them, if any). Cuso writes the subject and body with `write_owner_email`, in his words, about their business, under 150 words, and takes another angle than the earlier emails of the step. The last one asks what stopped them.
- Core checks the email before it leaves and sends it back once with the reason (over 150 words, Sokosumi, an em dash, a link or bare address, a number not in the facts); a second refusal drops it, and nothing he calls after that sends. A turn that ends without the email is logged as dropped. Core adds the one button to the step and sends it from his inbox, so a reply reaches him like any email.
- A recovery turn at checkout runs although he is paused there, and costs nothing (free hiring); the others are paid from the Project's credits, like any rhythm, and none is written when nothing pays for it. After it is sent, he says in one line in his chat what he emailed about.

**Never:** to anyone but the hirer, for a test copy, an archived Cuso, a Cuso whose turn nothing pays for (a failed payment, Tester credits used up), an unverified address, or a person who turned them off; at night (09:00 to 18:00 in his time zone); more than one recovery email a person a day; once the step moved.

**The owner should see:** a short email from Cuso about their business with one button to the step that waits, a line in the chat saying what he emailed, and his answer in the thread when they reply.

**Missing today:** steps before the strategy (signed up, Brand Brain not confirmed, SOKD-784). An MCP client that never comes back for a new token after its first 15 minutes shows no use, so its founder can still get the quiet-month email. The quiet-month email names posts to approve or posts that didn't go out, not networks still to connect. Cusos on versions before `cmo-v40` send none, so the default must move to `cmo-v40` for new hires to get them. The "approved month" facts carry the cadence and first pieces, not the smallest plan that makes it.
