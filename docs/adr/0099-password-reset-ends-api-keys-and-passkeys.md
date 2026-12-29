# Password reset and signing out everywhere end API keys and passkeys

- Status: Accepted
- Date: 2026-12-29

A password reset and "Sign out all other devices" already ended sessions and app tokens ([ADR 0046](0046-first-party-clients-skip-consent.md)). API keys, passkeys and a waiting email change stayed. All three now end too, so after either action only the person who took it still has access.

## Decisions

- **API keys are turned off, not deleted.** The owner turns the ones they know on again under Developer, so an integration keeps its key. CMO agent tokens already work this way.
- **Passkeys are deleted.** The table has no "off" state. Nobody is locked out: the person has just set a password or is still signed in, and an email code also signs in.
- **The pages say so first.** The reset page and the sign-out dialog name what ends before the person confirms. Someone who only forgot the password and has running integrations can sign in with an email code instead.
- **A password change on the account page keeps API keys and passkeys.** The person proved the current password, and changing it is often routine. It still ends app tokens and a waiting email change.

## Considered Options

- **Keep both and send an email.** No integration breaks, but a key the person does not know keeps working until they act.
- **Delete API keys.** Simpler to explain, but every integration needs a new key after a forgotten password.
- **A checkbox on the reset page.** It asks people to judge a risk they cannot see at that moment.

## Consequences

- Integrations and scripts that use a personal API key stop after a reset until the owner turns the key on again. Coworker API keys are not a person's sign-in and stay on.
- A removed passkey can still show in a password manager, but it no longer signs in.
