# Web UI conventions

Required when the matching trigger in [AGENTS.md](../../AGENTS.md) applies.
Commands and backticked paths are relative to the repository root unless stated otherwise.

### UI & Styling

- **Brand**: Read [`apps/web/DESIGN.md`](../../apps/web/DESIGN.md) for visual intent (tone, elevation, motion, voice) before styling. Token values live in `apps/web/src/app/globals.css`, which wins on conflict.
- **Brand direction**: The [Masumi Family brand guide](https://github.com/masumi-network/Masumi-Family-Brand-Guide) is the source of truth for brand and UI across Masumi, Sokosumi and CMO.XYZ: Iris Flower `#FF51FF` as the one primary with Neutral 950 text on it, shared neutrals, no glow or blur. `apps/web/src/app/globals.css` carries its values, so Iris is a fill only: never text or a thin mark on the page (2.67:1 on white). The one exception is the navigation progress bar (`apps/web/DESIGN.md`, **Motion**). Preview the system, rendered with our real components, at `/admin/design-system` (platform admins).
- **Page layout**: Every app page is white, holds its content in borderless light-gray panels
  (`HOLDER_CLASS` in `apps/web/src/components/ui/holder-surface.ts`), puts white bordered components on them, and fills the width: no centred
  `mx-auto max-w-*` page column, except the entry page and the chat room reading column.
  See **Page surfaces** and **Fill the width** in
  [`apps/web/DESIGN.md`](../../apps/web/DESIGN.md).
- **Components**: Use Shadcn UI and Radix UI primitives
- **Styling**: Tailwind CSS with responsive design
- **Colors**: Use semantic tokens from `globals.css`. Never a raw Tailwind palette color
  (`bg-emerald-500`, `text-gray-400`, `bg-black`), never a hex/rgb/hsl literal, and never an
  opacity modifier on a color utility (`bg-primary/55`, `border-border/40`, `bg-primary/[0.04]`).
  Use the neutral step instead (`border-border` edge, `bg-quinary` hover, `bg-muted` fill;
  green, yellow and Iris are fills only); if no step fits, add one to both theme blocks **and** bridge it in `@theme inline`,
  or the utility silently emits nothing. See
  [Color tokens](../../.cursor/rules/color-tokens.mdc).
- **Sizing**: Use `size-4` instead of `h-4 w-4`
- **Themes**: Ensure compatibility with both dark and light modes
- **Dynamic Type (iOS/macOS)**: Root rem may track Apple Dynamic Type (`-apple-system-body`); Inter stays the face; scale capped at **1.25×** (max 20px root). See `.cursor/rules/dynamic-type.mdc` and `apps/web/src/lib/utils/dynamic-type.ts`.
- **Font sizes**: Never set a literal font size in product UI: no arbitrary `text-[…]` in any unit (`text-[10px]`; `text-[0.8125rem]` is the same off-scale 13px), no `text-[length:…]` or `text-(length:…)`, and no literal `font-size`/`fontSize` in px, rem or em (`font-size: 12px`, `fontSize: "0.875rem"`, `fontSize: 14`). Use a scale step: `text-2xs` (11px, dense meta and badges only) through `text-4xl`. They are rem, so type scales with root. `apps/web/src/lib/utils/__tests__/src-walk-guards.test.ts` fails each spelling and lists the few exceptions with their reason.
- **Viewport heights**: Use `dvh` for viewport-sized shells, never `svh`, `vh`, `lvh` or `h-screen`. In an iOS home-screen web app WebKit reports `svh` off by the status-bar height, which Safari and Chromium never show. `apps/web/src/lib/utils/__tests__/src-walk-guards.test.ts` fails each spelling. Verify Web layout with [Verifying Web UI](../../apps/web/docs/verification.md).
- **Whole pixels**: Never a fractional `px` on a layout or border length (`p-[1.5px]`, `padding: 1.5px`, `border: "0.2px solid …"`). A 1x display has no half pixel, so the browser rounds a `1.5px` border to 1px on one edge and 2px on the other. Shadow radii, keyframe translations and unitless scale factors stay continuous. See [Whole pixels](../../.cursor/rules/whole-pixels.mdc).

### Key Conventions

- **URL State**: Use `nuqs` for URL search parameter state management
- **Client Components**: Limit `'use client'` usage
  - Favor server components and Next.js SSR
  - Use only for Web API access in small components
  - Avoid for data fetching or state management
- **Async Operations**: Use Suspense for async operations
- **Loading buttons**: Pass `loading` to the `Button` whose request is running; it keeps the label, icon and width and draws the sweeping bar. Confirm dialogs use `AlertDialogAction loading`; buttons `Button` cannot render draw `ButtonLoadingBar`. Two gotchas: a submit button inside `<fieldset disabled>` is natively disabled, so place it outside the fieldset; a loading button inside a Radix `…Trigger asChild` needs `disabled` on the trigger, or the menu still opens.
- **`asChild` state classes**: On an `asChild` primitive (`SidebarMenuButton asChild`), classes that must override its own `hover:`/`active:` fills go on the primitive's `className`. The primitive merges its variants with that prop through `cn()`; the Radix Slot only appends the child's classes, so both fills ship and the primitive's can win. Test against the real primitive: a mocked one cannot show the merge.
- **Data Fetching**: Follow Next.js docs for Data Fetching, Rendering, and Routing
- **Accessible names in shared components**: an ancestor with `aria-label` replaces its descendants' text, and one with `aria-hidden` removes it. An `sr-only` label inside a shared component therefore reaches only the call sites without either, so check every call site. happy-dom computes a name from `aria-label` on a roleless `<span>`, which browsers ignore, so assert the markup as well as `toHaveAccessibleName`.
- **`PopoverAnchor` instead of `PopoverTrigger`**: Radix treats the anchor as outside the content and has no trigger to return focus to. Guard `onFocusOutside` and `onPointerDownOutside` against events from the anchor, and pass an `onCloseAutoFocus` that calls `preventDefault()` and focuses the anchor, or a hotkey-opened popover closes at once and focus drops to `<body>` (`apps/web/src/app/(app)/chat/components/room-search-panel.tsx`).

## Effects

Web and CMO product code may call `useEffect` and `useLayoutEffect` only in `src/hooks/effects/`. Biome flags direct calls and aliases, and `pnpm effects:check` and CI enforce the per-file baseline described in [ADR-0075](../adr/0075-effects-live-only-in-named-hooks.md).

Use an effect only when React must keep an external system in sync, such as a browser API or a third-party widget. Before adding one, check the alternatives below and read React's [You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect) and [Separating Events from Effects](https://react.dev/learn/separating-events-from-effects).

- Compute derived values during render. Use `useMemo` for expensive calculations when needed.
- Run work triggered by a user action in its event handler.
- Reset local state with a `key` on the smallest owning subtree. A remount also resets focus, scroll, drafts, and pending or optimistic rows in that subtree (#8109), and breaks screen-reader announcements on a persistent live region (`role="status"`).
- Load data with React Query, a Server Component, or a loader.
- Subscribe to external stores with `useSyncExternalStore` when the store exposes a snapshot and subscription. During React 19 `hydrateRoot`, `useSyncExternalStore` hydrates with `getServerSnapshot` and applies the client snapshot after passive effects / post-paint, so keep `useLayoutEffect` when a browser preference must restore before first paint or before a sibling passive fetch (`useFormatToolbarOpenPreference`, `useNotificationViewPreference`).
- Do **not** replace route-scoped `<body>` or `:root` markers with `:has()` (`useAgentFullbleedBody`, `useSokoBotCreatingBody`, `useSeoAskButtonToastOffset`), or mount-only entry transitions with CSS `@starting-style` under `<Activity>` (`useTaskActivityRowEnter`): under Next.js `cacheComponents` / React `<Activity mode="hidden">`, hidden routes stay in the DOM with `display: none !important`, so `:has()` still matches after soft navigation away and `@starting-style` replays on every Activity reveal.

If an effect is necessary, reuse a shared primitive with matching timing, callback, and cleanup behaviour. Put a new effect in a tested hook under `src/hooks/effects/` named for its owner and job. Give each new effect hook a one-line comment naming the external system it synchronizes with. Reviewers reject an effect if an alternative or an existing primitive fits, or if its new hook lacks that comment.

Use `useEffectEvent` for the latest callback or prop inside an effect or a callback it registers. A callback registered outside an effect that needs the latest committed value uses `useLatestRef` from `src/hooks/effects/`. Render logic reads current props and state directly. An Effect Event throws `can't be called during rendering` when the browser dispatches its event while React renders; Firefox fires window `error` mid-render (Sentry SOKOSUMI-VD). A listener for an event like that registers a plain function in its own hook, as `useStaleDeploymentRefresh` does, not through `useEventListener`.

Return the cleanup from the setup that opened an external request or registered a reader. Activity hide or unmount must release that same request or reader even after props change.

When fixing `useExhaustiveDependencies`, preserve intentional setup and cleanup triggers. Depend on the ref object and read `.current` inside the effect. Test an intended trigger and an unrelated render. For a realtime subscription, assert subscribe and unsubscribe counts on the fake channel for an unrelated rerender and for each trigger, such as a room or user switch and a reconnect. Use `biome-ignore lint/correctness/useExhaustiveDependencies(dependency)` only after ruling out the effect alternatives above and a dependency list that preserves the required triggers. Name the dependency and give the reason in the directive. Never accept Biome's `.current` unsafe fix or silence an intentional trigger with a dead `void dep;` statement.

A `useCallback` with a short dependency list keeps the first render's closures for as long as the component stays mounted, and some props change under a mounted component: a workspace switch swaps the retained room view's cache without remounting it, so a stale callback writes to the old cache. When Biome flags a plain function that changes every render as a dependency, check who receives the callback. If the consumer reads it through a ref or calls it only from an event, use a plain function. Keep a stable identity only for a memoized child, through the component's latest-handler map (`stableMessageHandlers` in `rooms-client.tsx`). Test the callback after the prop swap, and test that an unrelated render does not re-render a memoized child.

For transcript effects, keep scroller and virtualizer identity as the listener lifetime. A render that updates a callback must leave any pending scroll-idle timer running. When proving read triggers, first make a read fail so the duplicate-read guard cannot hide an extra retry on an unrelated render.

For action reads that merge into a room transcript, use the room view's `readThenMerge` binding (`readRoomTranscript` in `rooms-client.tsx`). Capture the room lifetime and transcript revision before the read and check both at the merge. Every transcript write that changes a row or range, including background reconciliation, advances that revision; a write that changes nothing keeps it, or a busy room exhausts the read's retries. A realtime event that reaches the room timeline still calls `invalidateTranscriptReads`, because it can change a row the transcript has not loaded and a read in flight may carry that row's old state. The room view without a cache still runs in production, inside the app shell's loading frame, so it fences on a local revision, and every local write, render-time joins and server snapshots included, goes through `setFencedLocalTranscript`. A read or write started before a workspace switch looks up the cache when it runs (`cacheRef`), so it lands in the cache the room moved to; a write made during render, such as the unread window's join, uses the render's `cache`, because `cacheRef` moves only in the switch's layout effect. To test the race, hold the old page, apply a newer change, then release the old page and assert that the newer change survives; for the switch, release the page after the switch.

For Pending reactions, record each tap synchronously in the owning hook and publish one immutable snapshot for render. A second tap or a request completion can arrive before React commits that snapshot, so both read the synchronous intent. Project it over the latest confirmed rows during render. Test two taps in one React batch, an intervening realtime patch and a deferred response that confirms the older tap. For transcript read fencing, hold a page containing an unloaded row and verify that a field patch or an ID-envelope delete forces a fresh read even when no loaded row changes.

Classic room sends go through `useRoomClassicOutbound`: one single-flight queue each for the channel and the thread composer, a pending shell per send that the confirmed row replaces in place, and a timeout that fails the shell while keeping its job, so Retry resends under the same client message ID. Room views keep no outbox (ADR-0004): a room switch, an Activity hide or a thread close clears that queue, and a request already in flight settles without touching the transcript. When changing this path, test a send in flight with a second one queued for each of those exits, and assert that the queued send never goes out.

When extracting thread state, keep request generations and send feedback in the event path. An open dispatches its parent and loading flag together before awaiting Look. Open and older pages merge with replies that appeared while the read was pending, and a window replacement retires older reads before dispatch. React can replay reducer updaters. Capture timestamps, arm sent checks, and read rollback snapshots in the event or request callback. Check the current row's optimistic timestamp inside the pure rollback to preserve newer updates. Exercise the wired handler in tests and include a successful read or merge to prove that a stale-result assertion cannot pass merely because the handler never ran.

The room's realtime handler routes, it does not transform. `useChatRoomRealtime` owns the transport and keeps `onMessage` in a ref written on every render, so the handler reads props and state directly; a ref that only mirrors a value for that handler is redundant. Keep the unread thread count bump above the coworker streaming guard. A tombstone or field patch reaches the room rows through `updateLoadedRoomMessage` and the thread through one `updateRow` reducer action carrying the pure row update, with `deletedAt` captured in the handler. Test each event shape by calling the `onMessage` the harness captured, never by matching `rooms-client.tsx` source text, and check that removing the routing fails the test.

Moving a retained `Map` to another function can change its Network cache inventory ID. Move its existing classification to the new ID and verify with `NETWORK_CACHE_INVENTORY=1 pnpm --filter web exec vitest run src/lib/network/network-cache-inventory.test.ts --passWithNoTests=false`.

An effect may need to react to a successful fetch even when React Query's structural sharing keeps the data reference stable. Keep `dataUpdatedAt` as the trigger when a refresh must retry a side effect, and test two fetch results that share the same data reference.

When moving a timer to a primitive, preserve its first tick and what restarts it. Use a `resetKey` when the previous effect opened a new timer on an input change. Read absolute deadlines and browser values in timer setup so Activity reveal samples them again. Document visibility and Activity visibility are separate. A hidden tab can still poll, while a hidden Activity tree runs its effect cleanup.

For debounced URL updates, cancel on the route key changing and in the `popstate` handler. Back and Forward can fire with the same query values. Use `useScheduledTimeout` when a new event replaces the previous timer. Check for overlapping callbacks before migrating an existing timer that only clears its latest handle.

When a handler-started async job uses `useAbortController` and also holds UI busy state across a hidden `<Activity>` tree, free that state from a `{ once: true }` `"abort"` listener on `controller.signal` guarded by `!pending.isActive()`. `start()` installs the replacement controller before aborting the previous one, whereas `abort()` and unmount/Activity cleanup clear the active slot first, so hiding releases the button even if the async work ignores the signal.

Parameters for hooks in `src/hooks/effects/`:

- **Refs passed by callers**: verify each caller supplies a stable `useRef` object, then depend on that object. Read or write `.current` within the effect. Depending on the contents can replay a server snapshot after a local change, such as advancing a cursor. When only the hook reads and writes a ref, own that `useRef` inside the hook instead of taking a `RefObject` parameter. When a caller only mirrors a changing value or callback into a ref during render so an effect does not re-run, pass the value directly and read it with `useEffectEvent` inside the hook.
- **Job callbacks, never React state setters**: hooks may accept job callbacks, never a React state setter (`Dispatch<SetStateAction<…>>` or `setX`). A one-job hook names the callback for its job (`onVisible`, `onScrollIdle`, `probe`, `publish`, `refresh`); shared timer primitives (`useInterval`, `useTimeout`) keep `callback`. When only the hook writes a piece of state, move that `useState` into the hook.
- **Own `nuqs` inside the hook**: call `useQueryState` inside the hook rather than accepting a `nuqs` writer parameter (`apps/web/src/hooks/effects/use-normalized-query-tab.ts` is the precedent). `nuqs` is the external store, so a hook that calls `useQueryState` forwards nothing.

Shared hooks in `apps/web/src/hooks/`:

- `use-mobile` (`useIsMobile`, `useIsMobileMedia`, `MOBILE_BREAKPOINT`) — mobile viewport media query
- `use-media-query` (`useMediaQuery`, `usePrefersReducedMotion`, `matchesMediaQuery`, `subscribeMediaQuery`) — generic CSS media query and live `prefers-reduced-motion` subscriptions (CMO has `useMediaQuery` under `apps/cmo/src/hooks/use-media-query.ts`)
- `use-keyboard-open` (`useKeyboardOpen`) — soft keyboard open state via `visualViewport`
- `use-intent-prefetch` (`useIntentPrefetch`) — ForesightJS pointer-intent route prefetching
- `use-clipboard` (`useClipboard`, `copyTextWithToast`) — clipboard write with toast feedback and timed reset
- `use-files-archive-download` (`useFilesArchiveDownload`) — zip download aborted on unmount or `<Activity>` hide via `useAbortController`

Shared effect hooks in `apps/web/src/hooks/effects/`. CMO keeps its own under `apps/cmo/src/hooks/effects/`.

- `use-animation-frame` (`useAnimationFrame`) — `requestAnimationFrame` loop with elapsed seconds per frame
- `use-animation-frame-batch` (`useAnimationFrameBatch`) — batches handler-pushed items into a single `requestAnimationFrame` callback with unmount cancel
- `use-event-listener` (`useEventListener`) — typed window, document, or element DOM event listener using the latest handler (CMO has `useEventListener` under `apps/cmo/src/hooks/effects/use-event-listener.ts`)
- `use-interval` (`useInterval`) — repeating timer paused on `null` delay with optional `immediate` and `resetKey` (CMO uses `onStart` for setup work and also supports `resetKey`)
- `use-timeout` (`useTimeout`) — one-shot timer with an optional `resetKey`. Web accepts a stable setup-time delay getter, `null` to pause, or `"immediate"` to run during setup
- `use-scheduled-timeout` (`useScheduledTimeout`, `useScheduledTimeoutMap`) — handler-started timeouts with synchronous cancellation and cleanup on unmount or Activity hide. The single timer also clears when its `resetKey` changes
- `use-abort-controller` (`useAbortController`, `useAbortControllers`) — imperative handler-started `AbortController`(s) aborted on unmount, `<Activity>` hide, or `resetKey` change (`release` reports whether the controller was active)
- `use-active-ref` (`useActiveRef`) — layout-effect ref tracking whether the component is currently committed and visible (not unmounted or hidden by `<Activity>`)
- `use-load-when-visible` (`useLoadWhenVisible`) — `IntersectionObserver` pagination boundary trigger
- `use-intersection-observer` (`useIntersectionObserver`) — live-element `IntersectionObserver` subscription with unmount disconnect
- `use-resize-observer` (`useResizeObserver`, `useLayoutResizeObserver`) — live-element (or stable effect-time getter) `ResizeObserver` subscriptions with unmount disconnect
- `use-mutation-observer` (`useLayoutMutationObserver`) — live-node / `"body"` / `"documentElement"` `MutationObserver` subscriptions with unmount disconnect
- `use-drag-to-scroll` (`useDragToScroll`) — horizontal pointer drag scrolling
- `use-focus-when` (`useFocusWhen`, `useLayoutFocusWhen`) — focus a ref or getter target when a condition turns true (reads the target at effect time; optional `preventScroll`, `deferToFrame`, and `resetKey`)
- `use-focus-form-field-on-mount` (`useFocusFormFieldOnMount`) — focus a `react-hook-form` field once on mount (or Activity reveal)
- `use-scroll-into-view-when` (`useScrollIntoViewWhen`) — scroll a ref or getter target into view when a condition turns true (reads the target at effect time; optional reduced-motion downgrade and `resetKey`; CMO has `useScrollIntoViewWhen` under `apps/cmo/src/hooks/effects/use-scroll-into-view-when.ts`)
- `use-scroll-child-into-view-x` (`useScrollChildIntoViewX`) — horizontally scroll a container's `scrollLeft` just enough to reveal a matched child without moving vertical page scroll
- `use-scroll-to-end` (`useScrollToEnd`) — scroll `targetRef.current` to its vertical or horizontal end when a trigger changes (CMO also has `useFocusFirstInvalid` under `apps/cmo/src/hooks/effects/use-focus-first-invalid.ts`)
- `use-page-search-shortcut` (`usePageSearchShortcut`) — Cmd/Ctrl+F search input focus shortcut
- `use-prevent-enter-submit` (`usePreventEnterSubmit`) — form Enter submission guard
- `use-self-presence` (`useSelfPresence`) — local online/AFK/offline presence tracking
- `use-org-presence-map` (`useOrgPresenceMap`, `useOrgPresenceMapSync`, `createOrgPresenceStore`) — Ably organization presence subscription backed by an external store
- `use-room-typing` (`useRoomTypingSync`, `createRoomTypingStore`) — Ably room typing subscription and publisher backed by an external store
- `use-notification-realtime` (`useNotificationRealtime`) — Ably notifications channel subscription and attachment reconciliation
- `use-location-replace` (`useLocationReplace`) — `window.location.replace` redirect when a target URL is set
- `use-format-toolbar-open-preference` (`useFormatToolbarOpenPreference`) — before-paint chat formatting toolbar preference read and persistence
- `use-normalized-query-tab` (`useNormalizedQueryTab`) — URL query tab validation against enabled tabs with invalid-URL cleanup
- `use-unauthenticated-error-handler` (`useUnAuthenticatedErrorHandler`) — `/signin` redirect for unauthenticated error boundaries
- `use-latest-ref` (`useLatestRef`) — ref synced to the latest committed value in a layout effect (CMO has `useLatestRef` under `apps/cmo/src/hooks/effects/use-latest-ref.ts` and `useLoaded` under `apps/cmo/src/hooks/effects/use-loaded.ts`)
- `use-query-error-report` (`useQueryErrorReport`) — calls a query error reporter once per failure while mounted on the active key
- `use-flash-toast` (`queueFlashSuccessToast`, `useFlashToast`) — shows a one-time `sessionStorage` success toast once on the next document mount
- `use-pending-created-tasks` (`usePendingCreatedTasks`, `withBoardPreview`) — optimistic pending task board preview registration while a task create transition runs
- `use-track-view` (`useTrackView`) — fires a typed GTM view event (`view_login_area`, `view_register_area`, `view_credits`, `view_agent`) once on mount or when an explicit key changes
- `use-report-route-error` (`useReportRouteError`, `useGlobalRouteError`) — reports route error boundary failures to Sentry and handles one-shot stale-deployment refresh in the global error boundary
- `use-router-redirect` (`useRouterRedirect`) — client-side Next.js App Router navigation (`replace`/`push`, optional one-shot) driven by state
- `use-quiet-hover-while-scrolling` (`useQuietHoverWhileScrolling`, `CHAT_SCROLLING_ATTRIBUTE`) — marks a chat transcript scroller with `data-chat-scrolling` while scrolling and clears after settle
- `use-chat-refresh-scheduler` (`useChatRefreshScheduler`) — React wrapper around `createChatRefreshScheduler` for scheduled chat recovery reads, foreground/online catch-up, and shared 429 throttle deferral

Lazy chunks: `lazyChunk`, `preloadChunk`, `ChunkBoundary` and `usePreloadWhenIdle` live in `@sokosumi/lazy-chunk` (`packages/lazy-chunk`), shared with CMO. `usePreloadWhenIdle` runs a stable `load` (a lazy chunk's `import()`) once the browser is idle on mount, 2s timeout fallback, cancelled on unmount. Web's `ChunkBoundary` in `apps/web/src/components/lazy-chunk.tsx` adds the default error card and Sentry report.

### Realtime refreshes

A realtime subscription refreshes a server-rendered page only after it may have missed a change: an invalidation event, a re-connect, focus or visibility, an Activity reveal or a scope switch. A fresh mount and the Ably client's first `connected` are not recoveries, because the server just rendered the page; a `router.refresh()` there re-reads every Core call on the page a second or two after it loaded, which the Calendar showed as a reload by itself. Each trigger refreshes through one path, the hook's own `router.refresh()`, not also through a caller callback. The Calendar accepts the gap this leaves: a change committed between the server render and the subscription shows on the next focus, visibility, reconnect or invalidation. If that gap is ever seen, close it with a server `renderedAt` and Ably `rewind` rather than a blind mount refresh. Test a fresh mount with the client's first connect and assert zero `router.refresh()` calls, then one call for a re-connect and one for a real invalidation (`calendar-realtime-bridge.test.tsx`).

### React Query in migrations

When migrating a client fetch effect to React Query in `apps/web`:

- **Session boundary (full document load):** User changes — sign-out via `signOutWithPushRelease` and every sign-out caller (`logout-modal`, `workspace-gate-sign-out`, `invitation-actions`, `oauth-hand-back`, password-reset sign-out), account deletion, sign-in (`finishAuthInPlace` / OAuth callbacks), impersonation start/stop, and session-expiry redirects (`AuthSessionGuard`, `useUnAuthenticatedErrorHandler`) — always end in a full document load (`window.location.assign`, `window.location.replace`, or `window.location.reload`) instead of a client router push/refresh. No in-memory JS cache (including the module `QueryClient`) outlives its user.
- **Scoped reads (`useScopedQuery` / `useScopedInfiniteQuery` in `apps/web/src/queries/scoped-queries.ts`):**
  - Pass `scope` explicitly using the exact same value the request uses (organization slug or workspace id, plus viewer id where the server filters per member); the wrapper prepends `scope` to `queryKey`.
  - Defaults to `networkMode: "always"`, `retry: false`, and `refetchOnWindowFocus: false` without changing global `QueryClient` defaults for existing `useQuery` callers.
  - `placeholderData` / `keepPreviousData` is intentionally disallowed and stripped so scope A's rows can never render under scope B while loading.
  - Pass `onError` to toast or report failures: `useQueryErrorReport` fires only while the observer is mounted, enabled (`result.isEnabled`), and still on the failing key, so an abandoned or disabled read cannot toast on another screen.
- **Keep the effect's read lifetime.** A fetch effect reads on mount, on every dependency change, and again on `<Activity>` reveal (routes stay mounted in hidden Activity under `cacheComponents`), and never on focus. Match it with `staleTime: 0` and `refetchOnReconnect: false` (`useScopedQuery` already turns focus refetch off). A longer `staleTime` keeps a revisited key fresh, so switching A -> B -> A skips the read of A; test that path. Leave a read on its effect when the effect drops in-flight work that React Query would keep: a fetch outlives its observer and lands in the cache. That covers a load abandoned when a dialog closes (it can answer after a workspace switch), a debounce that cancels the pending read on each keystroke (no toast for a search the person moved past), and a poll on a fixed clock whose last answer survives Activity hide (`refetchInterval` restarts after each answer, and `gcTime` drops the overlay).
- **Fake timers in React Query tests:** observers are notified on a zero `setTimeout` batch that fake timers do not release reliably. Call `notifyManager.setScheduler((cb) => cb())` in `beforeEach` (restore `(cb) => setTimeout(cb, 0)` after), or fake only the timers the hook owns (`toFake: ["setInterval", "clearInterval"]`). Keep `TestQueryProvider` outside `<StrictMode>`: its unmount cleanup clears the cache on StrictMode's simulated unmount. React Query hears focus from `visibilitychange` on `window`, so dispatch it as `new Event("visibilitychange", { bubbles: true })`, as browsers do; a test that dispatched it on `document` alone never triggers the refetch.
- **Writes alongside migrated reads (non-Drive):** Cancel every query under the scoped key prefix before the write; on success apply the result only to already-loaded entries (`status === "success"` — a write's result never marks a failed or unloaded list as loaded), then invalidate that prefix. Keep one-time secrets in the create result/local UI state and never write them into the React Query cache. (Does not apply to Drive — Drive uses `invalidateDrive` after a successful write, per the rule below.)
- **Drive cache (`apps/web/src/queries/drive.ts`):** Every Drive list read uses `driveQueryKeys` with `useScopedQuery` / `useScopedInfiniteQuery` scoped to the Drive store (`{ scope: "me" }` or `{ scope: "org", organizationId }`). Every Drive write calls `invalidateDrive(queryClient, store, { deletedIds })` after it succeeds, without awaiting it in the UI: it cancels in-flight reads on the store prefix, removes `deletedIds` from already-loaded entries, and invalidates the prefix (deletes also invalidate on error; batch writes invalidate once if at least one item succeeded). Protected Drive surfaces (file detail, share link, and text preview content) stay outside the cache in named hooks under `apps/web/src/hooks/effects/` that abort on unmount.
- **Chat cache (`apps/web/src/queries/chat.ts`):** Every chat query key comes from `chatQueryKeys`, keeping the exact identity of the read it replaces (no extra workspace scope). The Room roster key is user, workspace, room, and a per-promise id: await its Next Flight thenable with `try`/`catch`, keep the previous result only for the same user, workspace, and room, and never let a later-settling older promise replace a newer one. The refresh scheduler owns scheduled refreshes, and sidebar collections stay outside React Query ([ADR 0079](../adr/0079-sidebar-chat-room-collection-owners.md)): active is read once across non-list surfaces by the layout reader (`LiveChatRoomsProvider`) and owned per mounted list in the per-mount chat list store (`useOrganizationChatRooms`), archived and invitations live in the per-mount chat list store, and Elsewhere lives in its React Query cache (`OtherWorkspaceRoomsLive`). The Thread list reads per panel visit (visit id in the key), while the roster follows its server promise. For realtime events, the Open-room Transcript patch and revoked-room removal are the only cache patches; a revocation starts no extra Elsewhere GET; it records a revision so older list responses drop the room. Remove only your own listener on shared Ably channels — never detach a channel your hook does not own — and keep client refetch paths to those `main` already has.
- **Still on their old code:** Chat sidebar collections, write-heavy surfaces outside Drive, protected-preview, public-share, and one-time-secret surfaces stay on their current code rather than migrating to React Query. Only `app/(app)/layout.tsx` mounts a `QueryClientProvider`, so check every route a component renders on: `app/share/**` reaches `ResolverSVGIcon` (through `JobDetailsView` and `AgentIcon`), `FileChipWithMetadata` (through `SharedTaskView`), and the cap table, team, and spreadsheet viewers, and `useQuery` there throws. Developer API keys and OAuth clients return one-time secrets and are write-heavy; guest invites and the thread mute toggle edit their loaded rows locally.
