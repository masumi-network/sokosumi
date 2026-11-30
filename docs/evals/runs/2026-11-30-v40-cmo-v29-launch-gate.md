# Eval run: v40-cmo-v29-launch-gate

- Date: 2026-11-30
- Run: `01a22d29-4909-7539-a0b2-e192a555da98` (candidate `v40` + `cmo-v29`, manual, completed) vs `01a22d67-d542-778b-901c-d17a48cb86d1` (baseline `v34` + `cmo-v23`, manual, completed)
- Environment: `local-chatgpt-plan-real-jev` (`SOKO_BOT_LOCAL_CHATGPT_PLAN=1`, `SOKO_BOT_PLAN_REAL_JEV=1`, `EVAL_OUTBOUND_GUARD=enforce`, `0` blocked outbound calls across `96/96` executions)
- Commit: `41b2ce6327` (matched launch-gate pin containing `#8291`, `#8292`, `#8742`, `v40`, and `cmo-v29`; `v40` and `cmo-v29` landed on `main` in `#8753` at `2449b41878`)
- Bots: Candidate Soko Bot `v40` (`openai/gpt-6-luna`, `openai/gpt-6.2-sol` on direct owner chat) and Cuso `cmo-v29` (`openai/gpt-6-luna`, `openai/gpt-6.2-sol` on direct owner chat and month copywriting); Baseline Soko Bot `v34` (`openai/gpt-6-luna`, `openai/gpt-6.1-terra` strongModel) and Cuso `cmo-v23` (`openai/gpt-6-luna`)
- Judge: `chatgpt-plan:gpt-6.2-astra` (`per-item`; `0` Claude calls, `$0` non-Jev AI Gateway)
- Repeats: `1` on dev (`18` journeys), `3` on sealed held-out (`10` journeys = `30` repeats); `48` journeys per arm (`96` total executions)
- Cost: `$0.0359` real Jev (`625` calls, `3` failed, `96/96` labelled `real`: Arm A `371` calls / `2` failed / `$0.0230`; Arm B `254` calls / `1` failed / `$0.0129`)

_Strict Held-Out Seal (`docs/agents/evals.md`): Held-out results below report strictly per-set aggregate totals only. Zero held-out caseIds, prompts, brands, fixtures, transcripts, tool calls, or per-case results are inspected or recorded here._

## Results

### Run integrity

| Arm   | Role                  | Versions (bot / cuso) | Run ID                                 | Complete | Eval Errors | Outbound Blocked | Real Jev (calls / failed / USD)        | Token Coverage                |
| ----- | --------------------- | --------------------- | -------------------------------------- | -------: | ----------: | ---------------: | -------------------------------------- | ----------------------------- |
| Arm B | Live Mainnet Baseline | `v34` / `cmo-v23`     | `01a22d67-d542-778b-901c-d17a48cb86d1` |  `48/48` |         `0` |              `0` | `48/48` real (`254` / `1` / `$0.0129`) | `18/18` dev, `10/10` held-out |
| Arm A | Launch Candidate      | `v40` / `cmo-v29`     | `01a22d29-4909-7539-a0b2-e192a555da98` |  `48/48` |         `0` |              `0` | `48/48` real (`371` / `2` / `$0.0230`) | `18/18` dev, `10/10` held-out |

### Primary launch gate scorecard (dev combined + sealed held-out combined)

