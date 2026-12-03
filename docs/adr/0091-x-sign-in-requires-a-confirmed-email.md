# ADR 0091: X sign-in requires a confirmed email

- Status: Accepted
- Date: 2026-12-02
- Relates to: [ADR 0025](0025-better-auth-1-7-account-identity.md), [ADR 0049](0049-email-codes-replace-magic-links.md), [ADR 0050](0050-password-sign-up-proves-the-address.md)

Sokosumi uses Better Auth’s built-in `twitter` OAuth provider for X sign-in. A new Sokosumi user needs either an email X confirms or an address they prove with Sokosumi’s existing email code. When X omits a confirmed email, Core keeps the authenticated X profile in an expiring pending sign-up and creates the user and X sign-in link in the transaction that accepts the code. That prevents a synthetic or unconfirmed address from becoming a Sokosumi account.

On 2026-12-03, Andreas decided that Continue with X for a confirmed email matching an existing Sokosumi account offers a one-time email code. Core binds the pending link to the X subject, the local user and address, and the initiating browser across both direct and preview callbacks. It expires with the email-code TTL. Web shows the masked address and requests the code through the existing captcha- and rate-limited send endpoint. Only a code issued for that link can complete it. Checking the code, consuming the pending link, signing in and connecting X commit together.

A person who connects X under Connections still needs a live session for the account that started the link, including on previews. That account needs a verified local email, which lets the person connect X even when the X email is different or missing. X stays outside the trusted providers and does not change the local email or profile when connected. A new user gets X’s display name and avatar. The X handle lives only on the linked sign-in account. Returning logins use X’s stable subject.

The X consent screen shows post-read access because X requires `tweet.read` and `users.read` for `GET /2/users/me`. Core requests those scopes and `users.email`, uses the token for the identity endpoint, and discards it afterwards. Project social publishing continues to use its existing separate authorization. [X identity endpoint scopes](https://docs.x.com/x-api/users/get-my-user#scopes)

Core enables the provider when `X_CLIENT_ID` and `X_CLIENT_SECRET` are set. Preview uses the existing production OAuth proxy, so the preview callback works once the production Core deployment supports X. Run [`scripts/setup-x-sign-in.sh`](../../scripts/setup-x-sign-in.sh) to configure the X app and deployment targets.
