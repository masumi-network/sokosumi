# Database Package Agent Guidelines

> **Purpose**: This document provides guidelines for AI agents working on the `@sokosumi/database` package. For comprehensive monorepo guidelines, see the [root AGENTS.md](../../AGENTS.md).

## Package Overview

**Package Name**: `@sokosumi/database`
**Purpose**: Shared database layer providing Prisma client factory, repositories, helpers, and types
**Runtime**: Node.js 26.x
**Location**: `packages/database/` within the pnpm workspace

Use the [entry points](database-reference.md#entry-points) for imports and [conventions](database-reference.md#key-conventions) for repository changes, IDs and migrations. For Prisma generation or stale types see [commands](database-reference.md#package-specific-commands) and [troubleshooting](database-reference.md#troubleshooting).

## Best Practices

### ✅ Do

- New Core data access uses direct Prisma; Network models are reached only through a Network scope (see [core AGENTS](../../apps/core/AGENTS.md#network-scope); shared models: `import prisma from "@/lib/db/prisma"`)
- Keep repositories for package consumers / legacy Core services that still use them; pass Prisma client explicitly
- Import types from the main export (`@sokosumi/database`) in Core and server packages
- Use database helpers for Prisma-backed domain logic (job status, credit buckets); use `@sokosumi/utils` for credit conversion

### ❌ Don't

- Import `@sokosumi/database` from the web app
- Put business logic in repositories
- Access generated files directly
- Use default exports in repositories
- Re-export `@sokosumi/utils` symbols from database helpers

## Migrations

For schema, trigger or migration changes follow [the per-set workflow](../../docs/agents/migrations.md#add-a-migration) and [release rules](database-reference.md#migrations). Choose `shared` or `network` from `prisma/network-tables.json`. Append a folder beside the selected baseline. Keep applied SQL and `source.json` unchanged.

For [a local database without Neon](database-reference.md#migrations), `prisma:apply-baselines` builds an empty database from both complete histories. Only the Core build uses the guarded production deploy.

## Prisma skills

This package is Prisma 7 (`package.json`). CLI reference: [`.agents/skills/prisma-cli/`](.agents/skills/prisma-cli/). Connection setup and repair for the installed version: [`.agents/skills/prisma-orm-setup/`](.agents/skills/prisma-orm-setup/). Driver-adapter work: [`.agents/skills/prisma-driver-adapter-implementation/`](.agents/skills/prisma-driver-adapter-implementation/).

## Additional Rules

- [Utils vs database helpers](../../.cursor/rules/utils-vs-database.mdc) – pure shared types/parsers live in `@sokosumi/utils`; DB resolution stays in helpers here

## References

- [Root AGENTS.md](../../AGENTS.md) - Comprehensive monorepo guidelines
- [Prisma Documentation](https://www.prisma.io/docs)
- [Repository Pattern](https://martinfowler.com/eaaCatalog/repository.html)
