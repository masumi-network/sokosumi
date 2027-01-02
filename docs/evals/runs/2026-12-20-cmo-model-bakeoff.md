# Eval run: cmo-model-bakeoff

- Date: 2026-12-20
- Run: local lab, `pnpm --filter @sokosumi/core cmo:bakeoff` (`apps/core/scripts/cmo-model-bakeoff.test.ts`)
- Environment: local, no database, real AI Gateway calls. No production data or live Cusos touched.
- Commit: branch `chore/cmo-model-bakeoff` on `6889616c58`
- Bots: Cuso cmo-v42 prompts and rules, each job's model swapped for the contender
- Judge: pictures `anthropic/claude-sonnet-5` (the production reviewer); research `anthropic/claude-sonnet-5`, temperature 0, mean of two reads; strategy is judged by Cuso's own plan checks
- Repeats: 3 per brand for research and pictures, 1 for strategy, 2 for the reviewer
- Cost: $19.50 recorded by the script (budget $40)

## Answer

Keep Sol on every job it runs today, and keep Sonnet as the reviewer for now. No production model changes.

| Job               | Today  | Best result                         | Recommendation                    | Confidence |
| ----------------- | ------ | ----------------------------------- | --------------------------------- | ---------- |
| Monthly strategy  | Sol    | Sol 3/3 at $0.23 per accepted plan  | Keep Sol                          | High       |
| Pictures          | Sol    | Sol 6/9 at $0.33 per accepted still | Keep Sol                          | Medium     |
| Industry research | Sol    | Sol 8/9 at $0.20 per accepted run   | Keep Sol                          | High       |
| Creative reviewer | Sonnet | Helium agrees with Sonnet on 33/34  | Keep Sonnet; test Helium at scale | Low        |

Cost per accepted result counts every Gateway call a job makes: retries, rejected renders, repairs, prescreens and the harness's own Sonnet reviews. Calls made only to judge the result (the research judge, the extra acceptance review of a finished picture) are left out.

## Results

### 1. Monthly strategy: Sol vs Carbon vs Neon

Accepted means Cuso's save path took the plan: the issues refusal, `cmoNonStandardPillarProblems`, `parseMarketingPlan`, the hard rules (`cmoPlanRulesBrokenSince`) and `cmoPlanProblemsSince` all came back clean, within the 250-second step and the usual repair loop. The brief, memo, prompts and repair loop are Cuso's own (`requestCmoStrategy`, `generateCmoStrategyMemo`, `cmoStrategyStepSystem`, `answer`, `cmoRepairLoop`). One run per brand.

| Model                    | Runs | Accepted | $ total | $ per accepted | Median s | Notes                                |
| ------------------------ | ---- | -------- | ------- | -------------- | -------- | ------------------------------------ |
| `openai/gpt-6.2-sol`     | 3    | 3        | 0.679   | 0.226          | 163      | One repair round each, then clean    |
| `google/gemini-4-carbon` | 3    | 0        | 0.086   | none accepted  | 250      | Ran out of the 250 s step every time |
| `google/gemini-4-neon`   | 3    | 0        | 0.314   | none accepted  | 250      | Ran out of the 250 s step every time |

To see whether Gemini fails on time or on quality, one nmkr.io run per model got 350 extra seconds (`BAKEOFF_EXTRA_MS`, not part of the grid):

- Neon finished and the plan passed every check, at $0.504 and 297 s: 2.2 times Sol's cost and 1.8 times its time.
- Carbon got no answer within the Gateway's 300-second header timeout.

Gemini also could not take the strategy tool as Cuso sends it. Google refuses the `answer_strategy` schema ("too many states for serving") until the `minLength`/`maxLength`/`minItems`/`maxItems` limits leave the wire schema. The lab drops them for Gemini only. The AI SDK still checks every answer against the full Zod schema. Production would need the same change before any Gemini model could run this step.

