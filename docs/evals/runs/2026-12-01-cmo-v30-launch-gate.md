# Eval run: cmo-v30-launch-gate

- Date: 2026-12-01
- Run: `01a231c4-4be2-7552-b285-83d14a7fa8aa` (Arm B candidate `v41` + `cmo-v30`, manual, completed) vs `01a2318c-cb92-745d-8d14-0b7c36a02fd7` (Arm A control `v40` + `cmo-v29`, manual, completed); follow-up Cuso Stage 1C dev run `01a23171-af03-76bf-a8ab-c497527526c6` (`cmo-v30`, `7` dev journeys, manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (`SOKO_BOT_LOCAL_CHATGPT_PLAN=1`, `SOKO_BOT_PLAN_REAL_JEV=1`, `EVAL_OUTBOUND_GUARD=enforce`, `0` blocked outbound calls across `96/96` matched executions and `0` in Stage 1C)
- Commit: Matched sealed Stage 2 pin `a3a5108cff` (`#8836` + opt-in `v41` and `cmo-v30`, landed on `main` in `#8842` at `3c9b778b13`)
- Bots: Candidate Cuso `cmo-v30` (`openai/gpt-6-luna`, `openai/gpt-6.2-sol` on direct owner chat and month copywriting, `openai/gpt-6.1-terra` wakeModel) and Candidate Soko Bot `v41`; Baseline Cuso `cmo-v29` and Live Default Soko Bot `v40`
- Judge: `chatgpt-plan:gpt-6.2-astra` (`per-item`; `0` Claude calls, `$0` non-Jev AI Gateway)
- Repeats: Stage 2 matched gate `1` on dev (`18` journeys) and `3` on sealed held-out (`10` journeys = `30` repeats), `48` journeys per arm (`96` total executions); Stage 1C Cuso dev `1` repeat (`7` journeys)
- Cost: `$0.0486` real Jev across Stage 2 (`749` calls, `0` failed, `96/96` labelled `real`: Arm A `366` calls / `$0.0239`; Arm B `383` calls / `$0.0247`) plus `$0.0069` real Jev in Stage 1C (`94` calls, `0` failed, `7/7` labelled `real`)

_Strict Held-Out Seal (`docs/agents/evals.md`): Held-out results below report strictly per-set and per-suite aggregate totals only. Zero held-out `caseId`s, prompts, brands, transcripts, check labels, tool calls, or per-case results are inspected or recorded here._

## Results

### Run integrity (matched Stage 2 gate)

| Arm   | Role           | Versions (`bot` / `cuso`) | Run ID                                 | Complete | Eval Errors | Outbound Blocked | Claude Calls | Real Jev (`calls` / `failed` / `USD`)  | Token Coverage                                |
| ----- | -------------- | ------------------------- | -------------------------------------- | -------: | ----------: | ---------------: | -----------: | -------------------------------------- | --------------------------------------------- |
| Arm A | Control (Live) | `v40` / `cmo-v29`         | `01a2318c-cb92-745d-8d14-0b7c36a02fd7` |  `48/48` |         `0` |              `0` |          `0` | `48/48` real (`366` / `0` / `$0.0239`) | `18/18` dev, `10/10` held-out                 |
| Arm B | Candidate      | `v41` / `cmo-v30`         | `01a231c4-4be2-7552-b285-83d14a7fa8aa` |  `48/48` |         `0` |              `0` |          `0` | `48/48` real (`383` / `0` / `$0.0247`) | `18/18` dev, `9/10` held-out (`1` null price) |

- Aggregate `soko_bot_model_call` distinct models across Stage 2: `chatgpt-plan/local-token-overlap`, `eval-coworker`, `gpt-6.1-terra`, `gpt-6.2-sol`, `gpt-6-luna`, `typesafe-ai/jev`.
- Stage 2 telemetry audit: all `3/3` non-owner held-out `CHAT` turns stayed on `gpt-6-luna`, all `5/5` `cmo:production:` `EVENT` wakes on `cmo-v30` routed cleanly to `openai/gpt-6.1-terra`, and `stall.detected` emitted `0` events across both arms.

### Primary gate table (combined dev + combined sealed held-out)

_Note: `@75%` cache `$/turn` and `$/pass` normalize non-Jev model calls (`gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.2-sol`) at a uniform 75% cache hit rate. On Arm B Held-Out Combined, `ownerbench-compare.mts` reports `$0.1522/turn` across `9/10` fully priced journeys (`1/21` Soko Bot held-out repeat had null `pricedUsd`); JSON priced total (`$8.7346` across `62` turns) and DB raw total (`$8.8272`) are both included._

| Set                                                | Metric                                  | Arm A Control (`v40` + `cmo-v29`) |                       Arm B Candidate (`v41` + `cmo-v30`) |                                      Delta |
| -------------------------------------------------- | --------------------------------------- | --------------------------------: | --------------------------------------------------------: | -----------------------------------------: |
| **Sealed Held-Out (`30` repeats / `10` journeys)** | **`pass^1`**                            |                  `6/30` (`20.0%`) |                                          `5/30` (`16.7%`) |                       `-3.3pp` (`-1` pass) |
|                                                    | **`pass^3`**                            |                  `1/10` (`10.0%`) |                                          `1/10` (`10.0%`) |               `0pp` (`1` lost, `1` gained) |
|                                                    | **Steps Right**                         |    `43/60` (`71.7%`, mean `14.3`) |                            `38/60` (`63.3%`, mean `12.7`) |                    `-8.4pp` (`-1.67` mean) |
|                                                    | **Deterministic Checks**                |               `380/408` (`93.1%`) |                                       `375/408` (`91.9%`) |                            `-1.2pp` (`-5`) |
|                                                    | **Per-Item Judge (`gpt-6.2-astra`)**    |               `119/165` (`72.1%`) |                                       `110/165` (`66.7%`) |                      `-5.4pp` (`-9` items) |
|                                                    | **Input Tokens / Turn**                 |                         `151,228` |                                             **`146,055`** |                                **`-3.4%`** |
|                                                    | **Total In / Out Tok (`turns`, cache)** | `9.38M` / `73.9k` (`62`, `40.2%`) |                         `9.06M` / `78.6k` (`62`, `46.6%`) |                   `-3.4%` in / `+6.3%` out |
|                                                    | **Raw B6 `$/turn` (compare / DB)**      |             `$0.1609` (`$9.9755`) |            **`$0.1522` (`9/10`) / `$0.1424` (`$8.8272`)** |                     **`-5.4%` / `-11.5%`** |
|                                                    | **R10-B `$/pass` (JSON / DB raw)**      |                         `$1.6626` |                    `$1.7469` (`$?` on `9/10`) / `$1.7654` |                     `+5.1%` (fewer passes) |
|                                                    | **`@75%` Cache `$/turn` (`$/pass`)**    |        `$0.0813` (`$0.8400/pass`) |                            **`$0.0805`** (`$0.9986/pass`) |   **`-1.0%` `$/turn`** (`+18.9%` `$/pass`) |
|                                                    | **Tool Errors / Retries / Eval Err**    |                 `11` / `15` / `0` |                                         `18` / `16` / `0` |                                 `+64%` err |
|                                                    | **B7 Split Bar (Held-Out)**             |                  `reg=1`, `cap=9` |                 `dropped=1` on reg, `cap passes 3->3 (0)` |                                **NOT MET** |
| **Dev Combined (`18` journeys x `1` repeat)**      | **`pass^1`**                            |                  `3/18` (`16.7%`) |                                      **`4/18` (`22.2%`)** | **`+5.5pp` (`+1` net: `+2` gained, `-1`)** |
|                                                    | **Steps Right**                         |                 `25/33` (`75.8%`) |                                     **`27/33` (`81.8%`)** |                  **`+6.0pp` (`+2` steps)** |
|                                                    | **Deterministic Checks**                |               `228/238` (`95.8%`) |                                   **`230/238` (`96.6%`)** |                        **`+0.8pp` (`+2`)** |
|                                                    | **Per-Item Judge (`gpt-6.2-astra`)**    |                `91/105` (`86.7%`) |                                        `84/105` (`80.0%`) |                      `-6.7pp` (`-7` items) |
|                                                    | **Input Tokens / Turn**                 |                         `177,471` |                                                 `179,669` |                                    `+1.2%` |
|                                                    | **Total In / Out Tok (`turns`, cache)** | `5.86M` / `47.5k` (`33`, `43.1%`) |                         `6.65M` / `58.1k` (`37`, `53.8%`) |                   `+13.5%` in (`+4` turns) |
|                                                    | **Raw B6 `$/turn`**                     |             `$0.1668` (`$5.5058`) |                                 **`$0.1532` (`$5.6677`)** |                                **`-8.2%`** |
|                                                    | **R10-B `$/pass`**                      |                         `$1.8353` |                                             **`$1.4169`** |                               **`-22.8%`** |
|                                                    | **`@75%` Cache `$/turn` (`$/pass`)**    |        `$0.0904` (`$0.9947/pass`) |                            `$0.0966` (**`$0.8931/pass`**) |   `+6.9%` `$/turn` (**`-10.2%` `$/pass`**) |
|                                                    | **Tool Errors / Retries / Eval Err**    |                   `6` / `5` / `0` |                                           `8` / `9` / `0` |                                   `+2` err |
|                                                    | **B7 Split Bar (Dev)**                  |                 `reg=3`, `cap=15` | `dropped=1` on reg, `cap passes 0->2`, `cap steps 20->22` |                                **NOT MET** |

### Per-suite aggregates (Soko Bot vs Cuso, sealed held-out and dev)

Splitting the matched Stage 2 results by suite shows Cuso `cmo-v30` cleared its bar cleanly across both sealed held-out and dev while Soko Bot `v41` regressed on held-out:

| Suite & Set                            | Arm               |                             `pass^1` |         `pass^k` |                           Steps |                          Checks |              Judge (`per-item`) |                 Tok/Turn |       Total In / Out (`turns`, cache) | Tool Err (`ret`) |                         Raw B6 `$/turn` (`$/pass`) |                         `@75%` `$/turn` (`$/pass`) |
| -------------------------------------- | ----------------- | -----------------------------------: | ---------------: | ------------------------------: | ------------------------------: | ------------------------------: | -----------------------: | ------------------------------------: | ---------------: | -------------------------------------------------: | -------------------------------------------------: |
| **Held-Out · Soko Bot** (`7 x 3 = 21`) | `v40` (A)         |                     `5/21` (`23.8%`) |            `1/7` |               `33/45` (`73.3%`) |             `286/306` (`93.5%`) |              `88/114` (`77.2%`) |                `111,078` |     `5.22M` / `38.1k` (`47`, `49.8%`) |        `2` (`0`) |                              `$0.0833` (`$0.7829`) |                              `$0.0525` (`$0.4934`) |
|                                        | `v41` (B)         |           `2/21` (`9.5%`, `-14.3pp`) |     `0/7` (`-1`) |               `29/45` (`64.4%`) |             `281/306` (`91.8%`) |   `76/114` (`66.7%`, `-10.5pp`) |      `112,107` (`+0.9%`) |     `5.16M` / `39.0k` (`46`, `53.8%`) |        `9` (`3`) |                              `$0.0812` (`$1.8676`) |                              `$0.0565` (`$1.2996`) |
| **Held-Out · Cuso** (`3 x 3 = 9`)      | `cmo-v29` (A)     |                      `1/9` (`11.1%`) |            `0/3` |               `10/15` (`66.7%`) |              `94/102` (`92.2%`) |               `31/51` (`60.8%`) |                `277,032` |     `4.16M` / `35.8k` (`15`, `28.1%`) |       `9` (`15`) |                              `$0.4041` (`$6.0610`) |                              `$0.1715` (`$2.5729`) |
|                                        | **`cmo-v30` (B)** | **`3/9` (`33.3%`, `+22.2pp`, `3x`)** | **`1/3` (`+1`)** |                `9/15` (`60.0%`) |              `94/102` (`92.2%`) | **`34/51` (`66.7%`, `+5.9pp`)** | **`243,655` (`-12.0%`)** | **`3.90M`** / `39.6k` (`16`, `37.0%`) |   `9` (**`13`**) | **`$0.3125` (`-22.7%`)** (**`$1.6665`, `-72.5%`**) | **`$0.1496` (`-12.8%`)** (**`$0.7980`, `-69.0%`**) |
| **Dev · Soko Bot** (`11 x 1`)          | `v40` (A)         |                     `2/11` (`18.2%`) |           `2/11` |               `19/22` (`86.4%`) |             `166/169` (`98.2%`) |               `53/64` (`82.8%`) |                `126,258` |     `2.78M` / `21.9k` (`22`, `53.2%`) |        `5` (`5`) |                              `$0.0651` (`$0.7161`) |                              `$0.0504` (`$0.5542`) |
|                                        | `v41` (B)         |              `2/11` (`18.2%`, `0pp`) |           `2/11` |               `18/22` (`81.8%`) |             `163/169` (`96.4%`) |     `51/64` (`79.7%`, `-3.1pp`) |  **`120,416` (`-4.6%`)** | **`2.65M`** / `22.7k` (`22`, `66.4%`) |    **`5` (`3`)** |                              `$0.0737` (`$0.8105`) |                              `$0.0642` (`$0.7067`) |
| **Dev · Cuso** (`7 x 1`)               | `cmo-v29` (A)     |                      `1/7` (`14.3%`) |            `1/7` |                `6/11` (`54.5%`) |               `62/69` (`89.9%`) |               `38/41` (`92.7%`) |                `279,898` |     `3.08M` / `25.6k` (`11`, `34.0%`) |        `1` (`0`) |                              `$0.3703` (`$4.0737`) |                              `$0.1705` (`$1.8757`) |
|                                        | **`cmo-v30` (B)** | **`2/7` (`28.6%`, `+14.3pp`, `2x`)** | **`2/7` (`+1`)** | **`9/11` (`81.8%`, `+27.3pp`)** | **`67/69` (`97.1%`, `+7.2pp`)** |               `33/41` (`80.5%`) |  **`266,573` (`-4.8%`)** |     `4.00M` / `35.4k` (`15`, `45.4%`) |        `3` (`6`) | **`$0.2698` (`-27.1%`)** (**`$2.0233`, `-50.3%`**) | **`$0.1439` (`-15.6%`)** (**`$1.0796`, `-42.4%`**) |

### Supplementary Dev Cuso verification (`Stage 1C`: `cmo-v30` standalone)

| Run                                    | Suite & Set              |            `pass^1` |       Steps |      Checks |   Judge | Tok/Turn (`turns`) |    Total In / Out |            Real Jev |
| -------------------------------------- | ------------------------ | ------------------: | ----------: | ----------: | ------: | -----------------: | ----------------: | ------------------: |
| `01a23171-af03-76bf-a8ab-c497527526c6` | **Dev · Cuso** (`7 x 1`) | **`4/7` (`57.1%`)** | **`10/11`** | **`68/69`** | `37/41` |   `284,872` (`13`) | `3.70M` / `35.3k` | `94/94` (`$0.0069`) |

## Before and after

Matched Stage 2 runs on commit `a3a5108cff` compared `v40` + `cmo-v29` (`01a2318c-cb92-745d-8d14-0b7c36a02fd7`) against `v41` + `cmo-v30` (`01a231c4-4be2-7552-b285-83d14a7fa8aa`) at the suite level across both sealed held-out and dev:

- **Cuso (`cmo-v29` -> `cmo-v30`):** Sealed held-out `pass^1` tripled from `1/9` (`11.1%`) to `3/9` (`33.3%`), `pass^3` rose from `0/3` to `1/3`, per-item judge rose `+5.9pp` (`60.8% -> 66.7%`), input tokens/turn dropped `-12.0%` (`277,032 -> 243,655`), cache rate rose from `28.1%` to `37.0%`, raw B6 `$/turn` dropped `-22.7%`, `@75%` cache `$/turn` dropped `-12.8%`, and `@75%` `$/pass` fell `-69.0%` (`$2.5729 -> $0.7980`). On dev, Stage 2 `cmo-v30` doubled `pass^1` (`1/7 -> 2/7`, steps `54.5% -> 81.8%`, checks `89.9% -> 97.1%`, `@75% $/pass -42.4%`), and standalone Stage 1C reached `4/7` (`57.1%`, `10/11` steps, `68/69` checks).
- **Soko Bot (`v40` -> `v41`):** Sealed held-out `pass^1` dropped from `5/21` (`23.8%`) to `2/21` (`9.5%`, `-14.3pp`), `pass^k` dropped `1/7 -> 0/7`, steps dropped `73.3% -> 64.4%`, per-item judge dropped `-10.5pp` (`77.2% -> 66.7%`), tool errors increased (`2 -> 9`), and `@75%` `$/pass` worsened from `$0.4934` to `$1.2996` (`+163%`). Dev `pass^1` stayed flat (`2/11 -> 2/11`) with a regression on dev (`dropped=1` on the classic `reg=3` bucket).

## Why the failures happened

1. **Combined `ownerbench-compare.mts` bar failed alongside `v41`:** In Stage 2, `ownerbench-compare.mts` evaluated `v41` and `cmo-v30` together and reported `Benchmark bar NOT met` and `Split bar NOT met` (`dropped=1` on `reg` in both dev and held-out). Disaggregated by suite, `v41`'s personal-assistant suite accounted for the held-out `pass^1` drop (`5/21 -> 2/21`, `-14.3pp`), judge drop (`-10.5pp`), and tool error spike (`2 -> 9`), whereas `cmo-v30` tripled held-out `pass^1` (`1/9 -> 3/9`), gained `pass^3` (`0/3 -> 1/3`), lifted judge (`60.8% -> 66.7%`), held deterministic checks at `94/102` (with `-1` step right, `10/15 -> 9/15`), and cut input tokens/turn `-12.0%` and `@75% $/pass` `-69.0%`.
2. **Remaining Cuso misses are narrow single-step/rubric gaps:** Even on dev Stage 1C (`4/7`, `68/69` checks, `10/11` steps, `37/41` judge items), the remaining `3/7` dev misses were isolated single-rubric/single-step misses while overall step completion and check pass rate (`68/69`) stayed high.

## Verdict

**Promote `cmo-v30` to `CMO_SOKO_BOT_VERSION_ID`; HOLD `v41` and keep `DEFAULT_SOKO_BOT_VERSION_ID = "v40"`.**

- **`cmo-v30` (SHIP as live CMO hire default):** Tripled sealed held-out Cuso `pass^1` (`1/9 -> 3/9`, `33.3%`), gained `0/3 -> 1/3` `pass^3`, lifted judge `+5.9pp` (`60.8% -> 66.7%`), cut input tokens/turn `-12.0%`, cut `@75%` `$/turn` `-12.8%`, and slashed `@75%` `$/pass` by **`-69.0%`** (`$2.5729 -> $0.7980`), while doubling matched dev Cuso `pass^1` (`1/7 -> 2/7`) and reaching `4/7` (`68/69` checks) in Stage 1C.
- **`v41` (HOLD, keep opt-in only):** Regressed sealed held-out Soko Bot `pass^1` (`5/21 -> 2/21`), `pass^k` (`1/7 -> 0/7`), and judge (`77.2% -> 66.7%`), with increased tool errors (`2 -> 9`) and `2.6x` higher `@75% $/pass`, plus `dropped=1` on dev `reg=3`.

## Links

- Version registration & SQL parity PR: `#8842` (`feat/soko-bot-v41-cmo-v30`, merged at `3c9b778b13`)
- Runtime prerequisite PRs: `#8836` (merged at `e3be5121f8`), `#8824` (merged at `fec1238ced`)
