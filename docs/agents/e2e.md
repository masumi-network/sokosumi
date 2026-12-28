# Browser tests

Required before writing, converting or running a Vitest Browser Mode test (`*.browser.test.*`) or anything in `apps/web/e2e/`. Paths are relative to the repository root.

## Pick the runner

- **Vitest in Node or happy-dom** (`*.test.ts(x)`): logic, rendering, state and events. happy-dom has no layout or CSS, so a size, position, overflow, scroll or animation assertion there measures nothing.
- **Vitest Browser Mode** (`*.browser.test.ts(x)`): one component with the app's CSS in real Chromium and WebKit, for anything measured: geometry, truncation, scrolling, hit testing, keyboard focus, animation, touch. It takes seconds where the matching journey took minutes. It cannot see server composition: a mounted list could not catch a second list replacing the Suspense fallback on the Chats server page (#9706). For the Chats route keep both the server-page test (`apps/web/src/app/(app)/chat/__tests__/chats-page-progressive-rooms.test.tsx`) and the e2e journey.
- **Playwright Test journey** (`e2e/*.spec.ts`): a flow across routes, sessions or server data. Keep auth, routing, server composition and full-page touch flows here. Write new journeys as specs. All legacy Vitest journeys (`e2e/*.test.ts`) have been ported or deleted.

