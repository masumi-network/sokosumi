# Core external services

Required when the matching pointer in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) applies.
Paths are relative to `apps/core/` unless stated otherwise.

## File/Blob Resources

- Files have different behaviors based on `origin`:
  - `INPUT` files require `fileUrl` (uploaded to storage)
  - `OUTPUT` files require `sourceUrl` (external URLs from agent results)
- Files are scoped to users and jobs
- Always verify user ownership before returning file data
- Do not fetch the same public Blob URL on every request. Vercel's firewall answers a burst of server reads of `*.public.blob.vercel-storage.com` with `403` and `x-vercel-mitigated: challenge`, while curl from the same machine still gets `200`, so the value vanishes now and then without an error. Cache reads of content-addressed files (`readDesignMdContent` caches by URL) or store the derived value in the database.

## Composio tools

- Read a toolkit's real contract from the API before coding against it, not from Composio's docs or a summary of them: those miss tools and get casing and units wrong. `GET https://backend.composio.dev/api/v3/tools?toolkit_slug=<slug>&limit=500&toolkit_versions=latest` lists the tools, and `GET …/api/v3/tools/<SLUG>?toolkit_versions=latest&version=latest` gives `input_parameters` and `output_parameters`. Without `toolkit_versions=latest` the list is an old base set. Make test fixtures match `output_parameters`.
- Composio's tool search returns a tool only when it has every word of the query. `listIntegrationTools` searches word by word after a miss; do not answer an empty search with "no such tool".
- A `run_integration_tool` result never proves the owner's request happened (`externalActionReceipt`), so the answer says "I couldn't confirm". An owner request that is common and needs many calls (marking all of Slack read) gets a native path that does the whole job in one call and returns counts, like `update_emails` with provider `slack`, not a loop of generic tool calls or a background run.

## Stripe

- Stripe throws `resource_missing` for an id it does not have, including one that exists only in the other mode (test or live). A read that takes a Stripe id from the caller answers it with `notFound` (`isStripeResourceMissing` in `src/helpers/stripe-error.ts`); uncaught it is a 500 any caller can trigger (SOKOSUMI-CORE-7V).

## Untrusted HTTP replies

- Node's HTTP parser accepts any three-digit status and reason phrases that `new Response` refuses, and a throw inside a request or stream listener ends the process (SOKOSUMI-CORE-7J). Build the `Response` inside `try`/`catch` and reject the promise, as `responseFrom` callers in `packages/net/src/ssrf-fetch.ts` do.
- An MCP `tools/call` request goes out at most once, and once sent every failure is UNKNOWN with its operation key, not `SokoBotRefusedUnsentError` (`McpCallOutcomeUnknownError` in `apps/core/src/clients/mcp.client.ts`), whatever the server answered: a timeout, reset, malformed reply, any HTTP error, a 401 or a JSON-RPC refusal. Each exception for answers that looked like refusals let a duplicate through. The owner settles a write that is UNKNOWN under the bot's reply in Web, through `POST /v1/soko-bots/me/uncertain-actions/{actionId}` (`soko-bot-uncertain-action.service.ts`): `RAN` replays the call instead of sending it and settles its spend, `DID_NOT_RUN` frees its key and releases its spend. Only a write whose dispatch finished and recorded FAILED/UNKNOWN with an `errorKind` can be settled, checked in the same conditional update. A PENDING row, or one the retry path aged into FAILED, may still send, and freeing it let a retry send the write twice. A 401 on the call is stopped before the client can sign in again and resend it. Only a connection that never came up on any hop is refused (`isSsrfRequestUnsent` from `@sokosumi/net`: DNS, refused or blocked address), as are sign-in, metadata and handshake failures before the call. Core calls the server with `maxRetries: 0`.
