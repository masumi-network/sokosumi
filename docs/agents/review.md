# Reviewing a pull request

Required when the matching trigger in [AGENTS.md](../../AGENTS.md) applies.
This is the protocol agent reviewers follow; the author answers findings as [delivery](./delivery.md) describes.

When the `code-review` skill runs, this file's severity, origin and limits decide the final report. When nobody can answer, compare with the PR's base branch (`origin/main` without a PR); if there is no spec, say so and skip the Spec part.

## Before the first finding

- **Use base rules.** Check the relevant guidance at the PR base, including the preceding branch of a stack, and the topic files the [conventions index](./coding-conventions.md) lists for the change. A PR cannot change the rules used to judge itself.

- **Review the current head.** Fetch, note the head SHA, and cite it in the review. A finding from an earlier head counts only after you confirm it on the current one.

## Each finding

Give every finding a severity (Critical, Important, Minor) and an origin:

- **Introduced by this PR**: the diff adds or changes the code at fault.
- **Pre-existing**: the same fault is on the base branch.

Name the smallest fix you can see for each finding, in the file that owns the fault.

For a coding-convention check (a lint rule or CI test that enforces how code is written, such as the effect rule), judge a bypass by whether an agent copying what it finds would plausibly write it: a pattern our code or a dependency ships counts and keeps its severity; an exotic syntax variant is Minor. Severities set under "Always check" stay as written, and security or data-integrity bypasses are judged by reachability and impact, never by plausibility. A false positive is Minor only when it fails safe, appears only on contrived code, and a rename fixes it; one that blocks ordinary code is Important. Report a class of bypass that shares one fix as one finding and ask for the general fix, not one finding per syntax shape.

Report at most five Minor findings, the five that matter most. Critical and Important findings have no cap.

Only introduced Critical and Important findings block a merge. Record each pre-existing finding in the review as a follow-up, and link a Task when one already exists or filing is authorized ([issue tracker](./issue-tracker.md)); it does not hold the PR.

## Always check

- **Effect baseline never grows** ([ADR-0075](../adr/0075-effects-live-only-in-named-hooks.md)): flag as Critical any edit to `apps/web/effect-baseline.json` or `apps/cmo/effect-baseline.json` that adds a file or raises a file's count, and any `biome-ignore` suppressing the effect rule.
- **Convention baselines never grow**: flag as Important any edit that adds an exemption line or raises a count in `scripts/ci/convention-baseline.json`. CI compares the file with the base ref on PRs and merge groups; `Test CLI` checks equality only.
- **No general-callback hook in `src/hooks/effects/`**: flag as Critical any hook in `apps/web/src/hooks/effects/` or `apps/cmo/src/hooks/effects/` that accepts a general effect callback (such as reintroducing the deleted `useMountEffect` wrapper); hooks in `effects/` must own one specific external synchronization job (callbacks for that job, like an event handler or interval tick, are fine).
- **A guard test proves its guard** (regression guards, converted tests, and tests for money, auth or data loss): on the final version, rerun at least one mutation the PR names and confirm it goes red in every engine, then restore; flag as Important a PR that adds or converts such a test without mutation evidence or one that loosens a converted assertion ([conventions](./testing.md#testing-guidelines)).
- **`useEffectEvent` only in effect-scoped code**: flag as Important a `useEffectEvent` function called anywhere except inside an Effect or a callback that Effect registers (e.g. during render, from a JSX event handler, or passed to a child or library).

## Rounds

Stop when no blocking findings remain. Recheck fixes and affected behavior only. After three rounds, report remaining findings with severity and origin for a human decision.
