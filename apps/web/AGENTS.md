# Sokosumi Web App Agent Guidelines

## App-Specific Architecture

**Framework**: Next.js 16 App Router with React 19.3 Server Components
**Location**: `apps/web/` directory within the pnpm workspace
**Key Directories**: The live tree is `src/`. Conventions that still match: `src/app/` (routes), `src/components/` (Shadcn + Radix), `src/lib/` (three-layer services/actions/utils, including `src/lib/auth/`), `src/hooks/`, `src/contexts/`. Also `src/config/`, `src/i18n/`, `src/queries/`, `src/middleware/` (auth helpers). The Next.js 16 request interceptor is `src/proxy.ts` (`export async function proxy`), not `middleware.ts`.

Outside `src/`: `agents/image-studio/` is the Project image studio's eve agent. `withEve()` in `next.config.ts` builds it as a service inside this deployment at `/eve/image-studio/v1/*`, so its model credential and its Core origin are this project's environment. See [image studio deployment](../../docs/image-studio/deployment.md).

## Working on Web

- Use Server Components by default. For route structure, server actions, wire DTOs, client effects and lint rules use [conventions](web-reference.md#app-specific-conventions).
- Core owns data. For auth, DTOs, caching, navigation, mutation refresh, optimistic UI, Stripe and i18n use the matching [boundary notes](web-reference.md#app-specific-gotchas). Never speculate about payment success.
- For new pages, actions or translations see [examples](web-reference.md#common-patterns). For UI see [Web UI](../../docs/agents/web-ui.md).

## App-Specific Testing

- [Commands](web-reference.md#app-specific-commands), [shared test workers and console guards](web-reference.md#app-specific-testing), [browser login](web-reference.md#browser-automation). Follow root verification rules.

## Agent skills

When implementing or reviewing UI in this app, load only the skills whose trigger below matches the change, and follow them. Read them by path even when a root-started session does not list them. Do not invent parallel UI rules.

- [`.agents/skills/better-ui/`](.agents/skills/better-ui/) for polishing a surface or icon: border radius, optical alignment, shadows, icon states
- [`.agents/skills/better-typography/`](.agents/skills/better-typography/) for setting or reviewing how text renders: type scale, spacing, wrapping, truncation
- [`.agents/skills/better-colors/`](.agents/skills/better-colors/) for building or changing a palette or color token, measuring contrast
- [`.agents/skills/better-accessibility/`](.agents/skills/better-accessibility/) for keyboard and focus behavior, ARIA, accessible names, forms, screen-reader announcements, motion, zoom
- [`.agents/skills/better-layout/`](.agents/skills/better-layout/) for grouping, alignment, reading order, responsive structure, room for translated text
- [`.agents/skills/better-writing/`](.agents/skills/better-writing/) for interface copy: labels, errors, empty states, confirmations
- [`.agents/skills/better-interface/`](.agents/skills/better-interface/) for one ranked report on a screen, flow, or whole interface
- [`.agents/skills/interface-review/`](.agents/skills/interface-review/) for the interface problems a branch, PR, or uncommitted change introduced (user-invoked)
- [`.agents/skills/explain-interface/`](.agents/skills/explain-interface/) for how a site, effect, or animation was built, from a URL or screenshot (user-invoked)
- [`.agents/skills/variant/`](.agents/skills/variant/) for several variants of one component to pick from (user-invoked)
- [`.agents/skills/break/`](.agents/skills/break/) for a component under every scenario that can reach it, on a temporary page (user-invoked)
- [`modern-web-guidance`](../../.agents/skills/modern-web-guidance/) (root skill) – run its `search` first for any HTML, CSS, or client-side platform API (dialogs, popovers, forms, view transitions, CWV); the `better-*` skills above judge the design, this one picks the current platform feature

## Additional Rules

- [Avoid re-exports](../../.cursor/rules/avoid-re-exports.mdc) – import entity types from `@sokosumi/core-client` or `@/lib/types/core-dto`; import Better Auth session types (`Session`, `SessionUser`, `SessionRecord`, `Account`) and other approved pure helpers from `@sokosumi/utils` directly; no passthrough files. See [Core DTO boundary](web-reference.md#core-dto-boundary).
- [Utils vs database helpers](../../.cursor/rules/utils-vs-database.mdc) – import `@sokosumi/utils` from client components; web never imports `@sokosumi/database`
- [Whole pixels](../../.cursor/rules/whole-pixels.mdc) – no fractional `px` on a layout or border length; guard `src/lib/utils/__tests__/src-walk-guards.test.ts`
- [Effects](.cursor/rules/effects.mdc)
- [Translations](../../.agents/skills/translations/) – next-intl cleanup and locale parity
- [Locale-safe formatting](.cursor/rules/i18n-formatting.mdc) – `useFormatter` / `getFormatter`; avoid bare `toLocaleString()` in client components

## References

- [Root AGENTS.md](../../AGENTS.md) - Comprehensive monorepo guidelines
- [Next.js App Router](https://nextjs.org/docs/app)
- [Next-intl Documentation](https://next-intl.dev/)
- [Shadcn UI Components](https://ui.shadcn.com/)

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
