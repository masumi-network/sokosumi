# ADR 0097: Sign in with Claude for CMO.xyz's MCP server

- Status: Accepted
- Date: 2026-12-17
- Relates to: [ADR 0045](0045-cmo-signs-in-through-core-oauth-provider.md), [ADR 0088](0088-dedicated-cmo-mcp-server-with-polar-first-registration-and-skills.md), [ADR 0091](0091-x-sign-in-requires-a-confirmed-email.md)

A founder who adds the CMO.xyz connector in Claude can pick "Continue with Claude" ([Anthropic: sign-in from your connector](https://platform.claude.com/docs/en/manage-claude/oauth-apps/sign-in-from-your-connector)). Claude then sends `idp_hint=claude` to Core's OAuth provider. Core signs the person in at Claude's OIDC provider, finds or creates their account, shows CMO's consent page, and returns the code to Claude. Only CMO.xyz's MCP server offers this: Sokosumi's `/mcp` does not.

## Decisions

- **A generic OIDC provider.** `claude` is a Better Auth `genericOAuth` provider (`getClaudeProviderConfig` in `apps/core/src/lib/auth-social-providers.ts`). It reads discovery from `https://identity.anthropic.com/users/.well-known/openid-configuration` and uses PKCE S256 and `openid email profile`. It is a confidential client that sends `client_secret` in the body. Core checks Claude's ID token against its JWKS (`iss`, `aud`, `exp` and `nonce`). Better Auth 1.7.30 registers generic providers as social providers, so sign-in uses `/sign-in/social` and the callback is `{Core}/auth/callback/claude`. Core never asks for `offline_access`, and the identity hooks drop any scopes a caller adds. The provider is on only when `CLAUDE_SIGN_IN_CLIENT_ID` and `CLAUDE_SIGN_IN_CLIENT_SECRET` are set.
- **X's account rules (ADR 0091).**
  - Core looks up the Claude `sub` first.
  - Claude is not a trusted provider. A new `sub` with `email_verified: true` links to a verified account with that address, compared with A–Z lowercased only, as Claude requires.
  - If `email_verified` is absent, Core keeps the identity in a pending sign-up, and the person proves an address with the email code. Proving the address Claude reported signs in to that address's account, which is Claude's "log in once" rule, and links Claude to it. Proving any other free address creates an account. Proving another address that already has an account is refused.
  - The pending sign-up reuses X's names on the wire (`x_email_required`, `xAttempt`, `xSignUpAttempt`, `x-sign-up:` rows), because Web and stored rows already use them. A proof cookie per provider names the provider.
- **Terms before the account exists (pending sign-up, chosen by Francis on 2026-12-17).** Core never creates a Claude account at the callback. Every new Claude identity is parked as a pending sign-up, as X's unconfirmed ones are, and the callback sends the person to the sign-in page with the signed request and `xAttempt`:
  - `error=claude_terms_required` when Claude confirmed the address. Web shows CMO's terms with "Create account". That button posts `xSignUpAttempt` and the signed `oauth_query` to `POST /auth/claude/sign-up`, which creates the account and its Claude link and starts the session. The OAuth provider then continues to the consent page.
  - `error=x_email_required` when it did not. Web shows the terms with the email code.

  Web's terms step (`ClaudeTermsSignUp`) is CMO-branded and shows only for a `cmo:mcp` request. Log in offers "Continue with Claude" only when that request comes from Claude's connector (its `redirect_uri` is `https://claude.ai/api/mcp/auth_callback` or the claude.com one) and Core reports `claude` on `/auth/social-providers`. Until the Console app is Active, only its test users can sign in with Claude, so other MCP apps' users would get a button that fails.

  The endpoint needs the callback's proof cookie, takes each attempt once, and refuses an address that gained an account in the meantime (`x_account_exists`). Web counts the sign-up on that page, as it does for email-code sign-ups.
- **Only the subject is stored.** The account row keeps the `sub`. Core drops Claude's access token, refresh token and ID token, which hold the address and name. Deleting the user cascades to the account row, so the `sub` goes with the account. That meets the Linked Identity Terms' 30-day rule.
- **`idp_hint=claude` counts only for CMO.xyz** (`apps/core/src/lib/auth-claude-idp-hint.ts`). It needs the `cmo:mcp` scope, a CMO MCP resource and the provider switched on. Anything else ignores it.
  - **Claude sign-in starts at once.** If the person has no session, Core redirects straight to Claude instead of to the sign-in page. It goes through `/sign-in/social` with the signed request, the same path Web's buttons use, so the callback resumes the request.
  - **Once per Claude request.** Core keys each Claude request by the hash of its `client_id`, `redirect_uri`, `state` and `code_challenge`. Starting the Claude sign-in reserves a `claude-idp-hint:started:` row for that key. The reservation is atomic (Better Auth's `reserveVerificationValue`), so a second or repeated attempt gets the normal sign-in page, with the signed request still attached. Web never acts on the hint.
  - **The consent page always shows.** The hint proves nothing about who sent the request, so Core adds `consent` to the prompt. Accepting removes `consent` and resumes `/oauth2/authorize` through every hook, so Core skips the request whose URL is `/oauth2/consent`. Without that skip, the page would loop. With `prompt=none`, the added `consent` makes Better Auth refuse the request instead of answering it silently.
  - **Claude's 30 minutes.** The first time Core sees a Claude request, it reserves a `claude-idp-hint:seen:` row. Every later step of that request checks the row's time, including the resume after sign-in and the consent answer. Past 30 minutes, Core sends the person to its error page (`error=claude_request_expired`) instead of back to Claude. Each hop's own 10-minute expiry restarts, so those expiries alone would not bound the chain. Both rows last a day, then the expired-verification purge deletes them.
- **Previews** use the production Console app through the OAuth proxy, as X does. Every app gets its own pairwise `sub`, so a second app would split identities. The Console app lists production Core's callback only. `scripts/setup-claude-sign-in.sh` walks through the Console setup.

## Not yet

- **First and last name.** Claude sends one `name`. A two-word name fills both fields. One word, or no name (then the part of the address before the `@`), leaves the last name to onboarding, as a Google account without `family_name` does.
- **Email-code page copy.** On CMO.xyz the pending sign-up page wears CMO's look and names neither Claude nor X: X's button shows on that Log in too, and the redirect does not say which provider sent the person. Naming Claude and prefilling the address Claude reported need Core to pass both. Until then the page also counts the sign-up as X's.
- **No unique index on Claude subjects.** X has a partial unique index on `account.accountId`. Claude relies on Better Auth's lookup, so two first sign-ins for one `sub` that race could both link.
