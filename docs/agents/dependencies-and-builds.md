# Dependencies and builds

Read before updating a dependency, editing `pnpm-workspace.yaml`, `turbo.json`, a Vercel install command, `scripts/ci/vercel-install.mjs` or environment variables read at build or runtime. Index: [conventions](./coding-conventions.md).
Commands and backticked paths are relative to the repository root.

## Dependency updates

- **Review the resolved graph for patch-only bumps.** pnpm can remove unrelated optional peer bindings when regenerating the lockfile. If that happens, retain the existing graph and incorporate pnpm's generated records for the requested versions and their affected references. Compare the lockfile diff against the target package list and verify it with `pnpm install --frozen-lockfile`.
- **A TypeScript minor can move compiler API imports and DOM lib types.** TypeScript 7.1 dropped the `unstable/` path segment (`typescript/sync`, `typescript/ast`) and the `API.updateSnapshot` method (use `createSnapshot`), both used by `apps/core/src/test/owner-filter-guard.test.ts`, and narrowed `HTMLImageElement.crossOrigin` to exclude `""`. Bump it with a lockfile edit (version plus integrity of `typescript` and its `@typescript/typescript-*` platform packages): `pnpm update` regenerated the whole graph and moved `@better-auth/utils`, which broke Core types in unrelated ways.
- **Install on Vercel through `scripts/ci/vercel-install.mjs`, never a bare `pnpm install` in `installCommand`.** A bare install moves the virtual store into the app's directory and fails a cached filtered build with `ERR_PNPM_UNEXPECTED_VIRTUAL_STORE`. The wrapper installs from the workspace root with the virtual store pinned, and it deletes a restored `node_modules` that records another store. `turbo-remote-cache.test.mjs` and `vercel-deploy.test.mjs` pin the commands.

## Build warnings

- **A variable a build or runtime reads on Vercel is declared in `turbo.json`.** Runtime-only secrets go in `globalPassThroughEnv`; a value that changes build output goes in `globalEnv`, so it keys the cache. A variable no code in that app reads is deleted from the Vercel project instead of declared. Add each new name to the matching list in `scripts/ci/__tests__/turbo-remote-cache.test.mjs` in the same commit; `test:scripts` fails otherwise.
- **pnpm's "Packages awaiting approval" also covers agent skills a dependency ships.** Deny them under `permissions` in `pnpm-workspace.yaml` (`skills: false`); read `pendingSkills` in `node_modules/.modules.yaml` to see which.
- **Drop an optional dependency with an override of `-`** (`"pdfjs-dist>@napi-rs/canvas": "-"`); `ignoredOptionalDependencies` is deprecated.
- **No `process.exit` in a module the Edge runtime or the browser imports.** Throw instead.
