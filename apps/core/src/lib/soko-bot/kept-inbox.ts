import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import type {
  SokoBotInboxMessage,
  SokoBotInboxMessageDetail,
} from "@sokosumi/soko-bot";
import prisma from "@/lib/db/prisma";

/**
 * A personal Soko Bot's messages of the last day from a source that is not a
 * mailbox (X direct messages, Slack). Contact capture is their only reader;
 * it keeps the new ones on the bot's own connection's cursor, and the hourly
 * ingest, the stand-up and search_inbox read them from there.
 */
const KEEP_MS = 26 * 60 * 60 * 1_000;
const MAX_ENTRIES = 200;
const TEXT_LENGTH = 1_000;
const SNIPPET_LENGTH = 300;

export interface KeptInboxEntry {
  id: string;
  conversationId: string;
  /** "Name (@username)", or what the source knows of the sender. */
  from: string;
  createdAt: string;
  text: string;
  /** The owner wrote it: shows they answered, never shown as a message. */
  fromOwner: boolean;
  /** Overrides the source's subject, e.g. "Slack mention in #launch". */
  subject?: string;
}

export interface KeptInboxSource {
  provider: string;
  /** Cursor keys of the kept entries and of those the ingest showed. */
  entriesKey: string;
  seenKey: string;
  subject: string;
  label: string;
}

type Cursor = Record<string, unknown>;

function cursorOf(value: Prisma.JsonValue | null): Cursor {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Cursor)
    : {};
}

/** Changes the connection's cursor under a row lock: capture and ingest both write it. */
async function updateCursor(
  integrationId: string,
  change: (cursor: Cursor) => Cursor,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ cursor: Prisma.JsonValue | null }[]>`
      SELECT "cursor" FROM ${sharedTable("soko_bot_integration")}
      WHERE "id" = ${integrationId}::uuid FOR UPDATE`;
    if (!row) return;
    await tx.sokoBotIntegration.update({
      where: { id: integrationId },
      data: {
        cursor: JSON.parse(
          JSON.stringify(change(cursorOf(row.cursor))),
        ) as Prisma.InputJsonObject,
      },
    });
  });
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function keptInbox(source: KeptInboxSource) {
  const kept = (cursor: Cursor): KeptInboxEntry[] => {
    const value = cursor[source.entriesKey];
    return Array.isArray(value) ? (value as KeptInboxEntry[]) : [];
  };

  /**
   * The kept entries still inside the window. Capture prunes only when new
   * ones arrive, so a quiet account's list ages: every read applies it.
   */
  function entries(
    cursor: Prisma.JsonValue | null,
    now: Date = new Date(),
  ): KeptInboxEntry[] {
    const floor = now.getTime() - KEEP_MS;
    return kept(cursorOf(cursor)).filter(
      (entry) => new Date(entry.createdAt).getTime() >= floor,
    );
  }

  function seenIds(cursor: Prisma.JsonValue | null): Set<string> {
    return new Set(stringList(cursorOf(cursor)[source.seenKey]));
  }

  /** Adds what capture read; keeps the last day, newest first. */
  async function keep(
    integrationId: string,
    added: readonly KeptInboxEntry[],
    now: Date,
  ): Promise<void> {
    const floor = now.getTime() - KEEP_MS;
    const fresh = added.filter(
      (entry) => new Date(entry.createdAt).getTime() >= floor,
    );
    if (fresh.length === 0) return;
    await updateCursor(integrationId, (cursor) => {
      const byId = new Map<string, KeptInboxEntry>();
      for (const entry of [...fresh, ...kept(cursor)])
        if (!byId.has(entry.id) && new Date(entry.createdAt).getTime() >= floor)
          byId.set(entry.id, {
            ...entry,
            text: entry.text.slice(0, TEXT_LENGTH),
          });
      const list = [...byId.values()]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_ENTRIES);
      const ids = new Set(list.map((entry) => entry.id));
      return {
        ...cursor,
        [source.entriesKey]: list,
        [source.seenKey]: stringList(cursor[source.seenKey]).filter((id) =>
          ids.has(id),
        ),
      };
    });
  }

  /** Records which entries the bot was shown. */
  async function markSeen(
    integrationId: string,
    ids: readonly string[],
  ): Promise<void> {
    if (ids.length === 0) return;
    await updateCursor(integrationId, (cursor) => ({
      ...cursor,
      [source.seenKey]: [
        ...new Set([...stringList(cursor[source.seenKey]), ...ids]),
      ],
    }));
  }

  /**
   * The messages others wrote, newest first, as inbox messages. One the
   * owner answered later in the same conversation carries `repliedAt`.
   */
  function messages(
    list: readonly KeptInboxEntry[],
    since?: Date,
  ): SokoBotInboxMessage[] {
    const lastReply = new Map<string, string>();
    for (const entry of list)
      if (
        entry.fromOwner &&
        entry.createdAt > (lastReply.get(entry.conversationId) ?? "")
      )
        lastReply.set(entry.conversationId, entry.createdAt);
    return list
      .filter(
        (entry) =>
          !entry.fromOwner && (!since || new Date(entry.createdAt) > since),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((entry) => {
        const last = lastReply.get(entry.conversationId);
        const reply = last && last > entry.createdAt ? last : null;
        return {
          provider: source.provider,
          id: entry.id,
          threadId: entry.conversationId,
          from: entry.from,
          to: [],
          subject: entry.subject ?? source.subject,
          snippet: entry.text.slice(0, SNIPPET_LENGTH),
          receivedAt: entry.createdAt,
          unread: !reply,
          labels: [source.label],
          ...(reply ? { repliedAt: reply } : {}),
        };
      });
  }

  function detail(
    list: readonly KeptInboxEntry[],
    id: string,
  ): SokoBotInboxMessageDetail | null {
    const entry = list.find((candidate) => candidate.id === id);
    const message = messages(list).find((m) => m.id === id);
    if (!entry || !message) return null;
    return { ...message, body: entry.text, attachments: [] };
  }

  return { source, entries, seenIds, keep, markSeen, messages, detail };
}

export type KeptInbox = ReturnType<typeof keptInbox>;
