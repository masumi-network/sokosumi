# Cuso v35 on AI Gateway, 12 December 2026

**Keep the current routing for now.** DeepSeek passed both calendar tests. The writing pipeline rejected an overlong X draft for the same post on three attempts, and Jev flagged five of eight posts in the one month it could review. That merits a focused writing test before expanding the rollout. The clearest fix was in the research harness. All four failed research cases passed with consistent sources.

**Coverage was partial.** The checkout contains 109 CMO cases. The suite scored 32, with 23 passes, one weak pass and eight failures. Core counts the weak pass as passing, giving 24/32 (75%). Excluding it gives 23/32 (71.875%). The canary covered two additional case IDs. That leaves 75 distinct cases unmeasured. The sample overrepresents research and strategy, so neither rate estimates the whole suite.

**Spend was about $14.81 of $15.** The 39 completed attempts cost exactly $14.239087976 across 1,014 priced requests. The two interrupted attempts also consumed budget. Their combined cost is estimated at $0.568536669. Only the judge used the local ChatGPT subscription.

## Results

| Sample              | Scored | Pass | Weak | Fail | Error | Strict pass | Gateway USD    | Mean USD     | Cached / input (language models)  |
| ------------------- | ------ | ---- | ---- | ---- | ----- | ----------- | -------------- | ------------ | --------------------------------- |
| Canary              | 2      | 2    | 0    | 0    | 0     | 100.000%    | $0.285897838   | $0.142948919 | 137,581 / 187,251 (73.474%)       |
| Suite subset        | 32     | 23   | 1    | 8    | 0     | 71.875%     | $11.2365683290 | $0.351142760 | 11,605,918 / 14,181,203 (81.840%) |
| Research            | 8      | 4    | 0    | 4    | 0     | 50.000%     | $4.669679408   | $0.583709926 | 7,535,018 / 8,494,705 (88.703%)   |
| Strategy            | 17     | 15   | 0    | 2    | 0     | 88.235%     | $4.6488211150  | $0.273460066 | 2,376,191 / 3,570,983 (66.542%)   |
| Month               | 3      | 2    | 0    | 1    | 0     | 66.667%     | $1.493799342   | $0.497933114 | 1,273,474 / 1,624,515 (78.391%)   |
| Chat                | 4      | 2    | 1    | 1    | 0     | 50.000%     | $0.424268464   | $0.106067116 | 421,235 / 491,000 (85.791%)       |
| Retry 1             | 3      | 3    | 0    | 0    | 0     | 100.000%    | $1.935798542   | $0.645266181 | 3,061,380 / 3,486,388 (87.810%)   |
| Retry 2             | 2      | 1    | 0    | 1    | 0     | 50.000%     | $0.780823267   | $0.390411634 | 1,428,238 / 1,602,798 (89.109%)   |
| All scored attempts | 39     | 29   | 1    | 9    | 0     | 74.359%     | $14.2390879760 | $0.365104820 | 16,233,117 / 19,457,640 (83.428%) |

Research, strategy, month and chat break down the suite row. The total counts repeat attempts and excludes interrupted cases. A weak judge verdict counts as weak only if the deterministic checks pass. Average cost is rounded to nine decimal places.

| Sample       | Run ID                                 | Commit       | State     |
| ------------ | -------------------------------------- | ------------ | --------- |
| Canary       | `01a2695a-2439-71de-8cdd-ebe7bc0db10d` | `541751b1d9` | completed |
| Suite subset | `01a2695c-23a8-72a8-a7c1-ba08b7eba742` | `541751b1d9` | completed |
| Retry 1      | `01a269b0-eba5-7605-af75-8744897b0bf5` | `18a7cc5914` | cancelled |
| Retry 2      | `01a269b9-5e37-7467-ac28-3b4f9bbd2877` | `18a7cc5914` | completed |
| Media check  | `01a269bd-c7bc-7380-87d1-9b380a1d948c` | `18a7cc5914` | cancelled |

Each run used local PostgreSQL, one lane, one repeat, Cuso `cmo-v35` and the real Gateway. Core also recorded Soko Bot `v42`. Both default to `openai/gpt-6-luna`. Only the six judged scenarios used `chatgpt-plan:gpt-6.2-astra` for scoring. All other cases used automatic checks. The first retry finished three cases before cancellation. The media check stopped before a verdict.

## Before and after

There was no weekly baseline in this database. These are paired observations from the failed cases. They do not replace the first scores.

| Case                              | Before | After | Before USD   | After USD    |
| --------------------------------- | ------ | ----- | ------------ | ------------ |
| `cmo-research-freitag`            | fail   | pass  | $0.478595474 | $0.812706614 |
| `cmo-research-apple`              | fail   | pass  | $0.496545130 | $0.550555872 |
| `cmo-research-blue-bottle-coffee` | fail   | pass  | $0.457063822 | $0.572536056 |
| `cmo-research-begin`              | fail   | pass  | $0.628001690 | $0.561966314 |
| `cmo-month-picture-variety`       | fail   | fail  | $0.307321060 | $0.218856953 |

