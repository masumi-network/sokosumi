# Soko Bot Package Agent Guidelines

`@sokosumi/soko-bot`: shared Soko Bot **contracts** (capabilities, persona, memory, tool schemas, versions, wire types, the `SokoBotRuntime` port). Not a runtime and not a deployable.

The loop runs in each bot's Vercel Sandbox (`apps/core/src/soko-bot-runner`), which calls Core at `/v1/soko-bot-runtime`. Evaluation runs stay in-process (`apps/core/src/lib/soko-bot/in-process-runtime.ts`). Core implements the port and owns data, classification, context packets, schedules, memory writes, and Task/Job mutations under `apps/core/src/lib/soko-bot/`. Web imports this package for admin scenario-lab and product copy that must stay aligned with capabilities, not to run the bot. There is no `apps/soko-bot`.

## Key Conventions

- Change a capability in this package together with its tool schema, description, and Core handler. The package test locks schema/description keys to `SOKO_BOT_CAPABILITIES`.
- Keep Prisma, HTTP, and the agent loop in Core. This package stays Zod/types/constants.
- `SokoBotRuntime` is the seam. Swap adapters in Core; do not add a second contract package.
- A change to a prompt, skill, tool, version or model is measured with the evals before it merges, and a new tool gets an eval case (`scenarios.ts`); see [evals](../../docs/agents/evals.md).
- Cross-module contract tests live in `src/__tests__/`. A checker only tests call goes in `src/__tests__/support/`, not in `src/index.ts`; `tsconfig.build.json` keeps `src/__tests__/` out of `dist` while `typecheck` still covers it.

## Don't

- Recreate `apps/soko-bot` or a separate Eve/Vercel deployable
- Put database access or HTTP handlers in this package

## Decisions

- [ADR 0007](../../docs/adr/0007-soko-bot-eve-runtime.md): Core is the control plane
- [ADR 0043](../../docs/adr/0043-soko-bot-runs-in-per-bot-sandboxes.md): the loop runs in per-bot sandboxes
