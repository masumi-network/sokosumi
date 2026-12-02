# Core HTTP API review against MDN

Hand-off report. Last updated: 2026-12-02.

Core's `/v1` API (945 operations on `main` at the time of writing) follows the [MDN HTTP reference](https://developer.mozilla.org/en-US/docs/Web/HTTP) (which summarizes RFC 9110) on almost every point. Three MUST-level rules are broken. Each is fixable in one shared place, not route by route. To keep new routes on the standard, the plan below uses three layers: a written rule, Biome GritQL plugins, and one OpenAPI contract test.

Why MDN: Mozilla has no HTTP API design standard of its own. Its [WebAPI design guidelines](https://wiki.mozilla.org/WebAPI/DesignGuidelines) cover browser JavaScript APIs and point to the [W3C Web Platform Design Principles](https://www.w3.org/TR/design-principles/). MDN's HTTP reference is the Mozilla source that applies to a REST API.

## How it was measured

- grep over `apps/core/src/routes/v1/**` (tests excluded) on `origin/main`.
- The three draft Grit rules below, run with Biome 2.6.8 over the same files and over a fixture with one violation per rule.
- Nothing was run against a live Core. Findings 1, 2 and 6 come from reading the code.

## Already compliant

- **Envelope.** Success bodies use `data` + `meta` (`helpers/response.ts`). Errors use `error` / `message` / `kind` / `meta`, written by the global handler (`helpers/error-handler.ts`). Only internal machine surfaces call `c.json` directly: `routes/v1/soko-bot-runtime/index.ts` (11 calls) and `routes/v1/webhooks/tasks/files/uploaded.ts` (1).
- **Status codes.** 422 for schema validation (`defaultValidationHook` in `src/lib/hono.ts`), 204 from `empty()`, 409 for concurrency conflicts, 429 with `Retry-After`.
- **Paths.** Every segment is lowercase kebab-case.
- **Error helpers.** No call to `notFound(…)`, `forbidden(…)` and the rest is missing its `throw`.
- **Methods.** 373 GET, 349 POST, 92 DELETE, 66 PUT, 61 PATCH, each used for its intended purpose.

## Gaps

| #   | Rule (MDN / RFC 9110)                                                                                                                     | Core today                                                                                                                                        | Recommendation                                                                                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A 401 MUST carry `WWW-Authenticate` ([MDN 401](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/401))                   | The `/v1` 401s thrown in `src/middleware/auth.ts` (5 call sites) send no challenge. Only the MCP routes and the 403 `insufficient_scope` set one. | In `helpers/error-handler.ts`, default `WWW-Authenticate: Bearer` on every 401 that has no challenge of its own. One line plus a test.  |
| 2   | A known path with the wrong method gets 405 + `Allow` ([MDN 405](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/405)) | 404 `route_not_found` (`src/index.ts`). The Apple app reads that kind as "update the app", which is the wrong message here.                       | In `mainApp.notFound`, answer 405 with `Allow` when the path exists under other methods. Needs a new error kind, not `route_not_found`. |
| 3   | A 426 MUST carry `Upgrade` naming a protocol ([MDN 426](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/426))          | 426 `client_update_required` means "Apple build too old" (`src/middleware/apple-client-minimum-build.ts`, ADR 0053).                              | **Keep it.** Installed builds depend on it. Record it as a deliberate exception.                                                        |
| 4   | A 201 normally carries `Location` ([MDN 201](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/201))                     | 56 `created()` calls, none set `Location`.                                                                                                        | Skip. Generated clients read `data.id`. Record it as a deliberate exception.                                                            |
| 5   | A 422 means the request was not processed                                                                                                 | `unprocessableWithData` answers 422 after a committed side effect: `tasks/[id]/events/post.ts`, `tasks/[id]/x402-payments/post.ts`.               | Review those two routes. Low priority.                                                                                                  |
| 6   | A POST that creates a resource answers 201                                                                                                | `admin/vendors/post.ts` creates a row and answers 200.                                                                                            | One-line fix.                                                                                                                           |
| 7   | GET is safe                                                                                                                               | `chats/invitations/[id]/get.ts` marks a stale invitation `EXPIRED` on read.                                                                       | Acceptable: idempotent, and it only records elapsed time. Note it in the standard.                                                      |

Out of scope: there are no conditional requests (`ETag` / `If-Match`) on the 66 PUT and 61 PATCH routes, so two concurrent saves can overwrite each other. Revisit when a real lost update shows up.

## Plan

Three small PRs, in this order.

### PR 1: written standard and central fixes

- Add an "HTTP semantics" section to `docs/agents/core-route-patterns.md`, which `apps/core/AGENTS.md` already requires before any `/v1` change. List the rules above and the exceptions for 426, `Location`, and lazy expiry on GET.
- Fix gaps 1, 2 and 6, with tests.

### PR 2: Biome GritQL plugins (code shape)

Same mechanism as `apps/web/biome-plugins/named-clock-formats.grit`. Put the files in `apps/core/biome-plugins/` and load them from `apps/core/biome.json` in an override scoped to `src/routes/v1/**`, excluding `*.test.ts` (the Biome 2.6.8 config schema accepts `plugins` in overrides). Exempt the two internal surfaces with a `biome-ignore` that says why, or narrow the override `includes`.

Results of the drafts below on current `main`:

| Rule                   | Fixture                                                        | Current `/v1` violations             |
| ---------------------- | -------------------------------------------------------------- | ------------------------------------ |
| `no-raw-json-response` | fires                                                          | 12, all on the two internal surfaces |
| `no-bare-error-helper` | fires                                                          | 0                                    |
| `kebab-case-paths`     | fires on `/designMd/{taskId}`, silent on `/design-md/{taskId}` | 0                                    |

`no-raw-json-response.grit`:

```grit
language js

// Route responses go through ok/created/empty so every body has the data/meta or error/meta envelope.
`$c.json($args)` where {
  $c <: `c`,
  register_diagnostic(span=$c, message="Use ok(), created() or empty() from @/helpers/response, or throw an error helper. c.json() skips the API envelope.")
}
```

`no-bare-error-helper.grit`:

```grit
language js

// Core error helpers return an HTTPException; a call without `throw` does nothing.
JsExpressionStatement(expression=$call) where {
  $call <: `$fn($args)`,
  $fn <: or { `badRequest`, `unauthorized`, `paymentRequired`, `forbidden`, `notFound`, `conflict`, `gone`, `payloadTooLarge`, `unprocessableEntity`, `tooManyRequests`, `internalServerError`, `badGateway`, `upgradeRequired`, `serviceUnavailable`, `integrationNotConfigured` },
  register_diagnostic(span=$call, message="Error helpers return an HTTPException. Write `throw` before the call.")
}
```

The list matches the exports of `apps/core/src/helpers/error.ts` on 2026-12-02. A new helper must be added here too.

`kebab-case-paths.grit`:

```grit
language js

// URL path segments are lowercase kebab-case; {params} may be camelCase.
`createRoute($options)` where {
  $options <: contains `path: $path`,
  $path <: r"\"(?:.*/)?[a-z0-9-]*[A-Z_][^/{}]*(?:/.*)?\"",
  register_diagnostic(span=$path, message="Route paths use lowercase kebab-case segments, e.g. /design-md, not /designMd or /design_md.")
}
```

Gotcha: Grit regexes must use non-capturing groups `(?:…)`. A capturing group fails with `regex pattern matched 2 variables, but expected 0`.

### PR 3: OpenAPI contract test (what Biome can't see)

Biome works one file at a time, so it can't compare a route's OpenAPI declaration with its handler or with other routes. Add `apps/core/src/routes/v1/http-semantics.openapi.test.ts`, modelled on `cmo-lock-responses.openapi.test.ts`. It walks the in-memory OpenAPI document and checks that:

- GET never declares 201 or 202.
- DELETE declares 204 or 200.
- Every 4xx and 5xx response uses the error schema.
- Every authenticated operation declares 401.
- Any operation with a request body or query declares 422.

Operations that break a rule today go on an allowlist in the test. The allowlist may only shrink.

## Open questions for Andreas

- Is a 405 + `Allow` response (gap 2) worth a new error kind for the Apple client, or should wrong-method requests keep answering 404 under a kind other than `route_not_found`?
- Should the two internal surfaces be exempted per call (`biome-ignore`) or per file (override `includes`)?
