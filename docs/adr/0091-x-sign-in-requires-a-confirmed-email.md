# ADR 0091: X sign-in requires a confirmed email

- Status: Accepted
- Date: 2026-12-02
- Relates to: [ADR 0025](0025-better-auth-1-7-account-identity.md), [ADR 0049](0049-email-codes-replace-magic-links.md), [ADR 0050](0050-password-sign-up-proves-the-address.md)

Sokosumi uses Better Auth’s built-in `twitter` OAuth provider for X sign-in. A new Sokosumi user needs either an email X confirms or an address they prove with Sokosumi’s existing email code. When X omits a confirmed email, Core keeps the authenticated X profile in an expiring pending sign-up and creates the user and X sign-in link in the transaction that accepts the code. That prevents a synthetic or unconfirmed address from becoming a Sokosumi account.

On 2026-12-03, Andreas chose automatic linking for parity with Google and Microsoft. Better Auth first checks the X subject and signs in its linked owner, even if X now reports a different email. For a new link, X’s `confirmed_email` must match a verified Sokosumi address. The callback then links X and signs in the existing user. A claimed or missing X email cannot authorize an automatic link.

X confirms the address once and never re-checks it. Someone with an X account that still reports a recycled address, or someone who takes over the X account, can gain access to the linked Sokosumi account. Andreas accepted that risk.

A person can also connect X from Account Settings with a verified local address, even when X reports a different address or none. The browser completing the callback must have a live session for the account that started it, including on previews. The local email and profile stay intact. A new user gets X’s display name and avatar. The X handle lives only on the linked sign-in account.

The X consent screen shows post-read access because X requires `tweet.read` and `users.read` for `GET /2/users/me`. Core requests those scopes and `users.email`, uses the token for the identity endpoint, and discards it afterwards. Project social publishing continues to use its existing separate authorization. [X identity endpoint scopes](https://docs.x.com/x-api/users/get-my-user#scopes)

Core enables the provider when `X_CLIENT_ID` and `X_CLIENT_SECRET` are set. Preview uses the existing production OAuth proxy, so the preview callback works once the production Core deployment supports X. Run [`scripts/setup-x-sign-in.sh`](../../scripts/setup-x-sign-in.sh) to configure the X app and deployment targets.
