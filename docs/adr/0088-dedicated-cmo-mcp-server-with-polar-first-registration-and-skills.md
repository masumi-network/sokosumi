# ADR 0088: Dedicated CMO.xyz MCP server with Polar-first registration and SEP-2640 skills

## Status

Accepted

## Context

CMO.xyz (Cuso) previously required owners to sign in and operate through the web application (`app.cmo.xyz`), whose writes pass through `/v1/cmo/**` gated by `cmoClientCheck` (ADR 0066). Core already hosts a Sokosumi MCP server at `/mcp` scoped to `sokosumi:mcp` (ADR 0076), which explicitly excludes CMO.xyz operations so Sokosumi and CMO.xyz remain isolated products.

Users who live inside AI agents (Claude, OpenClaw, Codex, Cursor, custom MCP hosts) want to hire, pay for, onboard, and operate Cuso directly from their agent without ever opening a web dashboard, while preserving:

1. Strict brand isolation: zero Sokosumi branding, domains, or copy on CMO.xyz MCP surfaces.
2. Strict security isolation: HTTP `/v1/cmo/**` (`cmoClientCheck`) and `/mcp` (`sokosumi:mcp`) remain untouched and isolated.
3. Zero unauthenticated LLM burn: self-registration must not execute free research or strategy turns before payment.
4. Human-in-the-loop publishing and spending boundaries (ADR 0077).

## Decision

### 1. Dedicated endpoint and custom host routing

Core mounts CMO.xyz's MCP server at `/mcp/cmo` and dispatches incoming requests on `Host: mcp.cmo.xyz` (`/` and `/callbacks/*`) directly to the same router, with RFC 9728 metadata at `/.well-known/oauth-protected-resource/mcp/cmo` (and `/.well-known/oauth-protected-resource` when `Host: mcp.cmo.xyz`).

All CMO MCP tool handlers call Core's `cmo-*.service.ts` services directly inside `apps/core/src/lib/cmo-mcp/`. HTTP `/v1/cmo/**` keeps its existing `cmoClientCheck` lock (ADR 0066), and `/mcp` keeps its existing `sokosumi:mcp` isolation (ADR 0076).

### 2. Strict credential isolation (zero schema migrations)

CMO.xyz MCP accepts only two credential classes:

- **Scoped agent bearer tokens (`cmo_agent_...`)** minted by `cuso_register`, stored SHA-256 hashed in `apikey` with `configId = "cmo_mcp"` and pinned via metadata to a single `projectId`. Core's `/v1` `bearerMiddleware` explicitly rejects `cmo_agent_...` tokens up front (in addition to only checking `configId = "default"`), and `/mcp` rejects all non-JWT tokens.
- **Audience-bound OAuth 2.1 JWTs (`cmo:mcp`)** issued for resource `{origin}/mcp/cmo` or `https://mcp.cmo.xyz`. `cmo:mcp` stays out of `OAUTH_PROVIDER_SCOPES`, cannot be granted via Web client management, and is rejected by both `/mcp` and `/v1/**`.

Every project-scoped tool and `cuso://` resource enforces both `boundProjectId` (for agent tokens) and `requireCuso({ userId, projectId })`.

### 3. Polar-first agent self-registration (zero unauthenticated LLM burn)

Unauthenticated clients may discover tools, read SEP-2640 skills, and call `cuso_register({ ownerEmail, websiteUrl, planTier?, billingInterval?, timeZone? })` under strict IP and email rate limits:

- If `ownerEmail` already belongs to an existing user, registration is refused to prevent account takeover; existing owners authenticate via OAuth 2.1 (`cmo:mcp`).
- For a new email, Core creates the pending owner account, organization workspace, Project, shared room, and Cuso Soko Bot with `status = "PAUSED"` and starts **zero** LLM turns or web captures.
- Core generates a direct Polar checkout URL returning to `/callbacks/polar-done` (a minimal CMO.xyz HTML confirmation page) and mints the project-scoped `cmo_agent_...` token.
- When Polar's `order.paid` webhook records the subscription and grants first-month credits (or when an allowlisted tester skips checkout), Core atomically transitions the pending `PAUSED` Cuso (no Brand Brain, no prior onboarding turn) to `IDLE` and kicks off Brand Brain research via `waitUntil`.

### 4. Zero-website social OAuth callbacks

`cuso_connect_channel` signs a short-lived (15-minute) HMAC-SHA256 state token bound to `{ userId, projectId, workspaceId, provider }` and passes `/callbacks/social?state=...` as the provider `callbackUrl`. The callback verifies the signature, calls `finalizeProjectSocialConnection` directly without a web session (rendering a minimal CMO.xyz account-picker form when multi-account choice is required), schedules account refresh, and returns a "Connected" confirmation page.

### 5. SEP-2640 Skills over MCP and curated Phase 1 surface

One canonical skill catalog (`apps/core/src/lib/cmo-mcp/skills.ts`) is attached via `@modelcontextprotocol/server/ext/skills` (`SkillsExtension`) to serve `skills/list`, `skills/get`, `skill://cuso/{slug}/SKILL.md` resources, SHA-256 digests, and `capabilities.extensions["io.modelcontextprotocol/skills"]`, alongside `initialize.instructions`, 3 MCP prompts (`onboard-cuso`, `daily-cmo-briefing`, `review-waiting-drafts`), the `cuso_skills_read` fallback tool, and a companion skill at `apps/cli/skills/cuso/SKILL.md`.

Phase 1 exposes 14 curated tools (`cuso_register`, `cuso_list`, `cuso_get_status`, `cuso_wait` capped at 25s with `notifications/progress`, `cuso_brand_update`, `cuso_strategy_request`, `cuso_strategy_answer_question`, `cuso_strategy_approve`, `cuso_get_checkout_link`, `cuso_connect_channel`, `cuso_chat_send`, `cuso_chat_history`, `cuso_draft_manage`, `cuso_skills_read`) and 7 live read-only `cuso://` resources. Strategy approval and draft approve/decline/pause require explicit `confirm: true` (ADR 0077) plus optimistic `expectedRevision` checks on draft mutations.

## Consequences

- Agents can onboard and operate Cuso end-to-end over `https://mcp.cmo.xyz` with zero web dashboard visits and zero unauthenticated LLM spend.
- No Prisma schema migration is required because `apikey.configId` isolates `cmo_agent_...` tokens and `SokoBot.status = "PAUSED"` holds pending projects until Polar payment.
- All CMO.xyz MCP surfaces remain completely free of Sokosumi branding while reusing Core's existing CMO services, billing gates, and social OAuth plumbing.
