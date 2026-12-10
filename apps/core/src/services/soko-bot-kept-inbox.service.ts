import {
  getSokoBotVersion,
  type SokoBotInboxMessage,
  type SokoBotInboxMessageDetail,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";
import type { KeptInbox } from "@/lib/soko-bot/kept-inbox";
import { type TriagedMail, triageMail } from "@/lib/soko-bot/mail-triage";
import { activeIntegrationsForBot } from "@/services/soko-bot-integrations.service";

/** Messages a packet shows from one kept source (X DMs, Slack). */
export const MAX_KEPT_MESSAGES_PER_PACKET = 40;

/**
 * A source of the owner's private messages that capture keeps for the inbox
 * (lib/soko-bot/kept-inbox): which bots read it, and what a packet says
 * about it.
 */
export interface KeptMessageSource {
  inbox: KeptInbox;
  /** The version's skills include the one that reads this source. */
  reads: (skills: readonly string[]) => boolean;
  /** The packet's heading for these messages. */
  title: string;
  /** What a packet with these messages tells the bot about them. */
  guide: string;
  /** The flag the triage event carries for these messages. */
  logKey: string;
}

export interface OwnerKeptMessages {
  messages: SokoBotInboxMessage[];
  markSeen: (now: Date) => Promise<void>;
}

/** Whether this bot reads the source: personal, on a version that reads it. */
export function readsKeptSource(
  source: KeptMessageSource,
  bot: { userId: string | null; versionId: string | null },
): boolean {
  return (
    Boolean(bot.userId) && source.reads(getSokoBotVersion(bot.versionId).skills)
  );
}

/**
 * A personal bot's unseen messages of the source (all of the last day for
 * the briefing), from what contact capture kept. A shared bot reads none:
 * they are its connector's private messages, and a version without the
 * source's skill reads none either.
 */
export async function ownerKeptMessages(
  source: KeptMessageSource,
  bot: { id: string; userId: string | null; versionId: string | null },
  input: { briefing: boolean; since: Date },
): Promise<OwnerKeptMessages> {
  const none = { messages: [], markSeen: async () => undefined };
  if (!readsKeptSource(source, bot)) return none;
  const { inbox } = source;
  const integrations = await activeIntegrationsForBot(
    bot.id,
    "generic",
    inbox.source.provider,
  );
  const shown = new Map<string, string[]>();
  const messages: SokoBotInboxMessage[] = [];
  for (const integration of integrations) {
    const seen = inbox.seenIds(integration.cursor);
    const fresh = inbox
      .messages(inbox.entries(integration.cursor), input.since)
      .filter((message) => input.briefing || !seen.has(message.id))
      .slice(0, MAX_KEPT_MESSAGES_PER_PACKET);
    shown.set(
      integration.id,
      fresh.map((message) => message.id),
    );
    messages.push(...fresh);
  }
  return {
    messages: messages
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, MAX_KEPT_MESSAGES_PER_PACKET),
    markSeen: async (now) => {
      for (const [id, ids] of shown) {
        await inbox.markSeen(id, ids);
        await prisma.sokoBotIntegration.update({
          where: { id },
          data: { lastIngestAt: now },
        });
      }
    },
  };
}

/** Jev tags them like mail; the owner's mail rules never act on them. */
export async function triageKeptMessages(
  source: KeptMessageSource,
  sokoBotId: string,
  messages: readonly SokoBotInboxMessage[],
  kind: "briefing" | "delta" | "standup",
): Promise<TriagedMail[]> {
  if (messages.length === 0) return [];
  const triage = await triageMail({ sokoBotId, mail: messages, source: kind });
  triage.log.set({ [source.logKey]: true });
  triage.log.emit();
  return triage.mail.map((item) => ({ ...item, matchesRule: false }));
}

/** The owner's kept messages as search_inbox lists them, newest first. */
export async function searchKeptMessages(
  source: KeptMessageSource,
  sokoBotId: string,
  input: { query?: string; since?: Date; limit: number },
): Promise<SokoBotInboxMessage[]> {
  const { inbox } = source;
  const words = (input.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const integrations = await activeIntegrationsForBot(
    sokoBotId,
    "generic",
    inbox.source.provider,
  );
  return integrations
    .flatMap((integration) => {
      const entries = inbox.entries(integration.cursor);
      // The whole kept text, not the shorter snippet the bot is shown.
      const matching = new Set(
        entries
          .filter((entry) => {
            const text =
              `${entry.from} ${entry.subject ?? ""} ${entry.text}`.toLowerCase();
            return words.every((word) => text.includes(word));
          })
          .map((entry) => entry.id),
      );
      return inbox
        .messages(entries, input.since)
        .filter((message) => matching.has(message.id));
    })
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .slice(0, input.limit);
}

export async function readKeptMessage(
  source: KeptMessageSource,
  sokoBotId: string,
  id: string,
): Promise<SokoBotInboxMessageDetail | null> {
  const { inbox } = source;
  for (const integration of await activeIntegrationsForBot(
    sokoBotId,
    "generic",
    inbox.source.provider,
  )) {
    const detail = inbox.detail(inbox.entries(integration.cursor), id);
    if (detail) return detail;
  }
  return null;
}
