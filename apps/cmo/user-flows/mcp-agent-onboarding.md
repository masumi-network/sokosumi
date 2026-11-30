# Zero-website onboarding and operation via MCP (`mcp.cmo.xyz`)

An owner who works through an AI agent (Claude, OpenClaw, Codex, Cursor, or another MCP host) hires and runs Cuso directly through `https://mcp.cmo.xyz` (Core `/mcp/cmo`) without visiting `app.cmo.xyz`.

## Expected flow

1. **Discover and register Polar-first:** The agent connects to `https://mcp.cmo.xyz`, reads the bundled SEP-2640 skills (`skills/list` or `cuso_skills_read`), and calls `cuso_register` with `ownerEmail` and `websiteUrl`. Core provisions the pending account, workspace, project, and `PAUSED` Cuso without running any LLM turn, mints a project-scoped `cmo_agent_...` bearer token, and returns a direct Polar `checkoutUrl`.
2. **Subscribe without website login:** The owner opens `checkoutUrl` directly on Polar, pays, and lands on `/callbacks/polar-done` ("Subscribed — close this tab and return to your agent").
3. **Automatic Brand Brain research:** As soon as Polar's `order.paid` webhook records the subscription and grants credits, Core atomically unpauses Cuso and starts Brand Brain research. The agent waits cleanly using bounded `cuso_wait` calls (`<= 25s` with `notifications/progress`).
4. **Brand Brain and strategy review:** The agent reads `cuso_get_status` (`brand_brain`, `strategy`) or live `cuso://` resources, walks the owner through open questions, submits updates via `cuso_brand_update` / `cuso_strategy_request` / `cuso_strategy_answer_question`, and approves via `cuso_strategy_approve(confirm: true)` only after explicit owner confirmation.
5. **Direct social OAuth:** The agent calls `cuso_connect_channel`, sends the direct provider `connectUrl` to the owner, and `/callbacks/social` finalizes the connection (with a minimal HTML account picker when LinkedIn or Facebook returns multiple Pages) before showing "Connected".
6. **Ongoing operations:** The agent runs daily briefings (`daily-cmo-briefing` prompt + `cuso_get_status`), messages Cuso via `cuso_chat_send` (recorded with `{ source: "mcp" }`), and edits/approves waiting drafts via `cuso_draft_manage` with optimistic `expectedRevision` checks and explicit `confirm: true` confirmation.
