# Cuso strategy and post writing

- Date: 2026-12-12
- Run: `01a26a21-0460-728b-9b12-76f0d114b9b2` (manual, completed)
- Environment: local-chatgpt-plan
- Working tree with Cycle 5 changes on `670e440` (#9510)
- Bots: Soko Bot v42 (openai/gpt-6-luna), Cuso cmo-v35 (openai/gpt-6-luna)
- Judge: none recorded
- Repeats: 1
- Cost: $0.00

## Results

**Evals** (local-chatgpt-plan, base #9510, 1 repeat)

| Suite | Passed | Regressed | Fixed | Flaky | Failing |
| ----- | ------ | --------- | ----- | ----- | ------- |
| cmo   | 1/1    | 0         | 0     | 0     | 0       |

Cost $0.00 · 0 costlier, 0 slower than usual · run `01a26a21-0460-728b-9b12-76f0d114b9b2`

## Before and after

The [production run](2026-12-12-cmo-v35-real-gateway.md) saved German text under an English brief. In the isolated local run, `cmo-strategy-tester-top-volume` passed all ten checks. The language field was English. I also read the four pillar names and the four example titles.

**Pillars** · Workflow choices · Approval points · System connections · Pilot outcomes

- 2026-12-14 linkedin: Choose work worth automating
- 2026-12-15 youtube: Where people approve AI work
- 2026-12-16 linkedin: RST’s incident workflow, explained
- 2026-12-17 x: Show builders a workflow demo

There was no matched weekly baseline. The main strategy call timed out. Cuso completed the turn through the direct save fallback. This verifies the final saved output on that path. The memo and repair instructions have separate unit tests.

## Earlier local checks

The first run (`01a26a10-b9c3-76ec-aa1f-75742cfe0b2d`, $0) saved English. It failed on Instagram cadence and strategy rules, including a reassurance pillar. The picture case had no parent turn for production.

The repeat run (`01a26a18-b456-77c2-9738-e99270cc9e48`, $0) stopped early. Both completed strategy attempts saved English. One passed. The other still had thin pillars, so the repair now gets up to 12 distinct facts directly from the Brand Brain profile. The third strategy attempt was pending. Two picture attempts lacked a parent turn. The other reached the writer, which reported five written and three refused in one batch. The private image store was unconfigured and returned 503 repeatedly. I stopped that run and isolated the strategy case on a fresh database.

This does not establish end-to-end media readiness. The X limits and pillar swap checks have deterministic test coverage. Neither the production models nor the real Jev judge ran.

## Verdict

Ready for review. Keep the production routing and checks unchanged. A matched production comparison is still needed to measure how often repairs leave thin pillars or reassurance, how often posts miss their pillars and how many X retries they need.

[Cycle 5 findings](../../cmo-outcomes-loop.md)
