# Utils Package Agent Guidelines

`@sokosumi/utils`: framework-agnostic shared helpers and client-safe types. Import from the package root and export new symbols from `src/index.ts`. One exception: `escapeHtml` lives in `src/html.ts` and is imported from the `@sokosumi/utils/html` subpath. `@sokosumi/utils/test-console` is the test-only console guard that Core's and Web's Vitest setup install; it imports Vitest, so nothing outside tests imports it.

## Key Conventions

- Pure TypeScript only: no Prisma, no React, no Hono, no `server-only`, no app env.
- Shared product vocabulary that both UI and server need (credit conversion, billing plan name parsers, Better Auth session types) lives here. Prisma-backed resolution stays in `@sokosumi/database/helpers`.
- Web entity DTOs and domain enum **runtime maps** come from the generated Core client, not this package. Approved Web imports and the DTO boundary live in [apps/web/AGENTS.md](../../apps/web/AGENTS.md).
- Import this package at the call site. Do not re-export its symbols from database helpers or app passthrough modules.
- After adding or changing exports, build this package so consumers that resolve `dist/` pick up the new surface.

## Do

- Add a new shared helper here when more than one app or package would use the same pure logic
- Keep credit conversion here; keep credit-bucket / billing-plan **resolution** in `@sokosumi/database/helpers`

## Don't

- Import `@sokosumi/database` from this package or from Web
- Add Prisma-shaped entity mirrors or Core OpenAPI enum maps for Web to consume
- Put request/cookie/header parsing or I/O here. Outbound webhook HTTP (`postWebhook`) lives in `@sokosumi/net`

## Additional Rules

- [Utils vs database helpers](../../.cursor/rules/utils-vs-database.mdc)
- [Shared packages](../../.cursor/rules/shared-packages.mdc)
- [Avoid re-exports](../../.cursor/rules/avoid-re-exports.mdc)
