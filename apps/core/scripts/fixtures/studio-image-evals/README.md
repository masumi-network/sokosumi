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

The plan gives estimated spend. Live admission reserves integer microdollars before each generation or Gateway inference across the runner and Eve process, including retries. fal reservations use the largest catalog quote for the allowed endpoint. Gateway reservations use published rates, an input bound and a 2,048-token maximum output. Unknown endpoints, unpriced calls and calls that would exceed the remaining reservation are refused. Completed Gateway calls settle to the positive cost returned in provider metadata, and the ledger retains the original reservation in the sanitized trace. Missing metadata keeps the reservation in full. Reservations are deliberately conservative and can stop a run before the estimated invoice reaches its limit. `reservedUsd` is separate from project credits, measured judge cost, and reported usage events. No provider invoice is inferred.

Use `result.json` for raw evidence, `checks.json` for replayed checks and `report.html` for the contact sheet. Replay performs local OCR with the bundled Tesseract engine and English model. Missing OCR fails the copy check. Placement readiness is informational. The offline A/B sheet randomizes each pair and exports reviewer choices and arm identities as JSON. Plans and preflight-blocked runs contain fixture references only. The runner never substitutes fixture bytes for generated output.

For Studio headline changes, compare a frozen light and dark scene at 1:1, 4:5, 9:16 and 16:9. Place the preferred logo on the headline side, check the exported artwork for clearance, and compare the lettering request to the actual mask rows. The Story mask and both lines of the exact-font fallback must fit within 15–85% of the frame. [Frozen backdrop comparison](../../../../../docs/screenshots/studio-phase3-brief-layout/01-headline-and-logo-spatial-plan.jpg)

For brand prompt changes, submit “Coffee launch. No text.” with a saved evergreen/cream Studio palette, a conflicting design and memory, and “Fuel the impossible.” in approved lines. Compare provider snapshots, inspect the actual artwork and record OCR separately. [Controlled live comparison](../../../../../docs/screenshots/studio-phase3-brief-layout/02-vague-brief-and-brand-hygiene-live.jpg)
