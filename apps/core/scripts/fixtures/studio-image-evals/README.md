# Studio visual evaluations

Run from the repository root with Node 26 and the pinned pnpm version. The runner creates a new output directory for each invocation. The fixture PNGs are original geometric product, layout and logo drawings. The portrait uses 4:5 at 2K so its follow-up detects either default setting being restored.

```sh
pnpm --filter @sokosumi/core exec tsx scripts/studio-image-evals.mts --plan --suite baseline --budget-usd 5
pnpm --filter @sokosumi/core exec tsx scripts/studio-image-evals.mts --dry-run --case studio-parent-edit
```

For live runs, first use the repository's local development bootstrap, generate Prisma and migrate a throwaway local PostgreSQL database. Supply its loopback `DATABASE_URL`, `FAL_KEY` and either `AI_GATEWAY_API_KEY` or a fresh `VERCEL_OIDC_TOKEN` through the local environment or Core's local dotenv file. The ordinary Core environment schema still applies. The harness creates its own user, organization, workspace, project, credit bucket, strategy, catalog and files. Each run retains these rows for inspection. Use a disposable database. The harness starts a loopback Core listener and an Eve dev process for chat and calls the real month media maker for Cuso. It installs disk-backed project/private artwork stores. The existing benchmark-lane guard remains active.

```sh
(cd apps/core && node --env-file-if-exists=.env --import tsx scripts/studio-image-evals.mts --suite baseline --label baseline --budget-usd 5 --judge)
pnpm --filter @sokosumi/core exec tsx scripts/studio-image-evals-report.mts /tmp/my-run
pnpm --filter @sokosumi/core exec tsx scripts/studio-image-evals-report.mts --compare /tmp/my-run /tmp/my-candidate /tmp/review.html
```

Select `--surface studio-chat|cuso|all`, `--suite baseline|brand-10|all`, or `--case <id>`. Select multiple case IDs with a comma-separated `--case` value to retry unfinished cases together. Selecting an edit includes its parent. Specify `--out <new-directory>` to override the temporary directory. `--judge` adds a separately metered structured visual review. Cuso's production style checks and picker run as part of image generation even with `--no-judge`.

The plan gives estimated spend. Live admission reserves integer microdollars before each generation or Gateway inference across the runner and Eve process, including retries. fal reservations use the catalog USD price for the submitted endpoint and output frame, before credit rounding. When multiple tiers produce the same provider payload the meter reserves the largest matching price. Gateway reservations use published rates, an input bound and a 2,048-token maximum output. Unknown endpoints, unpriced calls and calls that would exceed the remaining reservation are refused. Completed Gateway calls settle to the positive cost returned in provider metadata, and the ledger retains the original reservation in the sanitized trace. Missing metadata keeps the reservation in full. Reservations are deliberately conservative and can stop a run before the estimated invoice reaches its limit. `reservedUsd` is separate from project credits, measured judge cost, and reported usage events. No provider invoice is inferred.

Use `result.json` for raw evidence, `checks.json` for replayed checks and `report.html` for the contact sheet. Replay performs local OCR with the bundled Tesseract engine and English model. Missing OCR fails the copy check. Placement readiness is informational. The offline A/B sheet randomizes each pair and exports reviewer choices and arm identities as JSON. Plans and preflight-blocked runs contain fixture references only. The runner never substitutes fixture bytes for generated output.

## Controlled catalog comparison

Start a disposable PGlite listener on `127.0.0.1:55439` and supply its `DATABASE_URL` and local provider credentials as above. From `apps/core`, run the following command with a fresh output directory.

```sh
node --env-file-if-exists=.env --import tsx scripts/studio-model-shootout.mts \
  --models gemini-pro@1K,gemini-pro@2K,muse-image@1K,seedream-5-pro@1K,nano-banana-2-1@1K \
  --out /tmp/studio-model-comparison --budget-usd 5
```

The runner calls Core’s fal adapter directly to isolate model behavior from Eve’s prompt and tool choices. The first arm supplies the common Night Ferry parent. Keep it first across comparable runs. Every arm receives the same prompt and ordered reference bytes within each brief. All three briefs require reference editing, and the SKU swap needs capacity for two images. Select other Studio fixtures with `--case <id>[,<id>...]`. For example, `--case studio-portrait-text` compares text-to-image models without references. Selecting an edit includes its parent. The runner validates every requested model and tier before buying an image. Stop the disposable listener after the run.

Each JSON records decoded dimensions, generation latency through download, strict line-by-line Tesseract OCR, six calibrated judge criteria, image USD, Gateway judge USD and overall points per image dollar. The judge sees a standardized 880 px preview. Inspect native pixels for type detail. The meter includes every paid request in the run’s cap. Catalog values are estimates, including the upper estimate for Nano Banana 2.1. A single render per cell measures this sample.

[Three-brief comparison](../../../../../docs/screenshots/studio-phase4-models/01-model-shootout-matrix.jpg) · [Native-detail crops and scoreboard](../../../../../docs/screenshots/studio-phase4-models/02-winner-closeup-and-scoreboard.jpg)
