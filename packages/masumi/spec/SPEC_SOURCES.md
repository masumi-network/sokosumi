# OpenAPI spec snapshots

The hey-api clients under `src/clients/openapi/generated/` are generated from
the committed spec snapshots in this directory — never from live deployment
URLs — so regeneration is deterministic and spec changes show up as reviewable
diffs.

Refresh the snapshots from the deployed services with:

```sh
pnpm --filter @sokosumi/masumi fetch:specs
```

then regenerate the clients:

```sh
pnpm --filter @sokosumi/masumi generate:api
```

Record the new provenance below whenever a snapshot changes.

## Current snapshots

| File                    | Source                                     | Version | Recorded   |
| ----------------------- | ------------------------------------------ | ------- | ---------- |
| `payment.openapi.json`  | `https://payment.masumi.network/api-docs`  | 1.0.0   | 2026-11-09 |
| `registry.openapi.json` | `https://registry.masumi.network/api-docs` | 0.1.2   | 2026-12-09 |

Registry refresh: 2026-12-09, registry only. Taken from the registry repo's
committed `src/utils/swagger-generator/openapi-docs.json` at main 5dcb064,
because the deployed `/api-docs` served HTML to the fetch. It adds
`specFormat` (OpenApi, X402Manifest, X402Discovery, A2AAgentCard) to the
registry entry and `/registry-entry-spec/` responses. Paths are unchanged.

Last full refresh: 2026-11-09 — both deployments had moved while holding their
versions. Payment adds 17 paths (more `/hydra/**` operations, manual-action
acknowledgement, `/release-status`, `/security-status`, `/wallet/consolidate`)
and removes none. Registry adds `/registry-entry-purchases/` and
`/registry-entry-spec/` and removes none. `POST /purchase` now caps each amount
at 19 digits, so Core's pre-charge mirror moved with it.

Previous refresh: 2026-09-01 — the payment deployment had moved well past the pin
while holding version 1.0.0, so the version guard could not have caught it. It
adds 32 paths (the `/hydra/**` head lifecycle and the `/reports/**` exports),
drops `GET /x402/budgets` (per-key usage credits replaced per-wallet budgets,
and nothing here called it), and changes 31 more. The registry deployment came
back byte-identical, so only the payment snapshot and its generated client
moved.

## Why these hosts

`fetch:specs` defaults to the deployments Core actually calls at runtime — the
Mainnet services operators configure with `MAINNET_PAYMENT_API_URL` and
`MAINNET_REGISTRY_API_URL`. A generated client is only as correct as the server it
was generated from, so a snapshot taken from any other deployment would freeze a
contract nobody talks to.

That matters more here than for a live-URL setup, because a snapshot is stale by
design: the version guard below cannot catch drift between two deployments that
share a version number, and both of these have held their version across
releases.

Override per run to generate against a staging or local node:

```sh
PAYMENT_SPEC_URL=... REGISTRY_SPEC_URL=... pnpm --filter @sokosumi/masumi fetch:specs
```

Earlier snapshots (2026-07-27/28) came from the service repositories because
the deployments had not yet been upgraded to the V2/x402 release. Payment used
`codex/cardano-purchase-readiness`. Registry used `dev` at `fe9ac5e`. Those
deployments were upgraded later. VERIFIED on 2026-09-01: registry still matched
its snapshot. Payment did not, so the table above now records the deployed
payment spec.

## Guards

`fetch:specs` refuses to overwrite a snapshot with a lower `info.version`
(deployment lagging behind the pin). Because upstream payment specs may retain
the same version across releases, it also requires V2/x402 schema landmarks.
Run with `FORCE=1` only for an intentional contract downgrade.