Recommendation: keep Sol. High confidence. A different Gemini result would need a step budget near 300 s and the schema change, and even then Neon costs twice as much per accepted plan.

### 2. Pictures: Sol vs Neon vs Helium

`runPieceHarness` in still mode, 1080×1350, Instagram, with production defaults (budget $0.85, Sonnet reviews, Haiku prescreen). Accepted means the final Sonnet review found no p0 and gave craftScore 6 or more. When the harness cleared its last review because the copy changed, one extra Sonnet review of the final PNG decided it; that call is not counted in the job's cost.

| Model                  | Brand              | Runs | Accepted | $ total | $ per accepted | Median s | Retries |
| ---------------------- | ------------------ | ---- | -------- | ------- | -------------- | -------- | ------- |
| `openai/gpt-6.2-sol`   | nmkr.io            | 3    | 3        | 0.431   | 0.144          | 39       | 1       |
| `openai/gpt-6.2-sol`   | cmo.xyz            | 3    | 3        | 0.686   | 0.229          | 87       | 3       |
| `openai/gpt-6.2-sol`   | Blue Bottle Coffee | 3    | 0        | 0.845   | none accepted  | 147      | 0       |
| `openai/gpt-6.2-sol`   | **all**            | 9    | 6        | 1.962   | 0.327          | 88       | 4       |
| `google/gemini-4-neon` | nmkr.io            | 3    | 3        | 0.435   | 0.145          | 76       | 0       |
| `google/gemini-4-neon` | cmo.xyz            | 3    | 2        | 1.047   | 0.524          | 144      | 4       |
| `google/gemini-4-neon` | Blue Bottle Coffee | 3    | 1        | 1.141   | 1.141          | 240      | 1       |
| `google/gemini-4-neon` | **all**            | 9    | 6        | 2.622   | 0.437          | 144      | 5       |
| `google/gemini-helium` | nmkr.io            | 3    | 3        | 0.500   | 0.167          | 56       | 2       |
| `google/gemini-helium` | cmo.xyz            | 3    | 2        | 0.703   | 0.352          | 140      | 5       |
| `google/gemini-helium` | Blue Bottle Coffee | 3    | 0        | 1.119   | none accepted  | 240      | 0       |
| `google/gemini-helium` | **all**            | 9    | 5        | 2.322   | 0.464          | 151      | 7       |

Retries are extra renders and copy redrafts inside the harness. Without Blue Bottle, the two brands with a full brand kit give Sol 6/6 at $0.19 per accepted still, Helium 5/6 at $0.24 and Neon 5/6 at $0.30. Sol is also about twice as fast.

Blue Bottle is a stress case. Its site refused our browser, so its kit had no logo, colours or site picture. Sol stopped without a finished piece 3 times out of 3. Helium ran out of the harness's 240-second budget 3 times. Neon did the same twice and finished once. That Sol stops on a bare kit is worth its own look, separate from model choice.

For both Gemini models the lab sets thinking to low when Cuso sets no effort, as the harness sets low for Sol. With Gemini's default thinking, every Gemini run failed in its first step: the thinking used up the step's output allowance before the forced `draft_copy` call.

Recommendation: keep Sol. Medium confidence: 3 runs per brand, and only two brands produced pictures. Helium matched Sol on nmkr.io (3/3, $0.17 against $0.14). It would take a larger run where Helium keeps that rate on more brands, and a production thinking setting for Gemini, to change this.

### 3. Industry research: Sol vs Helium

`cmoIndustryResearch` with Cuso's prompts and buckets. Exa has no key here, so every brand's search results were collected once through the Gateway's Perplexity search and frozen. Every contender reads the same frozen results, cut to Exa's 700-character passages.

Accepted means one fixed judge (Sonnet, temperature 0, mean of two reads) found at least 75% of the items on topic, at most 15% repeats, and at least 50 distinct on-topic items.

