# Recovery emails

Spec: [`docs/features/cmo-recovery-emails.md`](../../../docs/features/cmo-recovery-emails.md). Cuso writes the emails for four steps of hiring; `cmo-v40` and later only.

**Cuso does**

- When hiring stops at a step, emails the person who hired him, on his own: a Brand Brain shown but not confirmed (24 hours, then 3 days, after he saved it), a strategy written but not approved (1 hour, then 2 days), a strategy approved but no plan paid (2 hours, 24 hours, 3 days), a plan paid but no social account connected (24 hours, 3 days, 7 days).
- Core starts one turn per email with a brief: the step, which email it is, and the facts (the site, the promise, the buyer, how many competitors he found and the questions still open; the strategy sentence and cadence; the networks and first pieces; the network with the most waiting posts, their count and the first day). Cuso writes the subject and body with `write_owner_email`, in his words, about their business, under 150 words, and takes another angle than the earlier emails of the step. The last one asks what stopped them.
- Core checks the email before it leaves and sends it back once with the reason (over 150 words, Sokosumi, an em dash, a link or bare address, a number not in the facts); a second refusal drops it, and nothing he calls after that sends. A turn that ends without the email is logged as dropped. Core adds the one button to the step and sends it from his inbox, so a reply reaches him like any email.
- Turns for the Brand Brain and the strategy are free hiring, as before approval. A recovery turn at checkout runs although he is paused there, and costs nothing (free hiring); so do his answers to the first 3 replies on the checkout email's thread, while the step still waits. After it is sent, he says in one line in his chat what he emailed about.

**Never:** about a step that started before launch, after a subscription ended (Polar's emails cover that), to anyone but the hirer, for a test copy, an archived Cuso, a Cuso whose turn nothing pays for (a failed payment, Tester credits used up), an unverified address, or a person who turned them off; at night (09:00 to 18:00 in his time zone); more than one recovery email a person a day; once the step moved.

**The owner should see:** a short email from Cuso about their business with one button to the step that waits, a line in the chat saying what he emailed, and his answer in the thread when they reply.

**Not Cuso's:** a person who signed up through CMO and never hired has no Cuso, so Core sends them two fixed emails from `noreply@cmo.xyz` with a button to the hire form; see [Emailing Cuso](../user-flows/email-cuso.md).

**Missing today:** a quiet month after hiring (SOKD-785). Cusos on versions before `cmo-v40` send none, so the default must move to `cmo-v40` for new hires to get them. The "approved month" facts carry the cadence and first pieces, not the smallest plan that makes it.
