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
      "Register a new CMO.xyz account Polar-first, wait for subscription and Brand Brain research, confirm the Brand Brain, approve the 4-week strategy, and connect social channels without opening a web dashboard.",
    markdown: buildSkillMarkdown({
      slug: "onboarding",
      description:
        "Register a new CMO.xyz account Polar-first, wait for subscription and Brand Brain research, confirm the Brand Brain, approve the 4-week strategy, and connect social channels without opening a web dashboard.",
      body: `# Cuso Onboarding (Zero-Website Flow)

Use this workflow to hire Cuso (CMO.xyz by Sumico, Inc.) for a business directly from an AI agent. The human never needs to visit a web dashboard.

## 1. Authenticate or self-register
- Existing CMO.xyz owner: sign in through OAuth 2.1 (\`cmo:mcp\`) and call \`cuso_list\` to find the \`projectId\`.
- Brand-new owner: call \`cuso_register\` with \`ownerEmail\` and \`websiteUrl\` (optional: \`planTier\`, \`billingInterval\`, \`timeZone\`).
- Save the returned \`agentToken\` securely and send it as \`Authorization: Bearer <agentToken>\` on every subsequent request.
- Send the returned \`checkoutUrl\` (direct Polar link) to the human owner. No website login is needed; after payment they see a minimal "Subscribed" confirmation and close the tab.

## 2. Wait for payment and Brand Brain research
- Call \`cuso_wait\` with \`target: "subscription"\` (\`timeoutSeconds <= 25\`). Loop until \`reached: true\`.
- As soon as Polar confirms payment, Cuso automatically unpauses and starts researching the website to build the Brand Brain.
- Call \`cuso_wait\` with \`target: "research"\` until \`reached: true\`.

## 3. Review and confirm the Brand Brain
- Read \`cuso_get_status\` with \`section: "brand_brain"\` (or resource \`cuso://projects/{projectId}/brand-brain\`).
- Summarize Cuso's positioning, audience, voice, and any open yes/no questions for the human.
- Submit answers via \`cuso_brand_update\` (\`action: "answer_question"\` or \`action: "request_fix"\`), then confirm with \`action: "confirm"\` once the human agrees.

## 4. Generate and approve the 4-week strategy
- Call \`cuso_strategy_request\` (optional \`note\` with goals or priorities).
- Call \`cuso_wait\` with \`target: "strategy"\` until \`reached: true\`.
- Read \`cuso_get_status\` with \`section: "strategy"\`, review channels, calendar cadence, and open assumptions with the human.
- Answer assumptions via \`cuso_strategy_answer_question\`.
- Only after explicit human confirmation, call \`cuso_strategy_approve\` with \`confirm: true\`. Cuso immediately starts producing the month.

## 5. Connect social channels
- Call \`cuso_connect_channel\` for each channel the human wants Cuso to publish to (\`x\`, \`linkedin\`, \`instagram\`, \`facebook\`, \`youtube\`, \`tiktok\`).
- Send the returned \`connectUrl\` to the human. After authorizing, the browser shows "Connected" and they close the tab.`,
    }),
  },
  {
    slug: "strategy-and-calendar",
    title: "Strategy and Calendar",
    description:
      "Request new 4-week marketing strategies, answer Cuso's strategy assumptions, approve plans safely with explicit human consent, and inspect the content calendar and monthly production progress.",
    markdown: buildSkillMarkdown({
      slug: "strategy-and-calendar",
      description:
        "Request new 4-week marketing strategies, answer Cuso's strategy assumptions, approve plans safely with explicit human consent, and inspect the content calendar and monthly production progress.",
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
- Present the channels, post volume, and key plays to the human first.
- Only call \`cuso_strategy_approve\` with \`confirm: true\` after explicit human approval.
- Track writing and visual generation with \`cuso_wait\` (\`target: "production"\`).`,
    }),
  },
  {
    slug: "chat-and-async",
    title: "Chat and Async Waiting",
    description:
      "Send instructions or questions to Cuso's shared room, wait safely for long-running work using bounded cuso_wait loops with progress updates, and read Cuso's replies.",
    markdown: buildSkillMarkdown({
      slug: "chat-and-async",
      description:
        "Send instructions or questions to Cuso's shared room, wait safely for long-running work using bounded cuso_wait loops with progress updates, and read Cuso's replies.",
      body: `# Chat and Async Waiting

Cuso works asynchronously: research, strategy writing, chat turns, and monthly production run in the background.

## Talking to Cuso
- Send a message with \`cuso_chat_send\` (\`projectId\`, \`message\`, optional \`clientMessageId\` for idempotent retries).
- Every message is recorded with MCP provenance in Cuso's shared room so team members and Cuso keep one shared conversation history.
- Read recent replies with \`cuso_chat_history\` (\`projectId\`, \`limit\`) or resource \`cuso://projects/{projectId}/chat/recent\`.

## Waiting cleanly without HTTP timeouts
- Never sleep in a tight polling loop on \`cuso_get_status\`.
- Call \`cuso_wait\` with \`timeoutSeconds\` up to 25 seconds:
  - \`target: "subscription"\` while waiting for Polar payment confirmation
  - \`target: "research"\` while waiting for Brand Brain completion
  - \`target: "strategy"\` while waiting for strategy generation
  - \`target: "turn"\` (with optional \`turnId\`) while waiting for a chat or edit turn
  - \`target: "production"\` while waiting for monthly posts and visuals
- If \`cuso_wait\` returns \`timedOut: true\`, report the latest \`stage\` and \`detail\` to the user or call \`cuso_wait\` again until \`reached: true\`.`,
    }),
  },
  {
    slug: "daily-operations",
    title: "Daily CMO Operations and Safety",
    description:
      "Run daily CMO briefings, inspect pending drafts and scheduled posts, edit copy with optimistic revision checks, and enforce human-approval boundaries before publishing or spending.",
    markdown: buildSkillMarkdown({
      slug: "daily-operations",
      description:
        "Run daily CMO briefings, inspect pending drafts and scheduled posts, edit copy with optimistic revision checks, and enforce human-approval boundaries before publishing or spending.",
      body: `# Daily CMO Operations and Safety

## Morning briefing checklist
1. Read \`cuso_get_status\` with \`section: "overview"\` (or \`cuso://projects/{projectId}/overview\`).
2. Check \`billing\` (subscription active, remaining credits), \`production\` status, \`channels\` health, \`drafts\` waiting for approval, and \`upNext\` scheduled posts.
3. Read \`cuso_chat_history\` for any questions Cuso asked since the last check.
4. Present a short executive summary: what went out, what waits for approval, and any channel or billing blockers.

## Managing waiting drafts safely
- Before editing or approving a draft, read its current \`id\`, \`revision\`, \`provider\`, \`text\`, and \`media\` from \`cuso_get_status\` (\`section: "drafts"\`).
- **Draft edits** (\`cuso_draft_manage\` with \`action: "edit"\`, \`expectedRevision\`, \`text\`): safe to propose and apply when the human asks for wording changes. If revision changed, re-read the draft first.
- **External publication, declines, and calendar pauses**: NEVER call \`action: "approve"\`, \`action: "decline"\`, or \`action: "pause_calendar_entry"\` without explicit human confirmation on the exact post and copy. Always pass \`confirm: true\` only after the human says yes.
- **TikTok posts**: require explicit creator consent fields in \`tikTokSettings\` (\`previewConsent: true\` and privacy settings) confirmed by the human for each video.`,
    }),
  },
  {
    slug: "channels-and-billing",
    title: "Channels and Billing",
    description:
      "Connect or reconnect social channels via direct OAuth links, generate Polar subscription checkout links, and verify CMO.xyz plan and credit status.",
    markdown: buildSkillMarkdown({
      slug: "channels-and-billing",
      description:
        "Connect or reconnect social channels via direct OAuth links, generate Polar subscription checkout links, and verify CMO.xyz plan and credit status.",
      body: `# Channels and Billing

## Connecting social channels (zero-website OAuth)
- Call \`cuso_connect_channel\` with \`projectId\` and \`provider\` (\`x\`, \`linkedin\`, \`instagram\`, \`facebook\`, \`youtube\`, \`tiktok\`).
- For reconnecting or replacing an existing connection, pass \`action: "reconnect"\` or \`"replace"\` with \`socialConnectionId\`.
- Share the returned \`connectUrl\` with the human. For LinkedIn or Facebook logins with multiple Pages, the callback displays a simple page picker before showing "Connected".
- Verify the active connection via \`cuso_get_status\` (\`section: "channels"\`).

## Managing subscription and Polar checkout
- Inspect \`cuso_get_status\` with \`section: "billing"\` to check plan tier, renewal status, and available credits.
- If a Cuso is awaiting subscription, call \`cuso_get_checkout_link\` with \`projectId\` and optional \`planTier\` / \`billingInterval\` (\`"month"\` or \`"year"\`) to produce a direct Polar checkout URL.
- Never start paid ad spend or approve paid commitments without explicit human confirmation.`,
    }),
  },
];

export const CMO_MCP_INSTRUCTIONS = [
  "You are connected to CMO.xyz (Cuso), an autonomous AI Chief Marketing Officer by Sumico, Inc.",
  "Owners never need to open a web dashboard: registration, Polar checkout, Brand Brain review, strategy approval, channel OAuth, chat, and draft approvals all run through this MCP server.",
  "If you do not have a token yet, call cuso_register with ownerEmail and websiteUrl to provision a pending Cuso and receive an agentToken plus a direct Polar checkoutUrl. Send agentToken as Authorization: Bearer <agentToken> on all follow-up calls.",
  "If you already have a token or OAuth session, call cuso_list first to find your projectId, then cuso_get_status to inspect current stage.",
  "Cuso's work runs asynchronously: use cuso_wait (up to 25 seconds per call) instead of tight polling loops.",
  "Safety rule: never call cuso_strategy_approve or cuso_draft_manage (approve, decline, or pause_calendar_entry) without explicit confirmation from the human owner on the exact plan or post.",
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