| Model                  | Runs | Accepted | $ total | $ per accepted | Median s | Median repeats | Notes                                         |
| ---------------------- | ---- | -------- | ------- | -------------- | -------- | -------------- | --------------------------------------------- |
| `openai/gpt-6.2-sol`   | 9    | 8        | 1.581   | 0.198          | 44       | 11%            | One reject: plausible.io, 17% repeats         |
| `google/gemini-helium` | 9    | 1        | 2.269   | 2.269          | 52       | 25%            | On topic, but repeats itself; no prompt cache |

Helium stayed on topic (77–98%) but repeated the same point in 13–33% of its items. It also cost more per run than Sol ($0.25 against $0.18), despite lower token prices: about 18,000 reasoning tokens per run against Sol's 1,800, and no cached input.

Recommendation: keep Sol. High confidence: Helium costs more per run before quality is counted. A Helium setting with much less thinking, and a repeat rate near Sol's, would be needed to change this.

### 4. Creative reviewer: Sonnet vs Helium

`reviewStillOrCarouselWithClaude` on the same previews Cuso sends (full still plus 375 px phone preview), the same headline, caption and brief. "Ships" means no p0 and craftScore 6 or more. Two runs per picture.

The set is 17 pictures from this run, labelled by eye before either reviewer ran:

- 7 good: finished stills with a clean headline, a readable logo and nothing cut off.
- 2 real bad: the calibration still where the NMKR logo sits on the headline, and a Neon cmo.xyz still whose headline touches the top edge.
- 7 made bad from good stills with one defect each: headline cut off at the top (1), grey haze over everything (2), a wrong typed domain drawn twice (2), content squeezed into the top third (2).
- 1 relabelled: a Neon nmkr.io still first labelled good. Helium's first pass flagged its black logo on dark concrete; zoomed in, the logo is unreadable, so it is now bad.

One good still was dropped as disputed: Blue Bottle with a typed name instead of the logo.

| Model                       | Verdicts | Match label | Bad caught | Good passed | $ total | $ per review | Median s |
| --------------------------- | -------- | ----------- | ---------- | ----------- | ------- | ------------ | -------- |
| `anthropic/claude-sonnet-5` | 34       | 32/34       | 18/20      | 14/14       | 0.560   | 0.016        | 12       |
| `google/gemini-helium`      | 34       | 33/34       | 19/20      | 14/14       | 0.281   | 0.008        | 8        |

- Helium gave the same verdict as Sonnet on 33 of 34 pictures. The one split is the relabelled dark-logo still: Sonnet passed it both times, and Helium failed it once and passed it once.
- Without that still, both reviewers match every label (32/32).
- Sonnet gave the same verdict in both runs on 17 of 17 pictures, Helium on 16 of 17.
- Helium costs half as much per review and is about a third faster.

A first pass, before the caption fix below, gave Sonnet 33/36, Helium 32/36 and agreement on 31/36. It sent 6 captions cut at 400 characters, a bug in this script that is now fixed. Sonnet failed one good still for a caption that "ends abruptly", which the cut caused.

Recommendation: keep Sonnet for now. Low confidence. Helium agreed with Sonnet as often as Sonnet agreed with itself, at half the price. But the set is small, most bad pictures were made by hand, and the one relabel came from Helium's own flag.

Two things would change this:

- A labelled set of 50 or more real pieces Cuso's reviewer rejected or passed in production.
- A Helium route that meets the EU rule. Helium has only a US price on the Gateway today, so it cannot be an EU-pinned judge under `model-policy.ts`.

## Failed cases

- Strategy, Carbon and Neon: all six runs stopped at the 250 s step budget. The Gemini schema refusal is described above.
- Pictures:
  - Sol on Blue Bottle: "Piece harness stopped without a finalized piece", 3 of 3.
  - Neon and Helium: timed out at the 240 s harness budget, 5 runs between them (Neon twice on Blue Bottle; Helium three times). Neon was also rejected once on cmo.xyz (headline at the top edge, logo jammed against it) and Helium once on cmo.xyz.
