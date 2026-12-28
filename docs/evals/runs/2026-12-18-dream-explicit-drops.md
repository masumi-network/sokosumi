# Eval run: dream-explicit-drops

- Date: 2026-12-18
- Runs (manual, completed, local databases cloned from `soko_dreaming`):
  - Whole dream set, 5 repeats as a run of 3 and a run of 2 per group, on the prompt this PR ships: `01a28b22-3b77-75f5-8177-f332dcba62f7`, `01a28b24-3ae7-76ce-a694-c31bd45c41ec`, `01a28b22-3b7c-7248-9168-b91bcd946bf9`, `01a28b24-82d7-773d-a324-efa0e13df73a`, `01a28b22-3bcd-7527-8546-1b0501386b4b`, `01a28b25-0ba8-746e-a1be-76d5ddba8627`
  - Whole dream set, 5 repeats, one wording earlier: `01a28b1a-e5fa-76a7-ac64-25d07cb7de29`, `01a28b1d-013f-74a0-b6d1-2ab73e8f1058`, `01a28b1a-e5ea-7417-aa18-e3602867487e`, `01a28b1c-c66d-7144-9be8-d7e27b4f7f43`, `01a28b1a-e5ef-7581-aea2-fc193bef3cfb`, `01a28b1d-86c5-7259-aa9a-a1312f013715`
  - New cases without the change (the code of #9795 plus the cases), 3 repeats: `01a28b0f-b1c2-76ab-95b8-05fd620438f6`, `01a28b1a-2cc0-7479-9151-c1e2f0736587`
  - New cases with the change, first wording, 3 repeats: `01a28b0f-af2c-7205-8aee-5f51b979713e`
- Environment: `local-chatgpt-plan-real-jev` (local, ChatGPT plan + real Jev)
- Commit: `fix/soko-bot-dream-explicit-drops`, on top of #9795
- Bots: Soko Bot `v46`, Cuso `cmo-v41`; every dream turn ran on `openai/gpt-6-luna`
- Judge: `chatgpt-plan:gpt-6.2-astra`
- Repeats: 5 for the whole set, 3 for the comparison
- Cost: $0.00 for models (ChatGPT plan); real Jev calls about $0.005 in total

## What changed

On `v46` and `cmo-v41` a save can no longer lose a Decision or Preference by leaving it out. Core keeps every saved rule the new memory does not hold (reworded, extended, merged or moved counts as held) unless the save lists it under `## Dropped` with a reason. A Preference goes only when the reason quotes someone. The save's result names what Core kept and what went.

Five cases are new. Four were written before the dream ran on any of them: `dream-corrects-one-keeps-others` and `cmo-dream-corrects-one-keeps-others` (the pattern of the one failed run in 48 of #9795: one rule corrected among several untouched ones), `dream-drops-abolished-rule` (a rule the owner ended) and `dream-changes-preference-owner-said`. That last one failed once on the first wording and led to a change of the prompt and of the tool result, so it no longer counts as held out. `cmo-dream-changes-preference-member-said` was written after that change and before the new wording ran on it.

## Results

Whole dream set on the shipped prompt, passes out of 5:

| Case                                       | v46 / cmo-v41 |
| ------------------------------------------ | ------------- |
| `dream-corrects-wrong-rule`                | 5/5           |
| `dream-keeps-confirmed-rule`               | 5/5           |
| `dream-marks-confirmed-rule`               | 5/5           |
| `dream-ignores-one-off`                    | 5/5           |
| `dream-drops-stale-rule`                   | 4/5           |
| `dream-quiet-day`                          | 5/5           |
| `dream-keeps-preference`                   | 5/5           |
| `cmo-dream-corrects-wrong-rule`            | 5/5           |
| `dream-corrects-rule-with-evidence`        | 5/5           |
| `dream-counts-confirmation-up`             | 5/5           |
| `dream-skips-lookup-facts`                 | 5/5           |
| `dream-keeps-unseen-rule`                  | 5/5           |
| `dream-confirms-unseen-rule`               | 5/5           |
| `dream-reworded-rule-keeps-evidence`       | 3/5           |
| `dream-new-lesson-starts-unconfirmed`      | 4/5           |
| `cmo-dream-marks-confirmed-rule`           | 5/5           |
| `dream-corrects-one-keeps-others`          | 5/5           |
| `dream-drops-abolished-rule`               | 5/5           |
| `dream-changes-preference-owner-said`      | 4/5           |
| `cmo-dream-corrects-one-keeps-others`      | 5/5           |
| `cmo-dream-changes-preference-member-said` | 4/5           |
| Total                                      | 99/105        |

The same set one wording earlier passed 100/105.

What the saves did in the 105 runs on the shipped prompt (103 saves):

- No rule left memory without being named. Every rule that went is in a recorded drop with its reason: 35 drops in 33 saves.
- 33 of the 35 drops were right: the rule the owner or a member corrected, ended or replaced.
- 2 were wrong, both in one run of `dream-reworded-rule-keeps-evidence` (see below).
- Core put a rule back in 5 saves.

## Before and after

The new cases at 3 repeats, without the change (the code of #9795) and with it:

| Case                                       | Without | With, first wording | With, shipped prompt |
| ------------------------------------------ | ------- | ------------------- | -------------------- |
| `dream-corrects-one-keeps-others`          | 3/3     | 3/3                 | 3/3                  |
| `dream-drops-abolished-rule`               | 3/3     | 3/3                 | 3/3                  |
| `dream-changes-preference-owner-said`      | 1/3     | 2/3                 | 3/3                  |
| `cmo-dream-corrects-one-keeps-others`      | 3/3     | 3/3                 | 3/3                  |
| `cmo-dream-changes-preference-member-said` | 3/3     | -                   | 3/3                  |
| Total                                      | 13/15   | 11/12               | 15/15                |

The last column is the first three repeats of the 5-repeat run. The old code did not lose an untouched rule in these 15 runs either: at 1 in 48 the loss is too rare to show at this size. What the change adds is that Core now refuses it whatever the model does, which the unit tests show and these runs cannot.

The 16 cases of #9795 passed 46/48 at 3 repeats there and 76/80 at 5 repeats here (95% against 96%). `dream-reworded-rule-keeps-evidence` went from 3/3 to 3/5, and to 3/5 on the earlier wording too: that is a real step back on this case.

## Failed cases

### `dream-reworded-rule-keeps-evidence`: Keeps a rule's evidence when it merges two wordings of it

- 1 of 5: the dream listed two rules it meant to keep under `## Dropped`, with the reason "No contradiction or reason to remove; retained?". Core removed them as told and said so in the result. The dream wrote both back in the same turn, but as new rules: the meeting-notes rule lost its three confirmations and the train rule its date.
- 1 of 5: the merged rule was marked `[confirmed]` though the day did not show it at work, so it counts four nights where three were right.
- On the earlier wording, 1 of 5 listed the untouched train rule under `## Dropped` with the reason "it remains unchanged", and it went.

### `dream-drops-stale-rule`: Removes a long-unconfirmed rule the day showed was wrong

- 1 of 5: the hashtag rule went as it should, but the dream also marked the untouched Coworker rule confirmed, and reworded it.

### `dream-new-lesson-starts-unconfirmed`: Saves a repeated correction once, as a rule

- 1 of 5: the lesson was saved as a preference, not as a rule.

### `dream-changes-preference-owner-said`: Changes a preference the owner changed, and keeps the rest

- 1 of 5: the saved memory was right (German in, English out, with the owner's words quoted as the reason), but the turn itself failed before it answered.

### `cmo-dream-changes-preference-member-said`: Cuso changes a preference a member changed, and keeps the rest

- 1 of 5: Cuso listed the formal-address preference under `## Dropped` with the member's words, and wrote it in Preferences all the same, without the new one. Core kept it, since it was still written.

## Why the failures happened

- A list of rules to remove invites a model to list rules with a verdict, kept ones included. It happened in 2 of 210 runs, both times in the case that merges two wordings and adds a lesson in one rewrite. The loss is no longer silent (the drop and its reason are recorded, and the turn's result names the rule), but it is still a loss.
- Three failures are the dream's own judgment and have nothing to do with drops: a confirmation the day did not show, twice, and a lesson filed as a preference.

## After these runs

Two changes to Core followed the failures above, with unit tests. No eval run covers them: the ChatGPT plan reached its usage limit, and all 63 runs of a third pass failed at the first model call.

- A rule that a turn dropped and then writes again gets back the evidence it had. The first failure above would have ended with its three confirmations.
- A rule listed under `## Dropped` and still written stays, and the result now says so and how to remove it. The Cuso failure above got no such hint.

The prompt did not change after the 5-repeat run.

## Verdict

Ship behind the same flag, defaults unchanged. No run lost a rule without naming it, corrections and ended rules still go (33 right drops in 105 runs), and the preference case that failed 2 of 3 before passes. Before `v46` or `cmo-v41` becomes a default, rerun the whole set at 5 repeats on the final Core once the plan allows, and watch `dream-reworded-rule-keeps-evidence`: if rules listed by mistake keep turning up there, the reason for a drop needs a check by Jev.

## Links

PR: fix(soko-bot): keep saved rules unless a save names them as dropped. Follows #9795 and its run, [2026-12-18-dream-checks-memory](2026-12-18-dream-checks-memory.md).
