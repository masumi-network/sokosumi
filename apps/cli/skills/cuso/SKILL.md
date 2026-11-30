---
name: cuso
description: "Use when hiring, onboarding, or operating Cuso (CMO.xyz by Sumico, Inc.) through the dedicated CMO.xyz MCP server at https://mcp.cmo.xyz without opening a web dashboard."
compatibility: "Works with any MCP client that supports Streamable HTTP MCP servers."
metadata:
  product: "CMO.xyz"
  assistant: "Cuso"
  publisher: "Sumico, Inc."
---

# CMO.xyz (Cuso) via MCP

Connect your MCP client directly to:

```text
https://mcp.cmo.xyz
```

No web dashboard is required. Registration, Polar subscription checkout, Brand Brain review, 4-week strategy approval, social channel OAuth, chat, and draft approvals all run through this MCP server.

## 1. Connect and discover bundled skills

Once connected to `https://mcp.cmo.xyz`:

- Clients supporting SEP-2640 (`io.modelcontextprotocol/skills`) can discover all workflow guides via `skills/list` and read `skill://cuso/{slug}/SKILL.md`.
- Any MCP client can call `cuso_skills_read` (with no arguments to list slugs, or with `{ slug }`) to read the full workflow instructions:
  - `onboarding`
  - `strategy-and-calendar`
  - `chat-and-async`
  - `daily-operations`
  - `channels-and-billing`

## 2. Authenticate or self-register Polar-first

- **Existing CMO.xyz owner:** Authenticate via OAuth 2.1 (`cmo:mcp`) when prompted by the MCP server, then call `cuso_list` to get your `projectId`.
- **Brand-new owner:** Call `cuso_register` with:
  - `ownerEmail`
  - `websiteUrl`
  - Optional: `planTier`, `billingInterval` (`"month"` or `"year"`), `timeZone`
- Save the returned `agentToken` (`cmo_agent_...`) and pass it as `Authorization: Bearer <agentToken>` on all subsequent requests.
- Share `checkoutUrl` (direct Polar link) with the human owner. After paying, they see a simple "Subscribed" confirmation tab they can close immediately.

## 3. Onboard and operate Cuso asynchronously

Cuso performs research, strategy writing, chat turns, and monthly production asynchronously. Always use `cuso_wait` (`timeoutSeconds` up to `25`) instead of tight polling loops:

1. `cuso_wait({ projectId, target: "subscription" })` until Polar confirms payment (Brand Brain research starts automatically).
2. `cuso_wait({ projectId, target: "research" })` until the Brand Brain is ready.
3. Review `cuso_get_status({ projectId, section: "brand_brain" })` with the owner, submit answers via `cuso_brand_update`, and confirm with `action: "confirm"`.
4. Call `cuso_strategy_request({ projectId })`, then `cuso_wait({ projectId, target: "strategy" })`.
5. Review `cuso_get_status({ projectId, section: "strategy" })`, answer open assumptions via `cuso_strategy_answer_question`, and call `cuso_strategy_approve({ projectId, confirm: true })` only after explicit owner confirmation.
6. Connect channels with `cuso_connect_channel({ projectId, provider })` and send `connectUrl` to the owner.
7. Talk to Cuso with `cuso_chat_send`, wait with `cuso_wait({ projectId, target: "turn" })`, and read replies with `cuso_chat_history`.

## 4. Safety rules

- Never call `cuso_strategy_approve` without explicit human owner confirmation on the exact plan.
- Never call `cuso_draft_manage` with `action: "approve"`, `"decline"`, or `"pause_calendar_entry"` without explicit human owner confirmation on the exact post and channel.
- Always pass the latest `expectedRevision` from `cuso_get_status({ projectId, section: "drafts" })` before editing, approving, or declining a draft.
