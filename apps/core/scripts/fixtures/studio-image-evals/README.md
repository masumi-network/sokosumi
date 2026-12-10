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

## Checking product cutouts

Use the same packshot with compact and oversized transparent borders. Its visible width and baseline should agree in both composites. Inspect the base for a soft contact shadow on a tabletop and a clean edge when floating. [Bounds and shadow comparison](../../../../../docs/screenshots/studio-phase2-cutouts/01-cutout-before-after-bounds-shadow.jpg)

In a Studio chat, request the saved Fern Tin’s unchanged transparent PNG on an empty sunlit tabletop, then swap to the saved Ember Tin. Check that the generated backdrop is empty before inspecting the final artwork. Compare each fully opaque source pixel to the delivered PNG at the placement coordinates. A follow-up should have the preceding asset as its parent. For the opaque Ratio Card reference, check the chip side, both groove directions and the printed tagline visually. [Chat generation, SKU swap and reference edit](../../../../../docs/screenshots/studio-phase2-cutouts/02-chat-cutout-and-sku-edit-live.jpg)
