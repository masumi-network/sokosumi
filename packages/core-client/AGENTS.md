# Core Client Package Agent Guidelines

`@sokosumi/core-client`: the generated TypeScript client for Core's `/v1` API, shared by every app that calls Core.

## Key Conventions

- `src/generated/` is entirely `@hey-api/openapi-ts` output from `openapi-ts.config.ts`. Never hand-edit it; change Core's Zod/OpenAPI schemas and regenerate.
- Consumers read the compiled `dist/`: `prepare`, Turbo's `^build`, and both generate scripts rebuild it.
- `generate:snapshot` writes Core's OpenAPI snapshot (no running server) and regenerates `src/generated`. `generate` regenerates from a running Core at `http://localhost:8787/v1/openapi.json`.
- After regenerating, run `pnpm typecheck` to catch DTO drift in consumers. Do not chain typecheck into the generate script. Commit the regenerated files as-is.

## Nullable objects

Write a nullable named object as `z.union([schema, z.null()])`, never `schema.nullable()`. `.nullable()` on a named schema drops `| null` from the OpenAPI doc, so the generated type is non-null and the response transformer reads the object's dates without a guard (throws on `null`). `pnpm --filter @sokosumi/core-client test` covers the known cases; add a case when you add one.