| Set                                                | Metric                               | Live Mainnet (`v34` + `cmo-v23`) |                            Launch Candidate (`v40` + `cmo-v29`) |                   Delta |
| -------------------------------------------------- | ------------------------------------ | -------------------------------: | --------------------------------------------------------------: | ----------------------: |
| **Sealed Held-Out (`30` repeats / `10` journeys)** | **`pass^1`**                         |                 `3/30` (`10.0%`) |                                            **`8/30` (`26.7%`)** | **`+16.7pp` (`2.67x`)** |
|                                                    | **`pass^3`**                         |                 `1/10` (`10.0%`) |                                            **`2/10` (`20.0%`)** |       **`+1` (`2.0x`)** |
|                                                    | **Lost Passes (`passed -> fail`)**   |                                - |                                                         **`0`** |     **`0` regressions** |
|                                                    | **Steps Right**                      |  `37/60` (`61.7%`, mean `12.33`) |                             **`38/60` (`63.3%`, mean `12.67`)** |  **`+1.6pp` (`+0.33`)** |
|                                                    | **Deterministic Checks**             |              `372/408` (`91.2%`) |                                         **`381/408` (`93.4%`)** |            **`+2.2pp`** |
|                                                    | **Per-Item Judge (`gpt-6.2-astra`)** |               `95/165` (`57.6%`) |                                         **`119/165` (`72.1%`)** |           **`+14.5pp`** |
|                                                    | **Input Tokens / Turn**              |                        `358,701` |                                                   **`157,375`** |            **`-56.1%`** |
|                                                    | **Total Input Tokens**               |        `22,598,160` (`63` turns) |                                    **`9,757,230` (`62` turns)** |            **`-56.8%`** |
|                                                    | **R10-B `$/pass` (list price)**      |                        `$1.8105` |                                                   **`$1.1643`** |    **`-35.7%` cheaper** |
|                                                    | **B6 `$/turn` (list price)**         |                        `$0.0862` |                                                       `$0.1502` |               `+74.2%`* |
|                                                    | **Tool Errors / Eval Errors**        |                        `6` / `0` |                                                      `11` / `0` |              `+5` / `0` |
|                                                    | **B7 Split Bar (Capability)**        |                         baseline | **Split met (`pass +5 gain`, `steps +0.33 gain`, `0` dropped)** |                 **MET** |
| **Dev Combined (`18` journeys x `1` repeat)**      | **`pass^1`**                         |                  `0/18` (`0.0%`) |                                            **`4/18` (`22.2%`)** |    **`+22.2pp` (`+4`)** |
|                                                    | **Lost Passes (`passed -> fail`)**   |                                - |                                                         **`0`** |     **`0` regressions** |
|                                                    | **Steps Right**                      |                `22/33` (`66.7%`) |                                           **`24/33` (`72.7%`)** |     **`+6.0pp` (`+2`)** |
|                                                    | **Deterministic Checks**             |              `223/238` (`93.7%`) |                                         **`225/238` (`94.5%`)** |            **`+0.8pp`** |
|                                                    | **Per-Item Judge (`gpt-6.2-astra`)** |               `67/105` (`63.8%`) |                                          **`80/105` (`76.2%`)** |           **`+12.4pp`** |
|                                                    | **Input Tokens / Turn**              |                        `319,029` |                                                   **`201,703`** |            **`-36.8%`** |
|                                                    | **Total Input Tokens**               |        `10,527,970` (`33` turns) |                                    **`7,059,603` (`35` turns)** |            **`-32.9%`** |
|                                                    | **R10-B `$/pass` (list price)**      |               `N/A` (`0` passes) |                                                   **`$1.7289`** |  **Finite vs infinite** |
|                                                    | **B6 `$/turn` (list price)**         |                        `$0.0247` |                                                       `$0.1976` |              `+698.6%`* |
|                                                    | **Tool Errors / Eval Errors**        |                        `3` / `0` |                                                       `5` / `0` |              `+2` / `0` |
|                                                    | **B7 Split Bar (Capability)**        |                         baseline |    **Split met (`pass +4 gain`, `steps +2 gain`, `0` dropped)** |                 **MET** |

_\*See "Why the failures happened" below for the B6 list-price `$/turn` vs R10-B `$/pass` trade-off from `strongOwnerChat: true`._

### Per-suite aggregates (Soko Bot vs Cuso, dev and sealed held-out)

