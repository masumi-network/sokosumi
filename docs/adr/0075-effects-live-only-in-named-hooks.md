# Effects live only in named hooks

- Status: Accepted
- Date: 2026-11-20

Web and CMO product effects live in named hooks under `src/hooks/effects/`. The `effect-baseline.json` files track older calls outside that folder. See the [Effects coding standard](../agents/web-ui.md#effects) for when to use an effect.

**Why:** agents copy what they find. The original review found 496 call sites and estimated that about 15% needed no effect. A late effect caused the #7747 race. Tracking each file prevents one removal from hiding an addition elsewhere.

## Decisions

- **Single-source enforcement through `effect-baseline.json`.** `no-direct-effects.grit` runs across all product files at `warn` severity with no per-file list in `biome.json`; `no-effect-aliases.grit` stays `error` everywhere. Locally, `pnpm effects:check` (in Husky pre-commit) checks the live repo against the sorted, one-entry-per-line `effect-baseline.json`; in CI, the `Biome` job runs the full `scripts/ci/__tests__/no-direct-effects.test.mjs` suite against the base SHA (`EFFECT_BASELINE_BASE_REF`) to also reject any baseline growth.
- **No `biome-ignore` for the effect rule.** The CI test that checks the baseline fails on one.
- **No general effect-callback wrappers.** The former `useMountEffect` wrapper has been deleted (and remains blocked by Biome); any general callback hook, in or out of `effects/`, would bypass the rule.
- **Exempt:** tests, test fixtures and `src/components/ui/**` (vendored shadcn).
- **Touching an exempt file does not force its migration.** Migration tickets shrink the baseline, one job category per PR.

## Considered options

- **A single total count.** Rejected: an added effect hides behind a removed one elsewhere.
- **A one-time migration before the rule.** Rejected: 496 call sites block the rule for weeks while new ones keep landing.
- **Allow effects in any `use-*.ts` file.** Rejected: renaming a file would pass the check.
