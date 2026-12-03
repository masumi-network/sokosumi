# Client-only inputs

Edit only canonical `prisma/**/*.prisma` and `prisma/network-tables.json`.
Run `pnpm exec tsx scripts/derive-client-schemas.ts` from this package to update
the committed header-free subsets. Candidate generation checks fresh derivation
against them and fails on drift without repairing it.

`pnpm prisma:generate` generates the existing combined client first, then prepares
`src/generated/client-inputs/{shared,network}/schema.prisma` and generates
`src/generated/prisma-{shared,network}` sequentially. These outputs are uncommitted
and covered by the existing Turbo `src/generated/**` cache output. A failed or
interrupted run is incomplete; run generation again to replace owned outputs.

After preparation, explicitly select `prisma.shared.config.ts` or
`prisma.network.config.ts` with `prisma generate --no-hints --config <config>` or
`prisma validate --config <config>`. These configs have no preparation side effect,
URL, datasource configuration or migration history. Every other command is refused.
Only default `prisma.config.ts`, full canonical `prisma/`, and its existing migration
history have migration authority. Manual `--schema` bypasses are outside this guard.

Candidates retain scalar keys and same-side relations, with crossing object
navigation removed. They have no package exports or production consumers.
Future migration configs must retain the full native-FK contract; these restricted
inputs cannot supply that contract. Runtime adoption belongs to slice 52-4.
