import {
  SOKO_BOT_SLACK_CAPTURE_TOOLS,
  sokoBotReadsSlack,
} from "@sokosumi/soko-bot";
import type { RequestLogger } from "evlog";
import { logCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { TriagedMail } from "@/lib/soko-bot/mail-triage";
import {
  parseSlackMessageId,
  SLACK_INBOX,
  SLACK_INBOX_PROVIDER,
} from "@/lib/soko-bot/slack-inbox";
import {
  type ComposioIntegrationAccount,
  executeIntegrationTool,
} from "@/services/composio-integration-tools.service";
import { activeIntegrationsForBot } from "@/services/soko-bot-integrations.service";
import type { KeptMessageSource } from "@/services/soko-bot-kept-inbox.service";

const TOOLS = SOKO_BOT_SLACK_CAPTURE_TOOLS;

export const SLACK_GUIDE =
  'Slack messages are under their own heading, triaged like mail: brief them under "Slack" the same way, mentions and direct messages first. They are the owner\'s private messages: never post or answer on Slack yourself; offer to draft a reply in chat instead.';

export const SLACK_SOURCE: KeptMessageSource = {
  inbox: SLACK_INBOX,
  reads: sokoBotReadsSlack,
  title: "Slack messages",
  guide: SLACK_GUIDE,
  logKey: "slack",
};

/** Conversations marked at once; Slack allows about 50 marks a minute. */
const MARK_CONCURRENCY = 4;
/** One call stops starting conversations after this, well inside a tool call. */
const MARK_BUDGET_MS = 75_000;
const LIST_PAGES = 10;
const MAX_FAILURES_LISTED = 10;

export interface SlackMarkReadResult {
  provider: "slack";
  /** Conversations the owner is in that this call went through. */
  conversations: number;
  /** Read up to their newest message now. */
  markedRead: number;
  /** No messages, so nothing to mark. */
  empty: number;
  failed: number;
  failures: { conversation: string; error: string }[];
  /** Conversations left for the next call, with `pageToken`. */
  remaining: number;
  pageToken?: string;
  note?: string;
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function listOf(value: unknown, key: string): unknown[] {
  const found = field(value, key);
  return Array.isArray(found) ? found : [];
}

function isRateLimit(error: unknown): boolean {
  return /rate.?limit|ratelimited|429/i.test(
    error instanceof Error ? error.message : String(error),
  );
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

/** The owner's conversations, with a name to report them by. */
async function memberConversations(
  integration: ComposioIntegrationAccount,
): Promise<{ id: string; name: string }[]> {
  const conversations: { id: string; name: string }[] = [];
  let cursor = "";
  for (let page = 0; page < LIST_PAGES; page += 1) {
    const list = await executeIntegrationTool(
      integration,
      TOOLS.listConversations,
      {
        types: "im,mpim,private_channel,public_channel",
        exclude_archived: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      },
    );
    for (const raw of listOf(list, "channels")) {
      const id = text(field(raw, "id"));
      // A public channel the owner never joined has nothing of theirs to read.
      if (!id || field(raw, "is_member") === false) continue;
      const name = text(field(raw, "name"));
      conversations.push({
        id,
        name:
          field(raw, "is_im") === true ? "a direct message" : `#${name || id}`,
      });
    }
    cursor = text(field(field(list, "response_metadata"), "next_cursor"));
    if (!cursor) break;
  }
  return conversations;
}

/** Slack's read cursor at `ts`: everything up to it is read. */
async function setReadCursor(
  integration: ComposioIntegrationAccount,
  channel: string,
  ts: string,
): Promise<void> {
  await executeIntegrationTool(integration, TOOLS.setReadCursor, {
    channel,
    ts,
  });
}

/** Marks one conversation read up to its newest message. */
async function markConversationRead(
  integration: ComposioIntegrationAccount,
  channel: string,
): Promise<"marked" | "empty"> {
  const history = await executeIntegrationTool(
    integration,
    TOOLS.conversationHistory,
    { channel, limit: 1 },
  );
  const newest = text(field(listOf(history, "messages")[0], "ts"));
  if (!newest) return "empty";
  await setReadCursor(integration, channel, newest);
  return "marked";
}

/**
 * Marks every conversation the owner is in read, each up to its newest
 * message, and says how many: a read cursor Slack accepted is the proof. A
 * workspace too big for one call, or a Slack rate limit, stops early with a
 * `pageToken` the next call goes on from.
 */
export async function markAllSlackRead(
  integration: ComposioIntegrationAccount,
  input: { pageToken?: string; budgetMs?: number },
): Promise<SlackMarkReadResult> {
  const conversations = await memberConversations(integration);
  const start = Math.min(
    Math.max(Number.parseInt(input.pageToken ?? "0", 10) || 0, 0),
    conversations.length,
  );
  const todo = conversations.slice(start);
  const deadline = Date.now() + (input.budgetMs ?? MARK_BUDGET_MS);
  const result: SlackMarkReadResult = {
    provider: "slack",
    conversations: 0,
    markedRead: 0,
    empty: 0,
    failed: 0,
    failures: [],
    remaining: 0,
  };
  let next = 0;
  let resumeAt: number | null = null;
  const worker = async () => {
    while (next < todo.length && resumeAt === null && Date.now() < deadline) {
      const index = next;
      next += 1;
      const conversation = todo[index];
      if (!conversation) break;
      try {
        const outcome = await markConversationRead(
          integration,
          conversation.id,
        );
        result.conversations += 1;
        if (outcome === "marked") result.markedRead += 1;
        else result.empty += 1;
      } catch (error) {
        if (isRateLimit(error)) {
          resumeAt = Math.min(resumeAt ?? index, index);
          return;
        }
        result.conversations += 1;
        result.failed += 1;
        if (result.failures.length < MAX_FAILURES_LISTED)
          result.failures.push({
            conversation: conversation.name,
            error: errorText(error),
          });
      }
    }
  };
  await Promise.all(Array.from({ length: MARK_CONCURRENCY }, worker));
  const stoppedAt = start + (resumeAt ?? next);
  result.remaining = conversations.length - stoppedAt;
  if (result.remaining > 0) {
    result.pageToken = String(stoppedAt);
    result.note = `${result.remaining} conversations are left${resumeAt !== null ? " because Slack asked to slow down" : ""}: call update_emails again with provider slack, all: true and this pageToken.`;
  }
  return result;
}

/** Marks the conversations of these kept messages read, each up to its newest one. */
export async function markSlackMessagesRead(
  integration: ComposioIntegrationAccount,
  messageIds: readonly string[],
): Promise<SlackMarkReadResult> {
  const newest = new Map<string, string>();
  const unknown: string[] = [];
  for (const id of messageIds) {
    const parsed = parseSlackMessageId(id);
    if (!parsed) {
      unknown.push(id);
      continue;
    }
    const known = newest.get(parsed.conversationId);
    if (!known || Number(parsed.ts) > Number(known))
      newest.set(parsed.conversationId, parsed.ts);
  }
  const result: SlackMarkReadResult = {
    provider: "slack",
    conversations: newest.size,
    markedRead: 0,
    empty: 0,
    failed: unknown.length,
    failures: unknown.slice(0, MAX_FAILURES_LISTED).map((id) => ({
      conversation: id,
      error: "Not a Slack message id from search_inbox",
    })),
    remaining: 0,
  };
  for (const [channel, ts] of newest) {
    try {
      await setReadCursor(integration, channel, ts);
      result.markedRead += 1;
    } catch (error) {
      result.failed += 1;
      if (result.failures.length < MAX_FAILURES_LISTED)
        result.failures.push({
          conversation: channel,
          error: errorText(error),
        });
    }
  }
  return result;
}

/**
 * Marks read the Slack conversations whose new messages Jev all tagged bulk,
 * up to the newest of them, so what stays unread in Slack is what Jev found
 * urgent or notable. A conversation with any other message, or one Jev did
 * not tag, is left alone. A refusal is a warning on `log`, not retried.
 */
export async function autoReadBulkSlack(
  sokoBotId: string,
  messages: readonly TriagedMail[],
  log: Pick<RequestLogger, "warn" | "getContext">,
): Promise<{ markedRead: number; failed: number }> {
  const byConversation = new Map<string, TriagedMail[]>();
  for (const item of messages) {
    const conversation = item.message.threadId;
    if (!conversation) continue;
    byConversation.set(conversation, [
      ...(byConversation.get(conversation) ?? []),
      item,
    ]);
  }
  const ids = [...byConversation.values()].flatMap((items) =>
    items.every((item) => item.tag === "BULK" && item.message.unread)
      ? [
          items.reduce((a, b) =>
            a.message.receivedAt >= b.message.receivedAt ? a : b,
          ).message.id,
        ]
      : [],
  );
  if (ids.length === 0) return { markedRead: 0, failed: 0 };
  const [integration] = await activeIntegrationsForBot(
    sokoBotId,
    "generic",
    SLACK_INBOX_PROVIDER,
  );
  if (!integration) return { markedRead: 0, failed: 0 };
  try {
    const result = await markSlackMessagesRead(integration, ids);
    if (result.failed > 0)
      logCoreWarning(
        log,
        {
          message: "Could not mark some of a Soko Bot owner's bulk Slack read",
          why: "Slack refused setting the read cursor of a conversation",
          fix: "The next check tries again with its own messages. If it keeps failing, ask the owner to reconnect Slack so it grants the write scopes.",
        },
        {
          slackAutoReadFailures: [{ sokoBotId, conversations: result.failed }],
        },
      );
    return { markedRead: result.markedRead, failed: result.failed };
  } catch (error) {
    logCoreWarning(
      log,
      {
        message: "Could not mark a Soko Bot owner's bulk Slack read",
        why: "Slack refused setting a read cursor",
        fix: "The next check tries again with its own messages.",
      },
      {
        slackAutoReadFailures: [
          {
            sokoBotId,
            conversations: ids.length,
            ...messageSafeErrorFields(error),
          },
        ],
      },
    );
    return { markedRead: 0, failed: ids.length };
  }
}
