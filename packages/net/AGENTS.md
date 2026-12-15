# Net Package Agent Guidelines

`@sokosumi/net`: SSRF-safe fetch for untrusted URLs (`ssrfSafeFetch`, `ssrfSafeStreamFetch`) and outbound webhook transport for operator env URLs (`postWebhook`).

## Key Conventions

- Use `ssrfSafeFetch` for any fetch whose URL is attacker- or user-controlled. Global `fetch` does not filter private/loopback/link-local addresses.
- Use `ssrfSafeStreamFetch` when the caller needs a live response body through that same filter (token/SSE streams). It does not follow redirects. Core's OpenRouter/coworker model streams use it.
- Use `postWebhook` (global `fetch`) for operator-configured webhook URLs. Do not wrap those env destinations in `ssrfSafeFetch`.
- `maxResponseBytes` is required. The client rejects omitted, zero, or non-finite caps so a caller cannot buffer an unbounded body.
- Only GET/HEAD follow redirects (max 5 hops). Each hop is re-validated. POST/PUT/etc. return the 3xx as-is.
- Returns a standard `Response`. Malformed or non-http(s) URLs throw `SsrfError`. Address-level blocks come from `request-filtering-agent` at connect time.
- `@sokosumi/net` is in `allowBuilds` so filtered Vercel installs still run `prepare`.

## Don't

- Call global `fetch` (or a raw http/https agent) for untrusted remote URLs
- Follow POST redirects in callers; this client does not, and the 3xx body is not an acceptance
