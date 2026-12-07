# Effects live only in named hooks

- Status: Accepted
- Date: 2026-11-20

Web and CMO product effects live in hooks under `src/hooks/effects/`. Each hook has one job, has a test, and takes no general effect callback. The `effect-baseline.json` files track older calls outside that folder. Each app's `effect-hooks-baseline.json` tracks calls inside it. MCP UI and Lazy chunk track their package source effects in their own `effect-hooks-baseline.json` files.

**Why:** agents copy what they find. The original review found 496 call sites and estimated that about 15% needed no effect. A late effect caused the #7747 race. Tracking each file prevents one removal from hiding an addition elsewhere.

## Decisions

- **Ask whether an effect is needed.** Calculate derived values during render, run user-triggered work in its event handler, and reset local state with a `key` on the smallest owning subtree. Use React Query or the framework's data loading for reads and `useSyncExternalStore` for external stores. [You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- **Reuse a shared primitive for external synchronization.** Check existing hooks such as `useEventListener`, `useInterval`, `useTimeout`, and the observer hooks for matching timing, callback, and cleanup behaviour. If none fits, use a tested hook named for its owner and job. A PR proposing an additional effect must identify the external system and explain why it needs the effect.
- **Each per-file baseline only shrinks.** Lower an entry when calls drop. Remove a hook's entry when you delete it or move it out after removing its last effect. `pnpm effects:check` compares source against the inventories and checks hook inventory growth against `HEAD` by default. CI's `Biome` job runs `scripts/ci/__tests__/no-direct-effects.test.mjs` with `EFFECT_BASELINE_BASE_REF` set to the base SHA to reject added files and raised counts in either baseline.
- **No `biome-ignore` for the effect rule.** The CI test that checks the baseline fails on one.
- **No general effect-callback wrappers.** The former `useMountEffect` wrapper has been deleted (and remains blocked by Biome); any general callback hook, in or out of `effects/`, would bypass the rule.
- **Exempt:** tests, test fixtures and `src/components/ui/**` (vendored shadcn).
- **Touching an exempt file does not force its migration.** Migration tickets shrink the baseline, one job category per PR.

## Considered options

- **A single total count.** Rejected: an added effect hides behind a removed one elsewhere.
- **A one-time migration before the rule.** Rejected: 496 call sites block the rule for weeks while new ones keep landing.
- **Allow effects in any `use-*.ts` file.** Rejected: renaming a file would pass the check.