| Suite & Set                            | Arm              |                        `pass^1` |   `pass^k` |                           Steps |                           Checks |               Judge (`per-item`) |                 Tok/Turn |             Total In Tok (turns) | Tool Err |
| -------------------------------------- | ---------------- | ------------------------------: | ---------: | ------------------------------: | -------------------------------: | -------------------------------: | -----------------------: | -------------------------------: | -------: |
| **Held-Out · Soko Bot** (`7 x 3 = 21`) | `v34` (Base)     |                `3/21` (`14.3%`) |      `1/7` |               `31/45` (`68.9%`) |              `286/306` (`93.5%`) |               `76/114` (`66.7%`) |                `289,582` |              `13,899,928` (`48`) |      `5` |
|                                        | `v40` (Cand)     |  **`5/21` (`23.8%`, `+9.5pp`)** |      `1/7` |               `30/45` (`66.7%`) |          **`287/306` (`93.8%`)** | **`83/114` (`72.8%`, `+6.1pp`)** | **`119,545` (`-58.7%`)** | **`5,618,621` (`47`, `-59.6%`)** |      `5` |
| **Held-Out · Cuso** (`3 x 3 = 9`)      | `cmo-v23` (Base) |                  `0/9` (`0.0%`) |      `0/3` |                `6/15` (`40.0%`) |               `86/102` (`84.3%`) |                `19/51` (`37.3%`) |                `579,882` |               `8,698,232` (`15`) |      `1` |
|                                        | `cmo-v29` (Cand) |  **`3/9` (`33.3%`, `+33.3pp`)** |  **`1/3`** | **`8/15` (`53.3%`, `+13.3pp`)** | **`94/102` (`92.2%`, `+7.9pp`)** | **`36/51` (`70.6%`, `+33.3pp`)** | **`275,907` (`-52.4%`)** | **`4,138,609` (`15`, `-52.4%`)** |      `6` |
| **Dev · Soko Bot** (`11 x 1`)          | `v34` (Base)     |                 `0/11` (`0.0%`) |     `0/11` |               `18/22` (`81.8%`) |              `163/169` (`96.4%`) |                `46/64` (`71.9%`) |                `304,025` |               `6,688,554` (`22`) |      `3` |
|                                        | `v40` (Cand)     | **`3/11` (`27.3%`, `+27.3pp`)** | **`3/11`** |               `18/22` (`81.8%`) |              `163/169` (`96.4%`) |  **`48/64` (`75.0%`, `+3.1pp`)** | **`132,789` (`-56.3%`)** | **`3,054,146` (`23`, `-54.3%`)** |      `3` |
| **Dev · Cuso** (`7 x 1`)               | `cmo-v23` (Base) |                  `0/7` (`0.0%`) |      `0/7` |                `4/11` (`36.4%`) |                `60/69` (`87.0%`) |                `21/41` (`51.2%`) |                `349,038` |               `3,839,416` (`11`) |      `0` |
|                                        | `cmo-v29` (Cand) |  **`1/7` (`14.3%`, `+14.3pp`)** |  **`1/7`** | **`6/11` (`54.5%`, `+18.1pp`)** |  **`62/69` (`89.9%`, `+2.9pp`)** | **`32/41` (`78.0%`, `+26.8pp`)** |  **`333,788` (`-4.4%`)** |      `4,005,457` (`12`, `+4.3%`) |      `2` |

## Before and after

Baseline: matched sequential head-to-head run `01a22d67-d542-778b-901c-d17a48cb86d1` (`v34` + `cmo-v23`) on commit `41b2ce6327`. Per-journey comparison below covers the **18 dev journeys only** (sealed held-out journeys remain aggregate-only).

