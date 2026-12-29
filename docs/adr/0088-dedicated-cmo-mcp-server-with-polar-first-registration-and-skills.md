# ADR 0088: Dedicated CMO.xyz MCP server with Polar-first registration and SEP-2640 skills

## Status

Accepted

## Context

CMO.xyz (Cuso) previously required owners to sign in and operate through the web application (`app.cmo.xyz`), whose writes pass through `/v1/cmo/**` gated by `cmoClientCheck` (ADR 0066). Core already hosts a Sokosumi MCP server at `/mcp` scoped to `sokosumi:mcp` (ADR 0076), which explicitly excludes CMO.xyz operations so Sokosumi and CMO.xyz remain isolated products.

Users who live inside AI agents (Claude, OpenClaw, Codex, Cursor, custom MCP hosts) want to hire, pay for, onboard, and operate Cuso directly from their agent without ever opening a web dashboard, while preserving:

1. Strict brand isolation: zero Sokosumi branding, domains, or copy on CMO.xyz MCP surfaces.
2. Strict security isolation: HTTP `/v1/cmo/**` (`cmoClientCheck`) and `/mcp` (`sokosumi:mcp`) remain untouched and isolated, and OAuth dynamic registrations stay product-bound.
3. Zero unauthenticated LLM burn and zero email squatting: self-registration must not execute free research or strategy turns or grant durable operational access before payment.
4. Server-verifiable human-in-the-loop publishing and spending boundaries (ADR 0077).

## Decision

### 1. Dedicated endpoint and custom host routing

Core mounts CMO.xyz's MCP server at `/mcp/cmo` and dispatches incoming requests on `Host: mcp.cmo.xyz` (`/` and `/callbacks/*`) directly to the same router, with RFC 9728 metadata strictly scoped to `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp/cmo`, and `/.well-known/oauth-authorization-server/auth` (returning 404 for Sokosumi's `/.well-known/oauth-protected-resource/mcp`).

All CMO MCP tool handlers call Core's `cmo-*.service.ts` services directly inside `apps/core/src/lib/cmo-mcp/`. HTTP `/v1/cmo/**` keeps its existing `cmoClientCheck` lock (ADR 0066), and `/mcp` keeps its existing `sokosumi:mcp` isolation (ADR 0076).

### 2. Strict credential and OAuth product isolation (zero schema migrations)

CMO.xyz MCP accepts only two credential classes:

- **Scoped agent bearer tokens (`cmo_agent_...`)** minted by `cuso_register`, stored SHA-256 hashed in `apikey` with `configId = "cmo_mcp"` and pinned via metadata to a single `projectId`. Registration tokens start in `pending_payment` state with a 30-minute checkout TTL limited to subscription/checkout status checks; Polar payment confirmation promotes them to `active` operational access (90-day TTL). Password resets, sign-out-everywhere, and `cuso_agent_tokens` revoke these keys immediately. Core's `/v1` `bearerMiddleware` explicitly rejects `cmo_agent_...` tokens up front, and `/mcp` rejects all non-JWT tokens.
- **Audience-bound OAuth 2.1 JWTs (`cmo:mcp`)** issued for resource `{origin}/mcp/cmo` or `https://mcp.cmo.xyz`. Dynamic client registration strictly separates Sokosumi (`sokosumi:mcp` + `/mcp`) from CMO.xyz (`cmo:mcp` + CMO MCP resources), refusing mixed requests and narrowing persisted client scopes to the intended product. The OAuth consent page renders CMO.xyz branding and dedicated `cmo:mcp` permission copy.

Every project-scoped tool and `cuso://` resource enforces `boundProjectId` (for agent tokens), operational activation status, and `requireCuso({ userId, projectId })`.

### 3. Polar-first agent self-registration (zero unauthenticated LLM burn)

Unauthenticated clients may discover tools, read SEP-2640 skills (including `resources/directory/read`), and call `cuso_register({ ownerEmail, websiteUrl, planTier?, billingInterval?, timeZone? })` under trusted-IP (`x-vercel-forwarded-for` first) and email rate limits that fail closed in production when Redis is unavailable:

- Expired, unpaid, unverified pending registrations are reclaimed automatically so unauthenticated callers cannot squat on an email address. Existing active or in-flight accounts receive a neutral `registration_unavailable` response without leaking account existence.
- For a new email, Core creates the pending account (`emailVerified: false`, `termsAccepted: false`), organization workspace, Project, shared room, and Cuso Soko Bot with `status = "PAUSED"`, records every created ID explicitly for exact-ID rollback (never deleting unrelated organizations or swallowing cleanup errors), and starts zero LLM turns or web captures.
- Core generates a direct Polar checkout URL returning to `/callbacks/polar-done` (which verifies live billing state before declaring activation) and mints the short-lived `pending_payment` `cmo_agent_...` token.
- When Polar's `order.paid` webhook records the subscription and grants credits (including duplicate webhook retries for recovery, or when an allowlisted tester skips checkout), Core promotes the pending agent token, verifies the CMO MCP registration marker and `adminPausedAt === null`, atomically unpauses Cuso, and starts Brand Brain research with a deterministic `clientTurnId` (reverting to `PAUSED` if turn creation throws).

### 4. Server-verifiable human approvals and delegated chat boundaries (ADR 0077)

Agents cannot self-approve publication or monthly production by passing a boolean:

- `cuso_strategy_approve({ projectId, strategyId })` and `cuso_draft_manage({ action: "approve", expectedRevision })` validate exact target state and permissions, persist a single-use verification nonce in `verification`, and email the owner's account address a short-lived (15-minute) HMAC-SHA256 signed human approval link (`/callbacks/approve?token=...`). The tool result says only that it was sent and when it expires, because whoever holds the link can approve. A failed send is a tool error.
- `GET /callbacks/approve` is strictly read-only and displays the exact bound business, strategy ID / post copy preview, and revision. `POST /callbacks/approve` re-verifies live target state (strategy `updatedAt` or post `revision` + copy digest), atomically consumes the single-use nonce (`deleteMany` count === 1), and executes the approval.
- Four approvals have a link: a strategy (`cuso_strategy_approve`), a post (`cuso_draft_manage` `approve`), a newsletter send or schedule (`cuso_newsletter_manage` `request_send_approval`) and resuming a paused ad campaign (`cuso_ads_manage` `request_resume_approval`). Applying a proposed Search change (`request_tuning_approval`) is refused while keyword changes are unavailable. Nothing else an agent can call publishes, sends or spends.
- Each link carries a digest of everything its page shows, read from the live record when the link is made, when the page opens and again on `POST`. A post binds its channel, text, first comment, media, thread parts, quoted post, schedule time and time zone. A newsletter send binds the subject, preview text, layout, content, sender name, reply address, design, sending address and the number of active subscribers. An ad resume binds the account, campaign id and name, daily budget, currency and the keywords, ad texts and landing page. A Search change binds the campaign name and the proposal. A change to any of them after minting makes the link answer that the item changed, and the agent requests a new one.
- A link goes only to someone who can use it. A member who asks for a strategy or commercial post, and anyone who asks for a post held for review, gets a tool error and no email (`requireCmoDraftApprovable`, the same check the approval runs).
- No link is sent for a campaign that fails the launch check (`assertCmoAdCampaignLaunchable`) or for a newsletter send time in the past. A failed approval names its cause on the page without internal detail.
- `cuso_draft_manage(action: "edit")` passes `agent: true` so editing an already-scheduled post returns it to `NEEDS_APPROVAL` for human review. `regenerate_visual` passes `agent: true` to the remake as well, so the post waits in `NEEDS_APPROVAL` instead of returning to `DRAFT`, which production schedules. `decline` and `pause_calendar_entry` require and enforce `expectedRevision`.
- Caller idempotency keys for Studio jobs are stored as `mcp:<key>`, so an agent cannot claim a key Core reserves for its own jobs and its jobs count toward the hourly cap.
- Newsletter tools return subscriber counts, never the list. `add_subscriber` always asks the person to confirm (double opt-in) and is rate-limited per project. Text other people wrote (comments, ad names, keywords, search terms) is shortened and marked as untrusted.
- `cuso_chat_send` writes `metadata.source = "mcp"`. Mention dispatch carries this delegated identity as `askedByBot: true`, and `ownerChatApproves` explicitly rejects MCP-delegated turns so chat messages cannot bypass ADR 0077 approval or publishing gates.

### 5. Zero-website social OAuth callbacks

`cuso_connect_channel` verifies on `reconnect`/`replace` that the target `socialConnectionId` belongs to the requested `provider` before initiating or retiring any connection, signs a short-lived (15-minute) HMAC-SHA256 state token bound to `{ userId, projectId, workspaceId, provider }`, and passes `/callbacks/social?state=...` as `callbackUrl`:

- Composio providers (X, Instagram, Facebook, YouTube): `GET /callbacks/social` redeems `session_uri` via `completeComposioCallback` before calling `finalizeProjectSocialConnection`.
- Zernio providers (LinkedIn, TikTok): `createZernioIntent` preserves the `/callbacks/social` path and `state` parameter alongside `proof` and LinkedIn `pendingDataOnly=true`.
- Multi-account choices render a minimal CMO.xyz HTML picker posting to `/callbacks/social/choose`. All callback HTML responses send strict CSP, `Cache-Control: no-store`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.

### 6. SEP-2640 Skills over MCP and curated Phase 1 surface

One canonical skill catalog (`apps/core/src/lib/cmo-mcp/skills.ts`) is attached via `@modelcontextprotocol/server/ext/skills` (`SkillsExtension`) to serve `skills/list`, `skills/get`, `skill://cuso/{slug}/SKILL.md`, and `resources/directory/read`, alongside `initialize.instructions`, 3 MCP prompts, `cuso_skills_read`, and `apps/cli/skills/cuso/SKILL.md`.

Phase 1 exposes 15 curated tools (`cuso_register`, `cuso_list`, `cuso_get_status`, `cuso_wait` with side-effect-free subscription polling, `chat_reply` mention tracking, and a hard <=25s deadline across awaited calls, `cuso_brand_update` including `retry_research`, `cuso_strategy_request`, `cuso_strategy_answer_question`, `cuso_strategy_approve`, `cuso_get_checkout_link`, `cuso_connect_channel`, `cuso_chat_send`, `cuso_chat_history`, `cuso_draft_manage`, `cuso_skills_read`, `cuso_agent_tokens`) and 7 live read-only `cuso://` resources.

The server now has 43 tools. Eight of them let an agent do the work directly instead of asking Cuso in chat: `cuso_post_create`, `cuso_results_read`, `cuso_media_read`, `cuso_media_generate`, `cuso_ads_read`, `cuso_ads_manage`, `cuso_newsletter_read` and `cuso_newsletter_manage`.

## Consequences

- Agents can onboard and operate Cuso end-to-end over `https://mcp.cmo.xyz` with zero web dashboard visits, zero unauthenticated LLM spend, and strict ADR 0077 server-verifiable human approvals.
- No Prisma schema migration is required: `apikey.configId` isolates `cmo_agent_...` tokens, `verification` enforces atomic single-use approval consumption, and `SokoBot.status = "PAUSED"` holds pending projects until Polar payment.
- All CMO.xyz MCP surfaces remain free of Sokosumi branding while reusing Core's existing CMO services, billing gates, and social OAuth adapters.
