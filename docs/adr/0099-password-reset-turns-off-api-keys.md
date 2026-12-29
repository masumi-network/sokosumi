# A password reset turns off API keys; signing out everywhere keeps them

- Status: Accepted
- Date: 2026-12-29

A password reset and "Sign out all other devices" already ended sessions and app tokens ([ADR 0046](0046-first-party-clients-skip-consent.md)). Personal API keys, passkeys and a waiting email change stayed.

## Decisions

- **A waiting email change is cancelled** by a password reset, by signing out everywhere and by a password change on the account page.
- **Only a password reset turns off personal API keys.** They are turned off, not deleted: the owner turns the ones they know on again under Developer, so an integration keeps its key. CMO agent tokens already work this way.
- **Signing out everywhere is about devices.** It keeps API keys and passkeys, and so does a password change on the account page.
- **Passkeys always stay.** Their owner removes them on the account page.
- **The pages say so first.** The reset page and the sign-out dialog name what ends before the person confirms. Someone who only forgot the password and has running integrations can sign in with an email code instead.

## Considered Options

- **End API keys and passkeys in both cases.** Signing out a device would stop running integrations, and a removed passkey cannot be restored.
- **Delete API keys on a reset.** Simpler to explain, but every integration needs a new key after a forgotten password.
- **A checkbox on the reset page.** It asks people to judge a risk they cannot see at that moment.

## Consequences

- Integrations and scripts that use a personal API key stop after a reset until the owner turns the key on again. Coworker API keys are not a person's sign-in and stay on.
- Passkeys still sign in after a reset, so someone who wants to end them removes them on the account page.
