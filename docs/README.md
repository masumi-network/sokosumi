# Documentation

This directory contains documentation for the Sokosumi monorepo.

## Product experiments

- [A/B test framework and product adapter checklist](./experiments.md)

## Coworker integrators

- [`coworker/vendor-workspace-grants-api.md`](./coworker/vendor-workspace-grants-api.md) — Core API behavior for vendor workspace grants (`GRANT_PENDING`, delegated create, 403 kinds)
- [`coworker/coworker-workspace-access-api.md`](./coworker/coworker-workspace-access-api.md) — Coworker early access (per-workspace pilot grants for chat/tasks; orthogonal to VendorGrant)
- [`coworker/social-posts-api.md`](./coworker/social-posts-api.md) — Coworker REST and Soko Bot tools for draft, schedule, and publish on connected providers
- [`coworker-metadata.md`](./coworker-metadata.md) — Marketplace profile and Ready-To-Run offers JSON
- [`coworker/benchmarks/`](./coworker/benchmarks/) — coworker chat cold-start benchmark

## OAuth clients

- [`mcp.md`](./mcp.md) — Sokosumi's MCP server: connecting Claude Code and Claude.ai, scopes, workspaces, toolsets
- [`oauth-clients.md`](./oauth-clients.md) — Sign in with Sokosumi for third-party apps: endpoints, the `sokosumi:api` scope in three places, token lifetimes, 401 vs 403 `insufficient_scope`, finding the user's workspace

## Agent tooling

Root [`AGENTS.md`](../AGENTS.md) is the loading table and trigger list. Task-specific files live in [`agents/`](./agents/). Do not restate that list here.

## Soko Bot

- [`soko-bot/`](./soko-bot/) — sandbox loop, Core as the control plane, in-process as the eval adapter

## Project image studio

- [`image-studio/deployment.md`](./image-studio/deployment.md) — which project carries which key, branch-scoped preview setup, and deploy side effects

## Contacts

- [`contacts/design.md`](./contacts/design.md) — team CRM design: one contacts set per workspace, shared lists, channels, and Core-owned models

## Features

- Task tag vocabulary, workspace presets, and limits on queued classification. [Task tags](./features/task-tags.md)
- [`features/ads-management.md`](./features/ads-management.md) — Project Google Ads and Meta Ads through Composio, plus market keywords
- [`features/cmo-recovery-emails.md`](./features/cmo-recovery-emails.md) — spec: emails Cuso sends a founder who stopped partway through hiring him or stopped opening CMO
- [`features/mailboxes/spec.md`](./features/mailboxes/spec.md) — draft spec: shared team Mailboxes on `cmo.xyz` (threats, data model, API, roster), its [tickets](./features/mailboxes/tickets/) and proposed [ADR 0098](./adr/0098-mailboxes-are-resend-inboxes-with-a-core-roster.md)
- [`intelligent-files/implementation-plan.md`](./intelligent-files/implementation-plan.md) — shipped Files catalog (`FileResource` / `FileVersion` / `FileChunk`; Core Jev; `FILES_JEV_ENABLED` default `"true"`)

## Social statistics

- [`social-statistics-providers.md`](./social-statistics-providers.md) — per-provider account metrics and published-history reads

## Native tables

- [`native-tables.md`](./native-tables.md) — Files tables storage, Core API, bounds, and isolated `native_tables` verification

## Wayfinder

- [`wayfinder/x402-evm/PR2-SPEC.md`](./wayfinder/x402-evm/PR2-SPEC.md) — hiring listed x402 agents as Jobs; substrate [`adr/0001-x402-evm-payment-rail.md`](./adr/0001-x402-evm-payment-rail.md)

## Architecture decisions

- [`adr/`](./adr/) — accepted architecture decision records (`adr/superseded/` holds superseded and deprecated records)
