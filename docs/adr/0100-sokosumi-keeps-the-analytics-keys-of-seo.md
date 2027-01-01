# Sokosumi keeps the analytics keys of SEO

- Status: Accepted
- Date: 2027-01-01

SEO reads Plausible, Umami, Vercel Web Analytics and Cloudflare Web Analytics with an API key. Composio held the first three keys: the person typed the key in a Composio window, and every read went through Composio's proxy. That added a second company to each key and gave nothing back, because these providers have no OAuth app to manage. Umami was not possible at all: its address differs per customer.

Core now stores these keys itself. Google Analytics and Search Console stay with Composio, where an OAuth app and token refresh are the reason to use it.

## Decisions

- **Core stores the key encrypted.** It is one sealed value on the `seo_connection` row, encrypted the way Soko Bot keys are ([ADR 0074](0074-a-personal-soko-bot-keeps-its-own-keys-and-mcp-servers.md)), under a key derived from `BETTER_AUTH_SECRET` for this purpose only. A `keyId` column records which key wrote a row. No route returns the value, and none is logged.
- **A key is checked before it is saved.** `PUT /v1/seo/connections/{provider}/key` lists the sites of the key at the provider first. A key that fails changes nothing, so the old one keeps working.
- **Only an interactive session saves a key.** An API key or a Coworker cannot.
- **An Umami address is sealed with its key.** Neither can change without the other, so a saved key never goes to another server.
- **Core makes every provider call through `ssrfSafeFetch`**: `https://` only, no private addresses, no redirects. The address comes from a person, so the rule is not optional.
- **Each provider answers in one report shape.** Custom events and funnels are optional parts of it. `null` means that the provider has none to offer or did not answer. It never means zero.

## Considered Options

- **Keep Composio for the keys.** No migration, but no Umami, and a second company that holds a key it does not need.
- **Move Google to Core too.** It needs our own verified Google OAuth app and token refresh. Composio does both.
- **A dedicated encryption key.** See ADR 0074. `keyId` leaves that door open.

## Consequences

- A key that Composio still holds from before reads as "needs a new key". The person enters it once more. Core does not copy it.
- Rotating `BETTER_AUTH_SECRET` makes saved keys unreadable until they are saved again.
- An Umami API key can do everything its user can do. Umami has no read-only key.
- A review flags any path that returns a key, logs one, or sends one to an address other than the one sealed with it.
