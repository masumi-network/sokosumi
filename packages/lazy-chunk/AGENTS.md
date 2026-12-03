# Lazy chunk package

`@sokosumi/lazy-chunk` splits a React client tree into chunks that load when needed and recover from a failed load. Web and CMO both use it; each app keeps its own error UI and reporting.

- `lazyChunk(dynamic(() => import("./x")…), () => import("./x")…)`: a component whose chunk loads again after a failure. Keep the `import()` inline in `next/dynamic`, where Next reads it to preload the chunk of a server-rendered view.
- `ChunkBoundary`: the loading frame while its chunks load, the app's `fallback(retry)` when one fails; a failure resets its chunks, so a retry or a later mount loads them afresh. Render the loading frame at the size of what it stands for, so nothing shifts.
- `preloadChunk(load)` and `usePreloadWhenIdle(load)`: speculative loads on intent (pointer, touch, focus) or idle; failures are swallowed and left to the render that needs the chunk.

`@sokosumi/lazy-chunk/next-dynamic-test` is `next/dynamic` for tests: `vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"))`, then `await nextDynamicLoaded()` before reading the tree.

`prepare` compiles `src/` to `dist/`. No Next import here: the apps pass their own `next/dynamic` component.
