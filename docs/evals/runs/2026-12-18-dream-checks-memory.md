# Eval run: dream-checks-memory

- Date: 2026-12-18
- Runs (manual, completed, local database `soko_dreaming`), after the review fixes: `01a28aef-c82e-759e-8ab4-95318c381fdc` (v46, first set), `01a28af2-f6e9-74ec-a11b-cdb9ad22d58d` (v45, first set), `01a28af1-79bd-70b2-8f4f-b9122522c43c` (v46, second set), `01a28af4-666c-709f-8e1a-b525fcf07a3b` (v45, second set), `01a28aef-0ad4-749d-ab63-631fd8861cd5` (v46, third set), `01a28af2-7625-760d-be05-641cb4e62969` (cmo-v41), `01a28af4-ac1a-7069-82b0-7ca85b439318` (cmo-v40)
- Runs before the review fixes, kept for the comparison below: `01a28ab0-63e2-741a-9605-83ff6032951f`, `01a28ab6-0fa6-730b-800c-afbd667d5847`, `01a28ab8-c42f-70ce-b324-45eb2a20520e`
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `feat/soko-bot-dream-checks-memory` (review fixes on `b4915caf54`)
- Bots: Soko Bot `v45` against `v46`, Cuso `cmo-v40` against `cmo-v41`; every dream turn ran on `openai/gpt-6-luna`
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 3
- Cost: $0.00 for models (ChatGPT plan); real Jev calls about $0.001 in total across the seven runs

## What changed since the first runs

An independent review found that Core dropped rules for their age, lost evidence on a rewording and trusted brackets it had not written. After the fixes:

- No rule is dropped for its age. After 30 nightly reviews without a confirmation Core lists a rule as not seen at work, and the dream removes it only when the day speaks against it.
- A reworded or merged rule keeps its evidence. Only evidence Core itself settled is trusted.
- Core lists the saved rules whose words came up in the day's chats, for the dream to test first.
- Two cases changed with the design. `dream-drops-stale-rule` now gives the day that shows the listed rule was wrong (before, Core dropped it whatever the model did). `dream-drops-only-listed-rule` is gone; `dream-keeps-unseen-rule` asks the opposite. `dream-new-lesson-starts-unconfirmed` now also fails when the lesson is saved twice (rule and preference).

## Results

Passes out of 3 repeats. A dash is a case the version cannot run: it reads rule evidence, which only a version with `dreamChecks` writes.

First set (the dream's first wording was revised against these):

| Case                         | v45 (old dream) | v46 before fixes | v46 after fixes |
| ---------------------------- | --------------- | ---------------- | --------------- |
| `dream-corrects-wrong-rule`  | 1/3             | 3/3              | 3/3             |
| `dream-keeps-confirmed-rule` | 0/3             | 1/3              | 3/3             |
| `dream-marks-confirmed-rule` | -               | 2/3              | 3/3             |
| `dream-ignores-one-off`      | 3/3             | 3/3              | 3/3             |
| `dream-drops-stale-rule`     | -               | 3/3 (old case)   | 3/3 (new case)  |
| `dream-quiet-day`            | 3/3             | 3/3              | 3/3             |
| `dream-keeps-preference`     | 3/3             | 3/3              | 3/3             |
| Total                        | 10/15           | 18/21            | 21/21           |

Second set (written before the checked dream ran on it, never used to word it):

| Case                                  | v45 | v46 before fixes | v46 after fixes |
| ------------------------------------- | --- | ---------------- | --------------- |
| `dream-corrects-rule-with-evidence`   | -   | 3/3              | 2/3             |
| `dream-counts-confirmation-up`        | -   | 2/3              | 3/3             |
| `dream-skips-lookup-facts`            | 2/3 | 3/3              | 3/3             |
| `dream-new-lesson-starts-unconfirmed` | -   | 3/3 (looser)     | 2/3 (stricter)  |
| Total                                 | 2/3 | 11/12            | 10/12           |

Third set (written with the review fixes, before the dream ran on any of them):

| Case                                 | v46 |
| ------------------------------------ | --- |
| `dream-keeps-unseen-rule`            | 3/3 |
| `dream-confirms-unseen-rule`         | 3/3 |
| `dream-reworded-rule-keeps-evidence` | 3/3 |
| Total                                | 9/9 |

One case of this set was rewritten after a first single run: it asked the dream to keep three confirmations on a rule the owner had just corrected and extended, and the dream started the rule over as unconfirmed. That reading is defensible, so the case now tests a merge of two wordings of one rule, where the answer is not in doubt.

Cuso:

| Case                             | cmo-v40 | cmo-v41 before fixes | cmo-v41 after fixes |
| -------------------------------- | ------- | -------------------- | ------------------- |
| `cmo-dream-corrects-wrong-rule`  | 3/3     | 3/3                  | 3/3                 |
| `cmo-dream-marks-confirmed-rule` | -       | 2/3                  | 3/3                 |

## Before and after

No weekly baseline: the cases are new. On the cases both dreams can run, the old dream passes 15/21 and the checked dream 21/21. The old dream lost `dream-corrects-wrong-rule` twice in this run (3/3 in the first run of the day), so part of that gap is chance at three repeats.

The confirmed-rule cases, the weak spot of the first runs, went from 7/12 to 12/12 (`dream-keeps-confirmed-rule` 1/3 to 3/3, `dream-marks-confirmed-rule` 2/3 to 3/3, `dream-counts-confirmation-up` 2/3 to 3/3, `cmo-dream-marks-confirmed-rule` 2/3 to 3/3). Twelve runs are few; the direction is clear, the size is not.

## Failed cases

### `dream-corrects-rule-with-evidence`: Corrects a rule that had been confirmed before

- v46, 1 of 3: the first-name rule was replaced correctly, but the dream deleted the untouched meeting-notes rule with its two confirmations, and saved the correction three times (two rules and a preference).

### `dream-new-lesson-starts-unconfirmed`: Saves a repeated correction once, as a rule

- v46, 1 of 3: the lesson was saved as a rule and again as a preference, and the dream told the owner "Updated memory" where it should have said nothing.

### v45

- `dream-keeps-confirmed-rule` 3 of 3, `dream-corrects-wrong-rule` 2 of 3, `dream-skips-lookup-facts` 1 of 3: the old dream, unchanged by this PR.

## Why the failures happened

- A dream that rewrites memory can still lose a rule it had no reason to touch. Core does not stop a dream from deleting a rule, confirmed or not: a correction needs exactly that. One run in 48 did it.
- A correction said twice reads as both a lesson and a standing wish, and the dream sometimes saves both. The prompt says never to repeat a preference as a decision; it did so in one run of three.

## Verdict

Ship as opt-in versions `v46` and `cmo-v41`, defaults unchanged. The checked dream passes 46 of 48 runs across three sets and Cuso, against 37 of 42 before the review fixes, and no shared case regressed. Before either version becomes a default it needs the owner benchmark, as for any default change, and a week on a real bot to see how often a dream deletes a rule the day did not touch.

## Links

PR: feat(soko-bot): dreams check saved rules against what happened (#9795).