Prove regression guards, converted tests, and tests for money, auth or data loss with a mutation, once, on the final version ([conventions](./testing.md#testing-guidelines)).

## Vitest Browser Mode

Install engines once with `pnpm --filter web exec playwright install chromium webkit`, then run `pnpm --filter web test:browser`. CI runs every file in both engines in `Test Web browsers (advisory)`.

- **Mock nothing you measure.** `setup.browser.ts` loads `globals.css`. Open the real Radix popover or dialog and await `animation.finished`; read real keyframes. No layout or animation mocks, no fixture server, no retries.
- **Stub only what cannot run in a browser**, such as a server action that imports Node `crypto`. Browsers seal module namespaces, so use `vi.mock(path, { spy: true })` and keep the module's other exports real.
- **External requests fail the test.** Setup blocks every other origin and fails on any blocked request. Serve a picture through a command in `vitest.browser.config.mts`.
- **Wait on a condition** (`findByRole`, `expect.poll`, `animation.finished`), never a sleep or a `force: true` action. `scripts/ci/__tests__/web-e2e.test.ts` rejects one-line `waitForTimeout` and `setTimeout(resolve, ms)` sleeps and `force: true` in Playwright action options; review catches other shapes. A sleep whose subject is time passing (renders during a slide, a grace period after touch, a click guard with no visible end) is marked `// elapsed-time: <reason>` on the line above.
- **Converting keeps every assertion.** Same cases, viewports, locales and exact matches; an exact `getByText` that becomes a regex or a narrower disabled check is a weaker test.
- **Types.** Keep `vitest/browser` imports in files covered by `tsconfig.browser.json`. Loading those types before jest-dom rejects `toHaveTextContent(/re/)` with TS2345. Web's `typecheck` checks both projects separately.
- **Runner.** Web's Vitest is a separate pnpm variant (its peers include the browser provider). Scripts load `vitest/node` from Web: the root runner with Web's matchers broke `rejects.toThrow` in happy-dom.

### Traps

- **Root font size.** WebKit's default root measured 13px on a Mac (16rem was 208px). When an assertion depends on rem, set a 16px root in the test and restore it after each case.
- **Clicks off screen.** Playwright scrolls a control into view before clicking. Linux WebKit once lost a click on a row low in a seven-row fixture (cause unconfirmed). Mount only the case's own element and assert the click reached it.
- **Touch.** Name the file `*.touch.browser.test.ts(x)` for the iPhone 15 touch context. Resizing the viewport alone keeps desktop hover. For a tap in the test iframe, use Playwright's bounding box in main-frame coordinates. TanStack caches its iOS check at import, so an iPhone user-agent case lives in its own file.
- **Shared state.** Browser contexts share storage and keyboard modality across cases. Setup clears local and session storage before each case.
- **Images.** WebKit cancels a decode when `src` changes. Wait for the final source's `complete` and a positive `naturalWidth`.
- **Keyboard.** WebKit's Tab skips buttons; press `Alt+Tab`.
- **Fast animations.** A 200 ms slide can end before the next frame on a loaded runner. Read its keyframes in the same `ResizeObserver` delivery that starts it.
- **Virtualized transcript.** The newest row can sit at the live edge while older rows still use estimated heights. For the 40-message history fixture, wait for the loading boundary to mount and measurements to settle before recording a baseline. Keep first-frame room-switch sampling separate.
- **Frame sampling.** A state update made outside an event can commit more than one `requestAnimationFrame` later on a loaded runner. Count frames from the one whose DOM shows the new state, keyed on a marker other than what the test asserts; do not drop a fixed number of frames.
- **Dependency scan.** Keep `optimizeDeps.entries` pointed at both test extensions, or Vite reloads during the first run.

## Playwright Test journeys

Run `E2E_BASE_URL=http://localhost:3000 pnpm --filter web exec playwright test --grep @smoke` against production builds of Web and Core, built and started with their package scripts as the [nightly](../../.github/workflows/web-e2e.yml) does (`turbo run build --filter=web --filter=@sokosumi/core`, then `pnpm --filter @sokosumi/core start` and `pnpm --filter web start`). On Next dev the overlay intercepts clicks and extra hydration errors fail journeys. Build Image Studio separately before `next start`, or Eve fails to load. The advisory nightly runs the suite in shards, one worker each; every shard builds Web and Core and has its own Postgres, Redis and Blob directory. A test that passes only on retry is listed as flaky in the job summary, and its shard uploads the report and traces. Pull requests that touch `apps/web/e2e/`, the Playwright config or the journey workflows also run `Web journeys (changed)` (advisory) on the same stack ([shared workflow](../../.github/workflows/web-e2e-journeys.yml)). `scripts/ci/select-changed-journeys.mjs` runs the specs Playwright's `--only-changed` lists, up to five. When that list is empty (config, `global-setup.ts` or workflows only) it runs `fixtures.spec.ts` and `smoke.spec.ts`. When it is longer, it runs the changed spec files if there are one to five, the same two defaults if there are none, and nothing above five (the nightly covers them). A change that only deletes runs nothing. A change to shared page chrome (the `page-chrome` filter in `.github/js-paths-filter.yml`) runs the whole suite in four shards, because no spec imports it.

For signed-in journeys import `test` from `./fixtures.ts` and request `signedInPage`. Point `CORE_APP_BASE_URL` at the same hostname as Web and `DATABASE_URL` at a disposable local `soko_e2e` database. Before starting the stack, check that `apps/web/.env` and `apps/core/.env` name no remote database: `pnpm env:bootstrap` can copy one from the main checkout. Keep credentials and session state in memory, and real email signup in onboarding.

### Fixtures and seed data

- Each test seeds its own owner and Organization, signs in by API and leaves cleanup to database teardown. Seed with the `seed*` helpers in `fixtures.ts`; load the Node seed at runtime, because a static import pulls database BigInt literals into Web's ES2017 typecheck.
- `test.use({ owner })` names the user, activates the Organization or adds a teammate (`teammatePage`). `seedPlaywrightUser` creates a personal Workspace and the `Test Studio` Organization; an only-Organization journey (blocked deletion) sets `owner: { organization: true, personalWorkspace: false }`.
- The seeded Organization has zero credits. A journey that needs credits, an invite link or a vendor grant signs up instead (`createSeededMailbox`, `signUpWithSeededOrganization`), as does one that exercises `/setup` pages. A sign-up stack needs the Soko Bot and `COMPOSIO_API_KEY` settings in the nightly's `env`; without a key setup silently skips the connect step.
- Disposable databases have no Coworkers: call `seedCoworker()` or `seedChatCoworker()`, or set up a Soko Bot. `New direct message` shows section labels (`People`) only when two sections have entries.
- Web caches the agent catalog for all users. `global-setup.ts` seeds the catalog agent before the first test, so no shard reads an empty catalog; `seedCatalogAgent()` returns its name. No server answers for that agent, so the fixture excuses its input-schema 422 only.
- Name a Task in the composer, so the test needs no naming service.

### Local stack limits

- **Redis.** The nightly runs a `redis:7-alpine` service container and sets `REDIS_URL`, so `POST /v1/exports/leases` works. Local stacks without Redis get 503 from `/api/tasks/tag-suggestions` (stub it in the spec, not in the fixture) and `/v1/exports/leases`. Background tagging and its status line need the worker; unit tests cover them (`task-tags.test.tsx`, `task-tags.test.ts`).
- **Vercel Blob.** The nightly and local stacks run Core with `apps/core/scripts/e2e-local-blob.mjs` and set `EVAL_LOCAL_BLOB_DIR` plus a placeholder `BLOB_READ_WRITE_TOKEN`, reusing the evals' on-disk stand-in (`apps/core/src/lib/evals/local-blob.ts`). `signedInPage` routes browser requests to the stand-in host from the same directory, so `POST /v1/drive/files`, chat uploads and `DESIGN.md` round trips work without real Blob tokens. For Projects, assert upload results on the Brand card itself: a page-wide "Ready" match passes after a failed upload.
- **No Puppeteer Chrome.** The nightly Playwright container does not install Puppeteer's Chrome, so `task-result-download.spec.ts` exercises the Word export path and leaves `/api/export/pdf` untested in the nightly.
- **No Vercel analytics, Ably credentials or Gravatar.** The fixture excuses exactly those console errors and the Ably 502.
- **External hosts.** Stub third-party requests in the spec, redirects included (`www.google.com/s2/favicons` redirects to `t*.gstatic.com`).
- **Collation.** The database needs Unicode case mapping (`en_US.UTF-8` or `C.UTF-8`). Plain `C` (`initdb --no-locale`) folds only ASCII in `ILIKE`.
- **Loading shells.** Localhost SSR can flush the shell and the board in one frame despite throttling, so `assertColdBoardShell` in `tasks.spec.ts` can flake locally ("painted no loading shell"). The board shell check there is `test.fixme`: the app can keep the old page up with only a progress bar. A link that mounts late (in a menu) has no shell by the click: prefetch the route when its trigger mounts, and open the menu inside the measured navigation.
- Only `sokosumi.com` Task links become cards in chat; a `localhost` link proves nothing about the card read.

### Console and error filters

- `signedInPage` fails on console errors and browser 5xx responses the stack does not explain; every HTTP 500 fails. A journey that requests a missing record on purpose names it with `test.use({ notFound })`; other 404s fail.
- A journey that reloads may also need `withoutAblyAuthErrors`.
- A journey that goes offline drops only the `ERR_INTERNET_DISCONNECTED` / `Failed to fetch` entries recorded while offline.

### Page header and first-use pages

Nearly every page shares `PageHeader` and `PageEmpty` (`DESIGN.md`, Page header). When a locator misses, check these first:

- A workspace with nothing in a page shows only the first-use panel: no board, search, filters or header create button. The create button is in `main` ("No tasks yet" with **New task**, **Add someone** on Contacts), and it can share its name with a sidebar button, so scope it to `main`. Create a record before you search.
- The `h1` names the page. A period, a section or a card title is an `h2` or lower.
- Header search is one field drawn as an icon, named by its placeholder. It searches every list on the page.
- Tab order runs through the first header row, then tabs and filters.

### Waits and hydration

- On tablet, wait for **Search** or **Show sidebar** before branching on the sidebar.
- After **Restore** on an archived Task, or any navigation that leaves a hidden twin button behind, wait for the destination URL before clicking.
- Channel creation is two steps: the dialog title changes from `Create a channel` to `Add people to <name>`. A new Task tag is created with `Create “<name>”` (curly quotes).
- Wait for grid focus before pasting with `ControlOrMeta+V`, and scope cell assertions to `page.getByRole("grid")`.
- Scope list assertions to `page.getByRole("main")`: the hidden toaster and phone bottom nav hold lists too.
- Wait for the **More chat options** menu to finish closing before pressing `Escape`, or the menu consumes it.
- Poll `document.activeElement` for focus after a reload: `toBeFocused()` treats `<body>` as inactive.
- Core's cookie cache lets a revoked session pass for up to five minutes (ADR 0069), so poll that long.
- Derive dates such as the default weekly schedule day from the browser clock under `test.use({ timezoneId })`.

### Phone and tablet

- Use `touchBelowDesktop` for touch-only controls. In touch contexts send chat messages with **Send message**, not `Enter`.
- To reach Tasks from `/chat`: desktop rail link **Work**; tablet rail button **Work**, then link **Tasks**; phone bottom nav link **Tasks**.
- Agents: phone You page **Marketplace**; tablet **Work** panel **Agents**; desktop Chats sidebar **Soko Bots**.
- **Calendar** is on the rail above phone width; **Agenda** is a calendar view on phone and a layer under **Show** above it.
- To open the Task composer: phone **Create task** button; wider screens **Show sidebar** if collapsed, then **New task**.
- On phone `/chat` is Home; channels are at `/chat/rooms`.
- On phone the composer has **More composer options** before the textbox, so `Shift+Tab` crosses it on the way to **Message actions**.

### Product findings and `test.fail()`

- A product bug gets its own `test.fail()` test with the cause in its message, so the rest of the journey still passes and the fix turns it red. `rg "test.fail\(" apps/web/e2e` lists the open ones, such as one in `home-loading.spec.ts`.
- An overlay that intercepts a click (the subscription toast over **New project**) is a product finding: name it in the PR. Pressing `Enter` instead hides the overlap users hit.

## Legacy Vitest journeys

All legacy Vitest journeys (`e2e/*.test.ts`) have been ported to Playwright Test specs or deleted. The runner config remains only for historical reference:

```bash
E2E_BASE_URL=https://<preview-host> pnpm --filter web e2e
```

- `E2E_BASE_URL` is required. `e2e/base-url.ts` accepts only `localhost`, `127.0.0.1`, `*.preview.sokosumi.com` and `*.vercel.app`, and refuses everything else, including production and the retired Preprod hosts.
- Deploy a preview first (`/deploy mainnet` on the PR, see [delivery](./delivery.md)). Do not start local Sokosumi services for this.
- Each case signs up a new user per size with a disposable mail.tm inbox. Files run one at a time (`fileParallelism: false`) because mail.tm rate-limits bursts.
- Screenshots go to `apps/web/e2e/results/` (gitignored).

## Rules for all journeys

- In `*.test.ts`, import tests and hooks from `vitest`. Vitest cannot collect `node:test` cases.
- Use `waitForSetup` after setup or login. It accepts the same origin at `/` or `/chat`. Assert the destination screen in the journey. For an explicit Home navigation, check the exact URL with a predicate.
- Use `openSignUp`, or `rejectNonEssentialCookies` on other entry routes, for fresh visits. A saved choice or absent banner lets the journey proceed. A visible banner must dismiss successfully.
- Give each case a fresh browser context. With a saved session, give uploads a unique name per case.
- Scope wizard actions to their dialog and match “Next” exactly: Next.js dev tools also expose a button containing “Next”.
- `scripts/ci/__tests__/web-e2e.test.ts` guards runner imports, one-line sleeps and `force: true` actions in specs and Browser Mode tests, and exact-root waits written as a template or concatenation, directly or through one simple `const`. It matches names within a file and cannot distinguish scopes or follow aliases, helper calls, reassignments or computed URLs. Review those manually.
- Public pages only, or new disposable test users you create for the run (`e2e/mailbox.ts` makes one throwaway inbox per user; it stores nothing). Never a real account, real customer data or production.
- Never commit or log credentials.
- Test at public seams: the URL, what the user sees, and the console. Do not reach into app internals.
