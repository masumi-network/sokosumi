# CMO app

CMO is the product at cmo.xyz (see **CMO** and **Sign in with Sokosumi** in [GLOSSARY.md](../../GLOSSARY.md), and [ADR 0045](../../docs/adr/0045-cmo-signs-in-through-core-oauth-provider.md)). This app is its own Next.js deployment at app.cmo.xyz, not part of Web. The public landing and legal pages at www.cmo.xyz are [`apps/cmo-website`](../cmo-website/AGENTS.md).

- **Company.** CMO.XYZ belongs to Sumico, Inc., not utxo AG. Name Sumico, Inc. wherever the product names its company. "utxo AG" in eval cases, fixtures and Core is a customer and a workspace, not the owner; leave it.
- **Own components.** Build every component inside `apps/cmo`; Web's components stay Web's.
- **Nothing opens or names Sokosumi.** The owner works with Cuso in CMO, so a reply, receipt, card or link never leads into Sokosumi or names its features (Content Studio, Tasks, Files). Core strips links into Sokosumi from a Cuso reply (`withoutSokosumiLinks` in `@sokosumi/utils`, applied in `buildActionResponse`), and the chat applies it again when it renders (`renderInline`), which also covers older messages. What Cuso did on a request shows as his own message (`RequestNote`), flat and in his words. Guards: `action-response-cmo.test.ts` in Core runs every receipt on a Cuso turn, "renderInline" in `cmo.test.tsx`, and the persona test in `packages/soko-bot/src/__tests__/cmo.test.ts`. Sign in with Sokosumi is the one place the name belongs.
- **Actions for the client app are server action references.** Every function in the `actions` that `src/app/home.tsx` hands `<LazyCmoApp>` or `<LazyOnboardingFlow>` must be a `"use server"` export or its `.bind(null, …)`. An inline arrow (`() => requestStrategy(projectId)`, #7677) passes typecheck and every unit test, then breaks every signed-in page in production ("Functions cannot be passed directly to Client Components"). `src/app/client-actions-guard.test.ts` refuses it.
- **Chunks.** The app and hiring load on their own chunks (`LazyCmoApp` in `components/app/cmo-app-entry.tsx`, `LazyOnboardingFlow` in `components/onboarding/flow-entry.tsx`), and so does every page but Today and the chat (`components/app/view-chunks.tsx`, from `@sokosumi/lazy-chunk`): the page an address opens renders on the server, `ViewLink` warms a page on pointer, touch or focus, and the app warms the rest in turn once idle. A new page joins `VIEW_CHUNKS`; import it from `view-chunks.tsx`, never straight into `cmo-app.tsx`. A DOM test that renders or opens one of those pages loads the chunks first: `vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"))`, then `await nextDynamicLoaded()` and `await preloadViewsInTurn()` in `beforeAll` (see `plan-change.dom.test.tsx`). Without it, a test whose first render is such a page sees only its loading frame (the lead, no page body; `strategy-page`), and a test that navigates to one sees the previous page kept on screen until the chunk is in (Today stays after Settings is picked in More; `tab-bar`), whenever the `import()` loses the race with `act()` (December 2026). Assert something only the page's own body renders, so a page that never loaded fails.
- **Written for non-marketers.** Everything an owner reads, in the app and from Cuso, is for a founder who is not a marketer: plain words, the brand, the buyer and the concrete action, one number per fact. Rules and the banned-word list are in [`DESIGN.md`](DESIGN.md) under Voice and tone.
- **Poll only while the tab is visible.** Every poll from the app renews CMO's access token, and Core reads the newest CMO access token as the last time the founder opened CMO (`lastCmoVisit`; the recovery emails count from it). A timer that refreshes data skips hidden tabs and catches up on `visibilitychange` (`seo-page.tsx`); hiring keeps a slow hidden poll only until the founder is hired (`onboarding/flow.tsx`). Guards: the hidden-tab tests in `seo-page.dom.test.tsx` and `onboarding.dom.test.tsx`.
- **Submit buttons.** Use `SubmitButton`; it shows the loading bar and keeps the pressed button focused.
- **Claude plugin.** [`apps/cmo-plugin`](../cmo-plugin/README.md) is the CMO.xyz plugin for Claude: the `mcp.cmo.xyz` connector plus `/cmo:hire` and `/cmo:briefing`. Its `name` (`cmo`) never changes; release by raising `version` in `.claude-plugin/plugin.json`. It bundles no skills, because chat and Claude Code load them from the server (SOKD-817). Every file in it ships, so none may name Sokosumi. Run `claude plugin validate apps/cmo-plugin` after a change; `plugin.test.mjs` checks the same in CI, and that every `cuso_*` tool it names is registered in Core.

## Product rules by task

Use the matching section of the [product reference](product-reference.md):

- [Brand and design](product-reference.md#brand), [mascot](product-reference.md#mascot), [Cuso artwork](product-reference.md#cusos-poses), [signed-out pages](product-reference.md#signed-out), [terminology](product-reference.md#words) and [language](product-reference.md#languages).
- Hiring and [Brand Brain](product-reference.md#brand-brain), [approval and monthly production](product-reference.md#approval), [strategy and measurement](product-reference.md#strategy), [Today](product-reference.md#today), [progress](product-reference.md#progress) and [scheduling](product-reference.md#time-zone).
- [Competitor monitoring](product-reference.md#competitors), [ads](product-reference.md#search-ads), [landing pages](product-reference.md#landing-pages), [SEO](product-reference.md#seo), [social posts](product-reference.md#social), [connected accounts](product-reference.md#accounts) and [TikTok](product-reference.md#tiktok).
- [Server boundaries](product-reference.md#server), [read-only Projects](product-reference.md#projects), [top-ups](product-reference.md#top-ups), [subscriptions](product-reference.md#subscriptions), [chat outputs](product-reference.md#chat) and [Cuso versions](product-reference.md#versions).
- [Test copies](product-reference.md#test-copy) and [local Core setup](product-reference.md#run-cmo-locally-against-a-local-core).

## Expected flows

- **Expected flows.** [`user-flows/`](user-flows/README.md) holds what an owner does with Cuso and expects, per channel; [`agent-flows/`](agent-flows/README.md) holds what Cuso does on his own, per channel. They are the spec for CMO's daily flow tests (CodePat logs each run with screenshots in Sokosumi Tasks). A change that alters what an owner does or sees, or what Cuso does by himself (a new channel, a tool, a step, a removed gap), updates the matching flow files and their README's state column in the same PR; a new kind of work adds a flow. Keep each file short: who, rough steps, what they expect, what is missing today.
- **Evals.** A change to how Cuso behaves (his skills, prompts, tools, version or model, or Core's checks on his plan and posts) runs the CMO evals before it merges, and new Cuso behaviour ships on a new Cuso version. See [evals](../../docs/agents/evals.md).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