- Research: Helium was rejected 8 of 9 times on repeats; Sol once (plausible.io, 17% repeats, but the most distinct items of any run at 99).

## Why the failures happened

- Gemini needs two changes to run Cuso's calls at all:
  - thinking set to low where Cuso sets no effort;
  - no length or count limits in tool schemas.

  The lab applies both for Gemini only. Production has neither.
- Gemini Neon and Carbon at Cuso's strategy effort ("high") are slower than the 250 s step allows.
- Blue Bottle's bare brand kit is hard for every model. Sol stops instead of timing out.
- Helium's research repeats itself. The judge flagged duplicate groups, not off-topic items.

Excluded as infrastructure and rerun, with their cost still in the $19.50 total:

- runs that failed because an earlier hung render kept the process's one browser;
- runs during a short Vercel firewall rate limit (HTTP 429 "Security Checkpoint");
- one image-model (`microsoft/mai-image-2.7`) timeout.

## Not measured

- **Short-video renders.** Skipped for budget and because the shell's fal key is exhausted. The picture job covers the shared harness steps.
- **Exa and fal.** Exa search was replaced by frozen Perplexity results through the Gateway. fal Content Studio renders were replaced by Gateway image models (gpt-image-2.6-flare, Muse, MAI), as Studio does when it has no `FAL_KEY`.
- **Strategy checks outside the save path.** Jev's language, side-channel and offer-drift checks, the claims spread and the trend packet were not run. Strategy used only the Sol research from this run as its industry input.
- **cmo.xyz.** It has no Brand Brain fixture, so it was used for pictures only. plausible.io replaced it for research and strategy.
- **Research thresholds.** They were changed from 80% / 10% / 60 to 75% / 15% / 50 after one Sol run and before any Helium run. Every run was then re-judged with the final two-read judge.
- **Aborted Gemini calls.** Calls aborted by the step budget report no usage, so they show as $0. If the Gateway bills aborted calls, Carbon and Neon strategy cost more than shown.
- **Model policy.** Contenders ran through the existing local-only `SOKO_BOT_LAB_GLOBAL_MODELS=true` path of `model-policy.ts`, with no policy change. Carbon kept its EU Vertex pin; Neon and Helium ran on global zero-retention routing.

## Spend

| Folder                                      | $     |
| ------------------------------------------- | ----- |
| Research (runs, seeding, judge, re-judge)   | 6.55  |
| Strategy grid                               | 1.81  |
| Strategy diagnostics (schema probe, +350 s) | 0.98  |
| Pictures (incl. pre-fix Gemini runs)        | 8.25  |
| Picture diagnostic                          | 0.17  |
| Reviewer (both passes)                      | 1.75  |
| **Total**                                   | 19.50 |

The team's AI Gateway counter went from $1586.85 to $1620.97 over the same hours. That $34.12 also includes production traffic, so it is an upper bound.

## Verdict

Don't change any Cuso model. Sol is the cheapest per accepted result on strategy, pictures and research, and the only model that finished strategy inside Cuso's time budget. Helium is a reviewer candidate worth a larger, real-data test once it has an EU route.

## Rerun

```bash
cd apps/core
env -u FAL_KEY BAKEOFF_JOB=piece BAKEOFF_MODELS=openai/gpt-6.2-sol,google/gemini-helium \
  BAKEOFF_BRANDS=nmkr.io,cmo.xyz BAKEOFF_RUNS=3 BAKEOFF_CAP_USD=10 BAKEOFF_OUT=/tmp/bakeoff \
  pnpm cmo:bakeoff
BAKEOFF_JOB=report BAKEOFF_OUT=/tmp/bakeoff pnpm cmo:bakeoff
```

The script header lists every job and setting. Each run appends one line to `results.jsonl` (tokens in, cached and out, $, time, retries, pass or fail). A rerun resumes after the last recorded run.