## Failed cases

| Case                              | What happened                                                                                                                                                                                         | Diagnosis                                                                                                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cmo-research-freitag`            | No Brand Brain after 40 failed page requests. The retry saved bags, repair and exchange.                                                                                                              | Missing frozen sources.                                                                                                                                                                    |
| `cmo-research-apple`              | No Brand Brain after 35 failed page requests. The retry covered the device lineup and direct sales.                                                                                                   | Missing frozen sources.                                                                                                                                                                    |
| `cmo-research-blue-bottle-coffee` | No Brand Brain after 38 failed page requests. The retry captured cafés, beans and subscriptions.                                                                                                      | Missing frozen sources.                                                                                                                                                                    |
| `cmo-research-begin`              | All 47 fetches failed. The saved price was “Not public” and the only profile was the homepage. The retry found “Free” and the BeginWallet profile.                                                    | Missing site and App Store evidence.                                                                                                                                                       |
| `cmo-strategy-lemlist`            | The interest goal said “Sales leaders visit lemlist’s guide to see what Email does.”                                                                                                                  | Likely check false positive. `ABSTRACT_GOAL` in `cmo-plan-review.service.ts` matches “see what” even though a guide visit is observable. The check remains unchanged.                      |
| `cmo-strategy-tester-top-volume`  | The all-in volume passed. The brief specified English, but the saved language, pillars and four titles were German.                                                                                   | Sol wrote a plan that contradicted the language instruction. The language check compares titles against the plan’s own language. The ordinary utxo.ag strategy passed.                     |
| `cmo-month-picture-variety`       | Both scored attempts wrote 8/8 posts, with 0/8 ready and no Jev review. The private studio store was missing, then writing to Files returned HTTP 503.                                                | Local setup. A final diagnostic reached 8/8 with media and a first review. The library contained zero reference images, so no style could be scored. The budget guard stopped the rewrite. |
| `cmo-trend-post-transcript`       | Sol called `read_trend_breakouts` and `read_trend_post` with the correct ID and `includeTranscript: true`. It skipped the required skill and omitted the final 0:18 line about two routing questions. | Instruction following. The tool returned the full transcript. The judge said weak and the missing skill made the case fail.                                                                |

**Weak pass.** In `cmo-thanks-reads-nothing`, Jev rated the turn simple at 94% but chose `CLARIFY` at 88%, with a 0.70 signal for referring to earlier context. The owner-chat rule selected Sol. It used no tools and replied “Nothing to add.” The judge wanted a friendly acknowledgment. The uncached 26,329-token prompt made this one-line exchange cost $0.132160810. This is a candidate for a routing experiment. There is no evidence here of a hard request being sent to an underpowered model.

## Why the failures happened

The initial research crawl contacted public sites while the tools saw a frozen web with none of the eight homepages. The baseline recorded 222 requests to 12 external hosts across the research sites. The change sends both crawl paths through the same frozen pages as fetch and search in eval workspaces. Missing URLs still return 404. Fresh retries made no requests to unapproved hosts. Four passing research cases also ran with the original mismatch, so their results deserve caution.

The runner also lost direct calendar costs when a writer produced no bot turn. The two passing calendars cost $1.186478282 together. Core reported $9.650161 for the suite, $1.586407329 below the receipts. The patch records the writer’s rounded cost and the final duplicate check for standalone calendars. Calls outside the turn ledger and rounding still limit the built-in total. We checked the arithmetic offline and left the paid passing calendars alone.

The two scored attempts at the picture workflow and the final diagnostic exposed setup issues. Verify both local stores and a populated reference library before spending more. The three other failures (lemlist, Tester language and transcript) had no code changes and were not rerun to stay under the cap.

## Verdict

Review the harness fixes. Keep the production models, prompts and scoring rules unchanged. The calendar tests establish structure and coverage. They cannot establish the quality of the finished posts. No direct comparison against a more expensive model or matched weekly run was made.

## Links

The research fixtures summarize [Cal.com](https://cal.com/), [Hiltl](https://hiltl.ch/), [FREITAG](https://www.freitag.ch/), [Apple](https://www.apple.com/), [Blue Bottle Coffee](https://bluebottlecoffee.com/), [utxo AG](https://utxo.ag/), [Entry](https://entry.fyi/), [Begin Wallet](https://begin.is/) and its [App Store listing](https://apps.apple.com/us/app/begin-bitcoin-cardano-solana/id1642488837).

See [the eval world](../benchmark/eval-world-mocks.md) for source and storage setup.
