import { SOKO_BOT_SLACK_CAPTURE_TOOLS } from "@sokosumi/soko-bot";
import type { SlackConversation } from "@/lib/contacts/capture-extract";
import { type KeptInboxEntry, keptInbox } from "./kept-inbox";

/**
 * A personal Soko Bot's Slack messages of the last day: direct messages,
 * mentions and messages in channels the owner is in. Contact capture walks
 * the owner's conversations every hour anyway; it keeps the new messages
 * here, on the bot's Slack connection, for the ingest, the stand-up and
 * search_inbox.
 */
export const SLACK_INBOX_PROVIDER = SOKO_BOT_SLACK_CAPTURE_TOOLS.provider;

export const SLACK_INBOX = keptInbox({
  provider: SLACK_INBOX_PROVIDER,
  entriesKey: "slackMessages",
  seenKey: "slackSeenIds",
  subject: "Slack message",
  label: "SLACK",
});

/** A kept Slack message's id: its conversation and Slack timestamp. */
export function slackMessageId(conversationId: string, ts: string): string {
  return `${conversationId}:${ts}`;
}

export function parseSlackMessageId(
  id: string,
): { conversationId: string; ts: string } | null {
  const match = /^([A-Z0-9]+):(\d+\.\d+)$/i.exec(id.trim());
  return match?.[1] && match[2]
    ? { conversationId: match[1], ts: match[2] }
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** Who wrote a message, from its own profile or a name capture looked up. */
function senderName(
  message: unknown,
  user: string,
  names: ReadonlyMap<string, string | null>,
): string {
  const profile = field(message, "user_profile");
  return (
    text(field(profile, "real_name")) ||
    text(field(profile, "display_name")) ||
    names.get(user) ||
    `Slack user ${user}`
  );
}

/**
 * What the inbox keeps of one conversation's history: people's messages
 * (no bots, joins or other events), each with where it was and whether it
 * mentions the owner.
 */
export function slackInboxEntries(input: {
  conversation: SlackConversation;
  messages: readonly unknown[];
  ownerSlackId: string;
  names: ReadonlyMap<string, string | null>;
}): KeptInboxEntry[] {
  const { conversation, ownerSlackId } = input;
  const where = conversation.dmUserId
    ? "Slack DM"
    : conversation.isDirect
      ? "Slack group DM"
      : `#${conversation.name ?? "channel"}`;
  return input.messages.flatMap((message): KeptInboxEntry[] => {
    const user = text(field(message, "user"));
    const subtype = text(field(message, "subtype"));
    const ts = text(field(message, "ts"));
    const seconds = Number(ts);
    if (
      !user ||
      field(message, "bot_id") ||
      (subtype && subtype !== "thread_broadcast") ||
      !Number.isFinite(seconds) ||
      seconds <= 0
    )
      return [];
    const body = text(field(message, "text"));
    const mention = body.includes(`<@${ownerSlackId}>`);
    return [
      {
        id: slackMessageId(conversation.id, ts),
        conversationId: conversation.id,
        from: senderName(message, user, input.names),
        createdAt: new Date(seconds * 1000).toISOString(),
        text: body,
        fromOwner: user === ownerSlackId,
        subject: conversation.isDirect
          ? where
          : mention
            ? `Slack mention in ${where}`
            : `Slack ${where}`,
      },
    ];
  });
}
