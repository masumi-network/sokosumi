import { createHash } from "node:crypto";
import {
  memorySkillFiles,
  type SkillCatalog,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";

/**
 * Canonical CMO.xyz (Cuso) MCP skills (ADR 0088).
 *
 * Single source of truth exposed via:
 * 1. `initialize.instructions` (short summary)
 * 2. Official SEP-2640 `SkillsExtension` (`skills/list`, `skills/get`,
 *    `skill://cuso/{slug}/SKILL.md` resources, SHA-256 digests, and
 *    `capabilities.extensions["io.modelcontextprotocol/skills"]`)
 * 3. MCP Prompts (`onboard-cuso`, `daily-cmo-briefing`, `review-waiting-drafts`)
 * 4. Tool fallback `cuso_skills_read` for clients without SEP-2640 support
 */

export interface CmoMcpSkillDefinition {
  slug: string;
  title: string;
  description: string;
  markdown: string;
}

function buildSkillMarkdown(input: {
  slug: string;
  description: string;
  body: string;
}): string {
  return [
    "---",
    `name: ${input.slug}`,
    `description: "${input.description.replaceAll('"', '\\"')}"`,
    'compatibility: "Works with any MCP client connected to https://mcp.cmo.xyz."',
    "metadata:",
    '  product: "CMO.xyz"',
    '  assistant: "Cuso"',
    '  publisher: "Sumico, Inc."',
    "---",
    "",
    input.body.trim(),
    "",
  ].join("\n");
}

export const CMO_MCP_SKILLS: readonly CmoMcpSkillDefinition[] = [
  {
    slug: "onboarding",
    title: "Cuso Onboarding",
    description:
      "Register a new CMO.xyz account Polar-first, wait for subscription and Brand Brain research, confirm the Brand Brain, issue a human approval link for the 4-week strategy, and connect social channels without opening a web dashboard.",
    markdown: buildSkillMarkdown({
      slug: "onboarding",
      description:
        "Register a new CMO.xyz account Polar-first, wait for subscription and Brand Brain research, confirm the Brand Brain, issue a human approval link for the 4-week strategy, and connect social channels without opening a web dashboard.",
      body: `# Cuso Onboarding (Zero-Website Flow)

Use this workflow to hire Cuso (CMO.xyz by Sumico, Inc.) for a business directly from an AI agent. The human never needs to visit a web dashboard.

## 1. Authenticate or self-register
- Existing CMO.xyz owner: sign in through OAuth 2.1 (\`cmo:mcp\`) and call \`cuso_list\` to find the \`projectId\`.
- Brand-new owner: call \`cuso_register\` with \`ownerEmail\` and \`websiteUrl\` (optional: \`planTier\`, \`billingInterval\`, \`timeZone\`).
- Save the returned \`agentToken\` securely and send it as \`Authorization: Bearer <agentToken>\` on every subsequent request. Until Polar confirms payment, the token expires in 30 minutes and only allows checking subscription status or creating a fresh checkout link.
- Send the returned \`checkoutUrl\` (direct Polar link) to the human owner. No website login is needed; after payment they see a minimal confirmation tab they can close immediately.

## 2. Wait for payment and Brand Brain research
- Call \`cuso_wait\` with \`target: "subscription"\` (\`timeoutSeconds <= 25\`). Loop until \`reached: true\`.
- As soon as Polar confirms payment, the pending agent token upgrades to active operational access and Cuso automatically starts researching the website to build the Brand Brain. If research has not started yet after payment, call \`cuso_brand_update\` with \`action: "retry_research"\`.
- Call \`cuso_wait\` with \`target: "research"\` until \`reached: true\`.

## 3. Review and confirm the Brand Brain
- Read \`cuso_get_status\` with \`section: "brand_brain"\` (or resource \`cuso://projects/{projectId}/brand-brain\`).
- Summarize Cuso's positioning, audience, voice, and any open yes/no questions for the human.
- Submit answers via \`cuso_brand_update\` (\`action: "answer_question"\` or \`action: "request_fix"\`), then confirm with \`action: "confirm"\` once the human agrees.

## 4. Generate and request human approval for the 4-week strategy
- Call \`cuso_strategy_request\` (optional \`note\` with goals or priorities).
- Call \`cuso_wait\` with \`target: "strategy"\` until \`reached: true\`.
- Read \`cuso_get_status\` with \`section: "strategy"\`, review channels, calendar cadence, and open assumptions with the human, and note \`currentVersion.id\`.
- Answer assumptions via \`cuso_strategy_answer_question\`.
- Call \`cuso_strategy_approve\` with the exact \`strategyId\` to generate a single-use human \`approvalUrl\` and send that link to the owner. Clicking Approve locks in the exact strategy version and starts monthly production automatically.

## 5. Connect social channels
- Call \`cuso_connect_channel\` for each channel the human wants Cuso to publish to (\`x\`, \`linkedin\`, \`instagram\`, \`facebook\`, \`youtube\`, \`tiktok\`).
- Send the returned \`connectUrl\` to the human. After authorizing, the browser shows "Connected" and they close the tab.`,
    }),
  },
  {
    slug: "strategy-and-calendar",
    title: "Strategy and Calendar",
    description:
      "Request new 4-week marketing strategies, answer Cuso's strategy assumptions, issue single-use human approval links for plans, and inspect the content calendar and monthly production progress.",
    markdown: buildSkillMarkdown({
      slug: "strategy-and-calendar",
      description:
        "Request new 4-week marketing strategies, answer Cuso's strategy assumptions, issue single-use human approval links for plans, and inspect the content calendar and monthly production progress.",
      body: `# Strategy and Calendar

## Reading current strategy and calendar
- Call \`cuso_get_status\` with \`section: "strategy"\` or \`section: "calendar"\`, or read:
  - \`cuso://projects/{projectId}/strategy/current\`
  - \`cuso://projects/{projectId}/calendar\`
  - \`cuso://projects/{projectId}/production/status\`

## Requesting or refining a strategy
- Confirm the Brand Brain first (\`cuso_brand_update\` with \`action: "confirm"\`).
- Call \`cuso_strategy_request\` with an optional \`note\` describing campaign goals, offers, or channels to emphasize.
- Wait with \`cuso_wait\` (\`target: "strategy"\`).

## Answering assumptions
- Inspect \`questions\` on the strategy payload.
- Call \`cuso_strategy_answer_question\` with \`questionId\`, \`answer\` (\`"yes"\`, \`"no"\`, or \`"unsure"\`), optional \`note\`, and set \`applyChanges: true\` once all answers are ready so Cuso patches the plan.

## Approving a strategy
- Approving locks in the 4-week plan and begins producing scheduled posts and media.
- Agents cannot approve a strategy directly: call \`cuso_strategy_approve\` with the exact \`strategyId\` reviewed with the owner (\`currentVersion.id\`) to generate a single-use \`approvalUrl\`.
- Share \`approvalUrl\` with the owner so they can review the summary and click Approve without opening a web dashboard.
- Track writing and visual generation with \`cuso_wait\` (\`target: "production"\`).`,
    }),
  },
  {
    slug: "chat-and-async",
    title: "Chat and Async Waiting",
    description:
      "Send delegated agent messages to Cuso's shared room, wait safely for chat replies and long-running work using bounded cuso_wait loops with progress updates, and read Cuso's replies.",
    markdown: buildSkillMarkdown({
      slug: "chat-and-async",
      description:
        "Send delegated agent messages to Cuso's shared room, wait safely for chat replies and long-running work using bounded cuso_wait loops with progress updates, and read Cuso's replies.",
      body: `# Chat and Async Waiting

Cuso works asynchronously: research, strategy writing, chat turns, and monthly production run in the background.

## Talking to Cuso
- Send a message with \`cuso_chat_send\` (\`projectId\`, \`message\`, optional \`clientMessageId\` for idempotent retries).
- Every message is recorded with delegated MCP provenance in Cuso's shared room so team members and Cuso keep one shared conversation history. Cuso treats MCP chat as delegated agent conversation (advice, brainstorming, questions), while mutations and publishing approvals stay behind dedicated tools and human approval links.
- Pass the returned \`mentionId\` to \`cuso_wait\` with \`target: "chat_reply"\` to wait until Cuso actually replies (or fails) instead of polling blindly.
- Read recent replies with \`cuso_chat_history\` (\`projectId\`, \`limit\`) or resource \`cuso://projects/{projectId}/chat/recent\`.

## Waiting cleanly without HTTP timeouts
- Never sleep in a tight polling loop on \`cuso_get_status\`.
- Call \`cuso_wait\` with \`timeoutSeconds\` up to 25 seconds:
  - \`target: "subscription"\` while waiting for Polar payment confirmation
  - \`target: "research"\` while waiting for Brand Brain completion
  - \`target: "strategy"\` while waiting for strategy generation
  - \`target: "chat_reply"\` (with \`mentionId\` or \`messageId\`) while waiting for Cuso's chat reply
  - \`target: "turn"\` (with optional \`turnId\`) while waiting for an async edit turn
  - \`target: "production"\` while waiting for monthly posts and visuals
- If \`cuso_wait\` returns \`timedOut: true\`, report the latest \`stage\` and \`detail\` to the user or call \`cuso_wait\` again until \`reached: true\`.`,
    }),
  },
  {
    slug: "daily-operations",
    title: "Daily CMO Operations and Safety",
    description:
      "Run daily CMO briefings, inspect pending drafts and scheduled posts, edit copy with optimistic revision checks, and enforce server-verifiable human approval links before publishing.",
    markdown: buildSkillMarkdown({
      slug: "daily-operations",
      description:
        "Run daily CMO briefings, inspect pending drafts and scheduled posts, edit copy with optimistic revision checks, and enforce server-verifiable human approval links before publishing.",
      body: `# Daily CMO Operations and Safety

## Morning briefing checklist
1. Read \`cuso_get_status\` with \`section: "overview"\` (or \`cuso://projects/{projectId}/overview\`).
2. Check \`billing\` (subscription active, remaining credits), \`production\` status, \`channels\` health, \`drafts\` waiting for approval, and \`upNext\` scheduled posts.
3. Read \`cuso_chat_history\` for any questions Cuso asked since the last check.
4. Present a short executive summary: what went out, what waits for approval, and any channel or billing blockers.

## Managing waiting drafts safely
- Before acting on any draft, read its current \`id\`, \`revision\`, \`provider\`, \`text\`, and \`media\` from \`cuso_get_status\` (\`section: "drafts"\` or \`section: "calendar"\`).
- **Draft edits** (\`cuso_draft_manage\` with \`action: "edit"\`, \`expectedRevision\`, \`text\`): updates the copy with optimistic revision checking. Any edit to an already-scheduled post automatically returns it to \`NEEDS_APPROVAL\` so a human reviews the new copy before it publishes.
- **External publication** (\`cuso_draft_manage\` with \`action: "approve"\`, \`expectedRevision\`): agents cannot publish directly. Calling \`action: "approve"\` issues a single-use signed \`approvalUrl\` bound to the exact post revision and text digest; send it to the owner so they can confirm in one click.
- **Stopping or declining** (\`action: "decline"\` or \`action: "pause_calendar_entry"\`): always pass the exact \`expectedRevision\` and confirm with the human before stopping a planned post.
- **TikTok posts**: include owner-confirmed \`tikTokSettings\` (\`previewConsent: true\` and privacy settings) when generating the approval link.`,
    }),
  },
  {
    slug: "channels-and-billing",
    title: "Channels, Billing, and Agent Tokens",
    description:
      "Connect or reconnect social channels via direct OAuth links, generate Polar subscription checkout links, verify CMO.xyz plan status, and list or revoke agent tokens.",
    markdown: buildSkillMarkdown({
      slug: "channels-and-billing",
      description:
        "Connect or reconnect social channels via direct OAuth links, generate Polar subscription checkout links, verify CMO.xyz plan status, and list or revoke agent tokens.",
      body: `# Channels, Billing, and Agent Tokens

## Connecting social channels (zero-website OAuth)
- Call \`cuso_connect_channel\` with \`projectId\` and \`provider\` (\`x\`, \`linkedin\`, \`instagram\`, \`facebook\`, \`youtube\`, \`tiktok\`).
- For reconnecting or replacing an existing connection, pass \`action: "reconnect"\` or \`"replace"\` with \`socialConnectionId\` and the matching \`provider\` (mismatched providers are refused before disconnecting anything).
- Share the returned \`connectUrl\` with the human. For LinkedIn or Facebook logins with multiple Pages, the callback displays a simple page picker before showing "Connected".
- Verify the active connection via \`cuso_get_status\` (\`section: "channels"\`).

## Managing subscription and Polar checkout
- Inspect \`cuso_get_status\` with \`section: "billing"\` to check plan tier, renewal status, and available credits.
- If a Cuso is awaiting subscription, call \`cuso_get_checkout_link\` with \`projectId\` and optional \`planTier\` / \`billingInterval\` (\`"month"\` or \`"year"\`) to produce a direct Polar checkout URL.
- Never start paid ad spend or approve paid commitments without explicit human confirmation.

## Managing agent tokens
- Call \`cuso_agent_tokens\` with \`action: "list"\` to inspect issued \`cmo_agent_...\` tokens, or \`action: "revoke"\` (with \`keyId\` or OAuth-only \`revokeAll: true\`) to revoke access immediately.`,
    }),
  },
];

export const CMO_MCP_INSTRUCTIONS = [
  "You are connected to CMO.xyz (Cuso), an autonomous AI Chief Marketing Officer by Sumico, Inc.",
  "Owners never need to open a web dashboard: registration, Polar checkout, Brand Brain review, single-use human strategy and draft approval links, channel OAuth, and chat all run through this MCP server.",
  "If you do not have a token yet, call cuso_register with ownerEmail and websiteUrl to provision a pending Cuso and receive a short-lived pending agentToken plus a direct Polar checkoutUrl. Send agentToken as Authorization: Bearer <agentToken> and wait with cuso_wait(target='subscription') until payment unlocks full operational access.",
  "If you already have a token or OAuth session, call cuso_list first to find your projectId, then cuso_get_status to inspect current stage.",
  "Cuso's work runs asynchronously: use cuso_wait (up to 25 seconds per call, using target='chat_reply' with mentionId after cuso_chat_send) instead of tight polling loops.",
  "Safety rule: strategy approvals and draft approvals require the human owner to confirm via the single-use approvalUrl returned by cuso_strategy_approve or cuso_draft_manage(action='approve'). Always pass expectedRevision on draft actions.",
  "Read the bundled CMO.xyz skills via skills/list, skill://cuso/{slug}/SKILL.md resources, or cuso_skills_read before starting unfamiliar workflows.",
].join(" ");

let cachedSkillCatalogPromise: Promise<SkillCatalog> | null = null;

/**
 * Loads the canonical SEP-2640 SkillCatalog once and reuses it across stateless
 * per-request `McpServer` instances.
 */
export function getCmoMcpSkillCatalog(): Promise<SkillCatalog> {
  if (!cachedSkillCatalogPromise) {
    const files: Record<string, string> = {};
    for (const skill of CMO_MCP_SKILLS) {
      files[`${skill.slug}/SKILL.md`] = skill.markdown;
    }
    cachedSkillCatalogPromise = SkillsExtension.load(memorySkillFiles(files), {
      prefix: "cuso",
      strict: true,
    }).catch((error) => {
      cachedSkillCatalogPromise = null;
      throw error;
    });
  }
  return cachedSkillCatalogPromise;
}

export function skillDigest(markdown: string): string {
  const hex = createHash("sha256")
    .update(Buffer.from(markdown, "utf8"))
    .digest("hex");
  return `sha256:${hex}`;
}

export function readCmoMcpSkills(slug?: string) {
  if (!slug) {
    return {
      skills: CMO_MCP_SKILLS.map((skill) => ({
        slug: skill.slug,
        title: skill.title,
        uri: `skill://cuso/${skill.slug}/SKILL.md`,
        description: skill.description,
        digest: skillDigest(skill.markdown),
      })),
    };
  }
  const normalized = slug.trim().toLowerCase();
  const match = CMO_MCP_SKILLS.find((skill) => skill.slug === normalized);
  if (!match) {
    return null;
  }
  return {
    slug: match.slug,
    title: match.title,
    uri: `skill://cuso/${match.slug}/SKILL.md`,
    description: match.description,
    digest: skillDigest(match.markdown),
    markdown: match.markdown,
  };
}