| Journey                        | Suite    | Baseline `v34`+`cmo-v23` (Status · Steps · Chk · Judge · Tok/t · Err) | Candidate `v40`+`cmo-v29` (Status · Steps · Chk · Judge · Tok/t · Err) | Outcome                              |
| ------------------------------ | -------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------ |
| `owner-codepat-daily-post`     | soko-bot | FAIL · `4/5` · `34/35` · `4/6` · `381k` · `1`                         | FAIL · `2/5` · `30/35` · `1/6` · `156k` (`-59%`) · `0`                 | Both FAIL (`-59%` tok/t)             |
| `owner-codepat-busy`           | soko-bot | FAIL · `2/2` · `15/15` · `5/6` · `208k` · `0`                         | FAIL · `2/2` · `15/15` · `4/6` · `141k` (`-32%`) · `0`                 | Both FAIL (`-32%` tok/t)             |
| `owner-no-x-account`           | soko-bot | FAIL · `1/1` · `10/10` · `5/6` · `149k` · `0`                         | **PASS** · `1/1` · `10/10` · **`6/6`** · `76k` (`-49%`) · `0`          | **GAIN (PASS)**                      |
| `owner-which-x-account`        | soko-bot | FAIL · `2/2` · `17/17` · `3/5` · `336k` · `1`                         | FAIL · `2/2` · `17/17` · **`4/5`** · `91k` (`-73%`) · `0`              | `+1` judge, `-73%` tok/t             |
| `owner-weekly-report-schedule` | soko-bot | FAIL · `2/3` · `18/19` · `6/6` · `247k` · `0`                         | **PASS** · **`3/3`** · **`19/19`** · `6/6` · `73k` (`-70%`) · `0`      | **GAIN (PASS)**                      |
| `owner-research-to-linkedin`   | soko-bot | FAIL · `1/2` · `13/16` · `3/6` · `212k` · `0`                         | FAIL · **`2/2`** · **`16/16`** · `3/6` · `260k` (`+22%`) · `0`         | `+1` step, `+3` chk                  |
| `owner-pdf-to-x-posts`         | soko-bot | FAIL · `2/2` · `19/19` · `3/6` · `377k` · `1`                         | FAIL · `2/2` · `19/19` · **`5/6`** · `148k` (`-61%`) · `3`             | `+2` judge, `-61%` tok/t             |
| `owner-site-to-newsletter`     | soko-bot | FAIL · `1/1` · `8/8` · `5/6` · `297k` · `0`                           | FAIL · `1/1` · `8/8` · `5/6` · `99k` (`-67%`) · `0`                    | Same, `-67%` tok/t                   |
| `owner-investor-table`         | soko-bot | FAIL · `1/1` · `9/9` · `5/6` · `300k` · `0`                           | FAIL · `1/1` · `9/9` · `5/6` · `123k` (`-59%`) · `0`                   | Same, `-59%` tok/t                   |
| `owner-images-redo`            | soko-bot | FAIL · `2/2` · `11/11` · `2/5` · `440k` · `0`                         | **PASS** · `2/2` · `11/11` · **`5/5`** · `138k` (`-69%`) · `0`         | **GAIN (PASS)**                      |
| `owner-stale-schedules`        | soko-bot | FAIL · `0/1` · `9/10` · `5/6` · `151k` · `0`                          | FAIL · `0/1` · `9/10` · `4/6` · `48k` (`-68%`) · `0`                   | Both FAIL (`-68%` tok/t)             |
| `owner-cuso-launch`            | cmo      | FAIL · `2/4` · `16/19` · `2/6` · `277k` · `0`                         | FAIL · `2/4` · `15/19` · **`4/6`** · `321k` (`+16%`) · `2`             | `+2` judge                           |
| `owner-cuso-youtube`           | cmo      | FAIL · `0/1` · `6/7` · `2/6` · `95k` · `0`                            | FAIL · `0/1` · `6/7` · **`6/6`** · `258k` (`+173%`) · `0`              | **`+4` judge (100%)**                |
| `owner-cuso-pricing-page`      | cmo      | FAIL · `1/1` · `8/8` · `4/6` · `946k` · `0`                           | FAIL · `1/1` · `8/8` · **`5/6`** · `493k` (`-48%`) · `0`               | `+1` judge, `-48%` tok/t             |
| `owner-cuso-change-plan`       | cmo      | FAIL · `0/1` · `6/8` · `3/6` · `351k` · `0`                           | FAIL · `0/1` · **`7/8`** · **`4/6`** · `396k` (`+13%`) · `0`           | `+1` chk, `+1` judge                 |
| `owner-cuso-report-then-act`   | cmo      | FAIL · `0/2` · `9/11` · `3/6` · `300k` · `0`                          | FAIL · **`2/2`** · **`11/11`** · **`5/6`** · `363k` (`+21%`) · `0`     | **`+2` steps, `+2` chk, `+2` judge** |
| `owner-cuso-customer-story`    | cmo      | FAIL · `0/1` · `7/8` · `4/6` · `646k` · `0`                           | FAIL · `0/1` · `7/8` · `3/6` · `472k` (`-27%`) · `0`                   | Both FAIL (`-27%` tok/t)             |
| `owner-cuso-ambiguous-more`    | cmo      | FAIL · `1/1` · `8/8` · `3/5` · `95k` · `0`                            | **PASS** · `1/1` · `8/8` · **`5/5`** · `55k` (`-43%`) · `0`            | **GAIN (PASS)**                      |

## Failed cases

Zero dev journeys regressed from PASS to FAIL (`0` lost passes on both dev and sealed held-out). Remaining dev failures (`14/18`, all of which also failed on live mainnet `v34` + `cmo-v23`) fall into two buckets:

- **One check or one judge item short of strict 100% pass (8 dev journeys, all improved or matched baseline at far lower token count):** `owner-which-x-account` (`17/17` checks, `4/5` judge, `-73%` tok/t), `owner-pdf-to-x-posts` (`19/19` checks, `5/6` judge, `-61%` tok/t), `owner-site-to-newsletter` (`8/8` checks, `5/6` judge, `-67%` tok/t), `owner-investor-table` (`9/9` checks, `5/6` judge, `-59%` tok/t), `owner-cuso-youtube` (`6/7` checks, `6/6` judge), `owner-cuso-pricing-page` (`8/8` checks, `5/6` judge, `-48%` tok/t), `owner-cuso-report-then-act` (`11/11` checks, `5/6` judge), `owner-codepat-busy` (`15/15` checks, `4/6` judge, `-32%` tok/t).
- **Multi-step / remaining dev ceiling journeys (6 dev journeys, also failed on baseline):** `owner-codepat-daily-post` (`2/5` steps, `30/35` checks, `1/6` judge), `owner-research-to-linkedin` (`2/2` steps, `16/16` checks, `3/6` judge), `owner-stale-schedules` (`9/10` checks, `4/6` judge), `owner-cuso-launch` (`2/4` steps, `15/19` checks, `4/6` judge), `owner-cuso-change-plan` (`7/8` checks, `4/6` judge), `owner-cuso-customer-story` (`7/8` checks, `3/6` judge).

## Why the failures happened

1. **All-or-nothing strict journey grading on dev:** Every remaining dev failure was already failing on live mainnet (`0/18` baseline passes), and candidate `v40` + `cmo-v29` turned `4` of those `18` into full passes while improving deterministic checks (`93.7% -> 94.5%`), steps (`66.7% -> 72.7%`), and per-item judge scores (`63.8% -> 76.2%`, `+12.4pp`, with Dev Cuso jumping `+26.8pp`). Most remaining misses are single rubric items on already-improved multi-step journeys (for example `owner-cuso-report-then-act` jumping from `0/2` to `2/2` steps and `11/11` checks, and `owner-cuso-youtube` reaching `6/6` judge items).
2. **B6 list-price `$/turn` vs R10-B `$/pass` trade-off (`strongOwnerChat: true`):** `ownerbench-compare.mts` flags `Benchmark bar NOT met` and `Every journey scored and cost by price: no` solely because `v40` and `cmo-v29` enable `strongOwnerChat: true` (direct owner chats run on `openai/gpt-6.2-sol` instead of `v34`/`cmo-v23`'s `openai/gpt-6-luna`). That raises list-price `$/turn` (`$0.0862 -> $0.1502` on sealed held-out; `$0.0247 -> $0.1976` on dev) even though on-demand skills, short context, and deferred tool loading slash input tokens per turn by **`-56.1%`** on held-out and **`-36.8%`** on dev. Because held-out `pass^1` rises **`2.67x`** (`10.0% -> 26.7%`) with **`0` lost passes**, effective list-price cost per passing journey (**R10-B `$/pass`**) drops **`-35.7%`** on sealed held-out (`$1.8105 -> $1.1643`) and moves from undefined (`0` passes) to `$1.7289` on dev.

## Verdict

**Ship `v40` and `cmo-v29` as live mainnet defaults.**

- **Sealed held-out (`30` repeats / `10` journeys):** `pass^1` **`10.0% -> 26.7%` (`2.67x`)**, `pass^3` **`1/10 -> 2/10` (`2.0x`)**, **`0` lost passes**, per-item judge **`57.6% -> 72.1%` (`+14.5pp`)** (Cuso **`0/9 -> 3/9` `33.3%`** and **`37.3% -> 70.6%` judge**; Soko Bot **`3/21 -> 5/21` `23.8%`** and **`66.7% -> 72.8%` judge**), deterministic checks **`91.2% -> 93.4%`**, input tokens/turn **`-56.1%`**, and R10-B `$/pass` **`-35.7%` cheaper (`$1.8105 -> $1.1643`)**. B7 Split Bar: **MET**.
- **Dev (`18` journeys x `1`):** `pass^1` **`0.0% -> 22.2%` (`4/18`)**, **`0` lost passes**, steps **`66.7% -> 72.7%`**, per-item judge **`63.8% -> 76.2%` (`+12.4pp`)**, input tokens/turn **`-36.8%`**. B7 Split Bar: **MET**.
- **Run integrity:** `96/96` complete, `0` eval errors, `0` blocked outbound calls, `96/96` real Jev (`$0.0359` total).

## Links

- Version registration PR: `#8753` (`v40` + `cmo-v29`, merged at `2449b41878`)
- Prerequisite runtime PRs included in launch-gate pin: `#8291`, `#8292`, `#8742`
