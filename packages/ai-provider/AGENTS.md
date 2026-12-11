# AI Provider Package Agent Guidelines

`@sokosumi/ai-provider`: Vercel AI SDK `LanguageModelV4` provider for Sokosumi chat (`createSokosumi`). Talks to a coworker agent's Responses API over HTTP. Web does not depend on this package.

## Key Conventions

- Core owns the factory call (`getSokosumiProvider()` in `apps/core/src/lib/sokosumi-ai-provider.ts`). Do not construct a provider in routes or services.
- The provider only talks to Coworkers. Core calls OpenRouter through `@openrouter/ai-sdk-provider`, not through this package.
- `createSokosumi` takes no options. Coworker base URL, slug, and user/org ids are call options (`SokosumiProviderCallOptions`).
- Extend the existing language-model / stream mapping. Do not add a parallel provider next to this one.
- Keep Coworker request and stream behavior in this package; Core supplies call options.

## Don't

- Import this package from Web
- Call `createSokosumi` in a route or service instead of `getSokosumiProvider()`
