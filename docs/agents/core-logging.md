# Core logging (evlog)

Required when the matching pointer in [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) applies: adding or changing a log, a warning, an error event, or a cron's event.
Paths are relative to `apps/core/` unless stated otherwise.

[Sokosumi evlog constraints](#sokosumi-evlog-constraints) below override this generated evlog block wherever they disagree (HTTP error responses use `@/helpers/error`, not `createError`; no `log.audit` without a ticket).

<!-- evlog:start -->
## Logging with evlog

This project uses [evlog](https://evlog.dev). Follow these rules when you add or change logging.

**One wide event per operation.** A request, a job, a user action — each produces exactly one
event carrying everything about it. Not one log line per step.

- Get the request logger with `c.get('log')` or `useLogger()` from `evlog/hono` inside a route handler.
- Add context as you learn it: `log.set({ user: { id, plan }, cart: { items, total } })`.
- Group related fields into objects. Never flat abbreviations like `{ uid, n, t }`.
- Never pass a raw body — `log.set({ user: body })` leaks passwords. List fields explicitly.
- Do not time anything by hand; the duration is computed when the event emits.
- `log.debug()` is for step detail and is stripped from production builds.

**Errors are structured, never bare.**

```ts
throw createError({
  message: 'Payment failed',
  status: 402,
  why: 'Card declined by the issuer',
  fix: 'Use a different payment method',
  internal: { correlationId },   // drains only — never reaches the client
})
```

Never `throw new Error(...)`. Never `console.error(e); throw e` — use `log.error(e)`.
When the same error appears in three or more places, promote it to `defineErrorCatalog()`.

**Sensitive actions get an audit trail.** Call `log.audit({ action, actor, target, outcome })`
on anything that changes permissions, money, or personal data. Audit entries are never sampled.

**Never log** passwords, tokens, API keys, full card numbers, or session JWTs. Redaction is on
in production, but it is a safety net — not a substitute for choosing the fields yourself.

Check coverage with `npx @evlog/cli map --no-write`. Diagnose setup with `npx @evlog/cli doctor`.
Deeper guidance is in the `review-logging-patterns` skill — read it before a logging change.
<!-- evlog:end -->

## Sokosumi evlog constraints

The evlog block above is the generic convention. This app narrows it:

- Wide events come from Hono `evlog()` middleware (`src/lib/evlog.ts`, mounted in `src/index.ts`). Do not add per-handler `useLogger()` / `log.set` unless a ticket asks for a hot-path field.
- Do **not** use `createError` from evlog in HTTP responses. The public envelope is `error` / `message` / `kind` / `meta.requestId` via `@/helpers/error`.
- Redaction (`CORE_REDACT` in `src/lib/evlog.ts`) runs before console output and every drain, in every environment: it first turns the event into bounded, acyclic JSON data (cut at 16 levels, cycles marked), then masks bearer tokens, IBANs, card numbers, emails, IPv4 addresses, phone numbers and JWTs (Core's copies of evlog's built-ins, in evlog's order) and env secrets by value as Sentry's `beforeSend` does; evlog's `secrets` built-in replaces values under keys ending in `password`, `secret` or `token`. Anything below the depth limit is replaced, never passed through. It is a net, not a reason to log a raw body.
- Identity is already on the event (auth/workspace middleware + `createAuthMiddleware` in `src/lib/evlog-better-auth.ts`). Cookie identify is `user.id` / `userId` and masked `user.email` (`session: false`, `fields: ["id", "email"]`). Skip `/auth/**`, `/sync/**`, and any request with an `Authorization` header (bearer / API key / coworker / orchestrator).
- Do **not** add `log.audit` unless a ticket asks for an audit trail (see `build-audit-logs`).
- Skills: `apps/core/.agents/skills/review-logging-patterns`, `build-audit-logs`, `analyze-logs`. `analyze-logs` reads `.evlog/logs/`; this app drains to stdout and Sentry Logs, not the filesystem.
- Do not run `evlog agents` at the repo root. Re-run from `apps/core` with `--no-skills`. It writes the `evlog:start` block into `apps/core/AGENTS.md`; move that block here.
- CLI is a Core devDependency (`@evlog/cli` 0.13.0). From Core: `pnpm exec evlog map --json --no-write`, `pnpm exec evlog doctor`. Do not add a CI map gate until the CLI credits Hono `app.use(evlog())`.

### Where Core logs go

Core production code logs warnings and errors through evlog, never `console`. The only `console` line left is the local development banner in `src/index.ts`. Biome's `noConsole` enforces this: it is an error in `src/**`, the runner included, and off for `*.test.ts`, `src/test/**` and `scripts/**` (`apps/core/biome.json`). The banner's `biome-ignore` is the only one; do not add another.

- **Inside a request, cron routes included:** on the request's wide event, from `tryUseLogger()`: `log.error(…)`, `logCoreWarning(log, …)`, or a field with `log.set(…)`.
- **After the response (`waitUntil`) and in background work:** a standalone event from `createCoreLogger({ operation, …context })`, then `log.emit()`. The request's event is already emitted; anything set on it there is dropped.
- **Outside any request** (startup checks in `config/env.ts`, the `soko-bot-runner` process): a standalone `createCoreLogger` event too. `config/env.ts` imports `@/lib/evlog-init`, which starts the logger before the first check runs: modules that read the environment while loading run it before `src/index.ts`'s own code.

  The runner calls `initCoreLogger()` itself. The sandbox has no Sentry, and the runner's output goes to the sandbox's stdout, which nothing reads. So the runner hands its supervisor a diagnostic over IPC (`reportRunnerEvent`), and the supervisor carries it in its immediate failure report (`POST /v1/soko-bot-runtime/turns/{turnId}/fail`, `diagnostic`).

  Core logs it once per turn, before it stops the sandbox: the report that fails the turn claims the live turn's `runnerDiagnosticAt` in the same locked transaction that appends `turn.failed` (an atomic update on the turn row, which outlives the session's events), so no duplicate can settle the turn in between. A cancelled, settled or already claimed turn logs nothing.

  Supervisor and Core check it with the same `runnerDiagnosticSchema`. A diagnostic is an event name from `RUNNER_LOG_EVENTS` (`src/lib/soko-bot/runner-log-events.ts`, where Core owns the words) plus closed-set fields, never text, because user code in the sandbox can call `/fail` too. A new runner event gets an entry there.
- **Code that runs both ways** (a service a route awaits and a cron also runs): `recordCoreError` / `recordCoreWarning` from `@/lib/evlog` write on the request's event while it is live (`tryUseLiveLogger`) and emit a standalone event otherwise. Known background work stays standalone even while its request is live, because `waitUntil` work starts before the request's event is emitted. Start any `waitUntil` work that reaches mixed-context code inside `runAsBackgroundWork` (`src/routes/sync/handler.ts` for every cron sync, the chat mention dispatch in `src/routes/v1/chats/rooms`): `tryUseLiveLogger`, and with it `recordCore*` and the library loggers, returns no request logger there. Call `emitCoreError` / `emitCoreWarning` directly only for an event that is standalone by design.

Put IDs in id-named fields (`id`, `taskId`, `taskIds`, `workspace_id`): redaction keeps a valid UUID whole only there, and masks its digit runs as card or phone numbers anywhere else, messages included.

One standalone event per operation: a run's counts go on one event at its end; a failure that the run survives is its own error event with the context of that item (`src/services/stripe-customer-sync.service.ts`).

Every cron run sends one such event from `handleSyncRequest` (`operation: "cron_sync"`): its lock key, outcome, duration and lock release, and the error a sync throws.

The handler starts the run with `runAsBackgroundWork(…, { syncRunId })`, so every standalone event the run causes (`createCoreLogger`, `emitCore*`, `recordCore*` and the library loggers, in its services and in background work it starts) carries the same `syncRunId`; overlapping runs keep their own, and events outside a run have none.

Each route declares that error's detail: `{ errorDetail: "cause" }` only when every call it makes carries ids, counts, dates and enum values (a Prisma validation error quotes its call's arguments, so a write of registry, catalog, customer or other external text rules it out), else `{ errorDetail: "safe-fields" }` (the default). `captureExternalServiceError` takes the same `errorDetail`, also `safe-fields` by default. `cause` is only for Core's own database calls whose arguments are ids, counts, dates and enum values. A provider API response is untrusted, and its SDK copies the response's message into the error it throws, so a provider call never opts into `cause`.

A cron route puts its counts there with `context.log.set({ result })` and a warning it survives with `logCoreWarning(context.log, …)`; its own events get `syncRunId` without passing it. It never logs a "started" or "completed" line.

### Understandable events

Every warning or error Core logs answers three questions, built on evlog's structured error:

- `message`: what happened, one plain sentence, no ids or raw error text.
- `why`: the cause, when known, as a fixed sentence Core writes ("Gmail rejected marking the mail as read"). Never a provider's or library's error text such as `getErrorMessage(error)`: that text goes only into `cause`, where redaction runs.
- `fix`: what to do, only when someone can act on it. `link`: a runbook, only when one exists.
- Raw detail (ids, stack, provider response) goes in event fields, in `cause`, or in `internal`; never in `message` or `why`.
- Mail and message content: for an error that can quote a mail, message or prompt (Composio mail tools, chat dispatch, unfurls, AI calls on user text), log only provider, operation and status code, never the error text or a response body: no `cause`, and `failure: messageSafeErrorFields(error)` from `@/lib/safe-error-fields` as a field. It keeps only names, codes, statuses and operations from Core's own allowlists, and never throws.

On `/auth/*`, a Better Auth warning or error with `Error` arguments logs at warn when each argument of that type is a `StateError` without a cause and with code `state_mismatch` (including expired state) or `state_security_mismatch`. A warning or error without an `Error` argument moves to info only when the response is a 3xx without a new session cookie and its `Location` matches the origin and path of the configured `errorURL` or the error URL Better Auth validated at sign-in and parsed from OAuth state. The `Location` must have a single allowlisted `error` query parameter. A successful redirect that issues no session cookie can also meet this rule, such as account linking to an error page with an allowlisted `error`.

An error is `log.error(createError({ message, why, fix, link, cause, internal }), fields?)`, or on a standalone event `emitCoreError(context, { message, why, fix, cause }, fields?)`.

A warning is `logCoreWarning(log, { message, why, fix, link, cause, details }, fields?)` from `@/lib/evlog`, or `emitCoreWarning(context, warning, fields?)`, which keeps each warning's `why`, `fix`, `cause` and `details` under the event's `warnings`. `fields` merge at the event's root, so when one event can hold several warnings of the same kind (a lookup per account), put each one's ids and failure fields in its `details`.

Pass the caught error as `cause` as it is; a rejected string is kept as an `Error`. Tests read it with `causeMessage(entry.cause)` from `@/test/core-log`.

`betterAuthLogger` and `composioLogger` in `src/lib/evlog-library-logs.ts` apply their severity rules, remove URL queries and fragments, and tag messages with their `source`. They write to the request's wide event while it can still take writes (`tryUseLiveLogger`) and emit a standalone event otherwise.

A test that builds its own Better Auth or Composio instance passes the same logger; a file that configures Composio's process-wide SDK logger calls `restoreComposioSdkLoggerAfterFile()` from `@/test/composio-sdk-logger`, which puts back the level and sink the file found.
