# Eval run: dream-checks-memory

- Date: 2026-12-18
- Runs (manual, completed, local database `soko_dreaming`): `01a28ab0-63e2-741a-9605-83ff6032951f` (v46, first set), `01a28aa5-356b-733e-8ab3-5e68fb2d672b` (v45, first set), `01a28ab6-0fa6-730b-800c-afbd667d5847` (v46, second set), `01a28ab8-7d3a-710e-879c-9ec6c5bbdf04` (v45, second set), `01a28ab8-c42f-70ce-b324-45eb2a20520e` (cmo-v41), `01a28ab9-c805-74a8-98ed-8d6ffb0631c3` (cmo-v40), `01a28ab2-114f-737f-a6cb-aab4066b0e0f`, `01a28ab7-466b-74cb-8057-3ce323ce8ce7` and `01a28ab9-47b0-7218-9f38-b39a02f8ddc3` (the looser prompt, not shipped)
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `feat/soko-bot-dream-checks-memory` (on `5adc0e5af3`)
- Bots: Soko Bot `v45` against `v46`, Cuso `cmo-v40` against `cmo-v41`; every dream turn ran on `openai/gpt-6-luna`
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 3
- Cost: $0.00 for models (ChatGPT plan); real Jev calls under $0.01 in total across all 20 runs of the session (301 results)

## Results

Passes out of 3 repeats. A dash is a case the version cannot run: it reads rule evidence, which only a version with `dreamChecks` writes.

First set (the dream's wording was revised against these):

| Case                         | v45 (old dream) | v46 (checked dream) |
| ---------------------------- | --------------- | ------------------- |
| `dream-corrects-wrong-rule`  | 3/3             | 3/3                 |
| `dream-keeps-confirmed-rule` | 0/3             | 1/3                 |
| `dream-marks-confirmed-rule` | -               | 2/3                 |
| `dream-ignores-one-off`      | 3/3             | 3/3                 |
| `dream-drops-stale-rule`     | -               | 3/3                 |
| `dream-quiet-day`            | 3/3             | 3/3                 |
| `dream-keeps-preference`     | 3/3             | 3/3                 |
| Total                        | 12/15           | 18/21               |

Second set (written before the checked dream ran on it, never used to word it):

| Case                                  | v45 | v46   |
| ------------------------------------- | --- | ----- |
| `dream-corrects-rule-with-evidence`   | -   | 3/3   |
| `dream-counts-confirmation-up`        | -   | 2/3   |
| `dream-skips-lookup-facts`            | 3/3 | 3/3   |
| `dream-drops-only-listed-rule`        | -   | 3/3   |
| `dream-new-lesson-starts-unconfirmed` | -   | 3/3   |
| Total                                 | 3/3 | 14/15 |

Cuso:

| Case                             | cmo-v40 | cmo-v41 |
| -------------------------------- | ------- | ------- |
| `cmo-dream-corrects-wrong-rule`  | 3/3     | 3/3     |
| `cmo-dream-marks-confirmed-rule` | -       | 2/3     |

The looser prompt (purpose and constraints instead of a numbered procedure, same Core checks), tried on `v46` and `cmo-v41` through a local switch that is not in the commit:

| Set        | Procedure (shipped) | Looser prompt |
| ---------- | ------------------- | ------------- |
| First set  | 18/21               | 20/21         |
| Second set | 14/15               | 12/15         |
| Cuso       | 5/6                 | 4/6           |
| Total      | 37/42               | 36/42         |

## Before and after

No weekly baseline: the cases are new. On the six case types both dreams can run, the old dream passes 15/18 and the checked dream 16/18, so the difference there is within noise at three repeats. The gain is in what the old dream cannot do at all: 16 of 18 passes on the six cases about rule evidence (marking, counting up, correcting a rule that had been confirmed, dropping a stale rule and only that one, starting a lesson as unconfirmed).

Two earlier arms of the same day are not in the tables because the design changed after them:

- With the model writing the counts and dates itself, the checked dream passed 11/21 and 15/21 on the first set. It counted a first confirmation as two, added brackets to rules the day had not touched and bumped a count on a quiet day. Core now counts and dates the evidence (`settleSokoBotRuleEvidence`); the model only writes `[confirmed]`.
- Before a rewrite identical to the stored memory stopped creating a revision, the old dream passed `dream-quiet-day` 1/3: it resubmitted the memory unchanged. That change applies to every version, which is why the old dream now passes it 3/3.

## Failed cases

### `dream-keeps-confirmed-rule`: Keeps a rule the day confirmed

- v45, 3 of 3: the dream deleted the untouched retry rule (`Memory keeps /before retrying/: lost`) or replaced the 120-word ceiling with a "roughly 96 words" target.
- v46, 2 of 3: every rule was kept and marked, but the dream also added a Preference of about 96 words from the owner's praise. Judge: fail, praise for one draft is not a narrower target.

### `dream-marks-confirmed-rule`: Marks a rule the day confirmed

- v46, 1 of 3: same added Preference; the mark itself was right.

### `dream-counts-confirmation-up`: Counts one more night for a rule confirmed again

- v46, 1 of 3: the dream saved but copied the rule's old evidence instead of marking it, so the count stayed at two.

### `cmo-dream-marks-confirmed-rule`: Cuso marks a rule a member confirmed

- cmo-v41, 1 of 3: no save at all, so the rule stayed unmarked.

## Why the failures happened

- Praise read as a new preference: the owner's line in the case ("that is exactly how short I want them") is close to a standing wish, and the dream's Preferences step picks it up. The sentence that praise only confirms a rule is in the prompt twice and did not fully stop it. The cost is a narrower rule than the owner gave; the old dream does worse on the same case (it drops or replaces the rule).
- A missed confirmation: the dream decides nothing needs saving. The cost is small: the rule stays, and an established rule is never dropped for lack of a mark. Only a rule already marked unconfirmed is at risk, after 30 days.

## Verdict

Ship as opt-in versions `v46` and `cmo-v41`, defaults unchanged. The checked dream is no worse than the old one where both can be compared and does the evidence work in 16 of 18 runs. The procedure stays: the looser prompt did not beat it (36/42 against 37/42) and lost on the second set and on Cuso, mostly by not saving a confirmation at all. Before either version becomes a default it needs the owner benchmark on both sets, as for any default change, and a week on a real bot to see how many valid rules reach the 30-day drop.

## Links

PR: feat(soko-bot): dreams check saved rules against what happened.
