import {
  type SokoBotInboxMessage,
  type SokoBotInboxMessageDetail,
  sokoBotReadsXDms,
} from "@sokosumi/soko-bot";
import type { TriagedMail } from "@/lib/soko-bot/mail-triage";
import { X_INBOX } from "@/lib/soko-bot/x-inbox";
import {
  type KeptMessageSource,
  MAX_KEPT_MESSAGES_PER_PACKET,
  type OwnerKeptMessages,
  ownerKeptMessages,
  readKeptMessage,
  searchKeptMessages,
  triageKeptMessages,
} from "@/services/soko-bot-kept-inbox.service";

export const MAX_X_DMS_PER_PACKET = MAX_KEPT_MESSAGES_PER_PACKET;

/** What a packet with X direct messages tells the bot about them. */
export const X_DM_GUIDE =
  'X direct messages are under their own heading, triaged like mail: brief them under "X messages" the same way. They are the owner\'s private messages: never answer on X yourself; offer to draft a reply in chat instead.';

export const X_DM_SOURCE: KeptMessageSource = {
  inbox: X_INBOX,
  reads: sokoBotReadsXDms,
  title: "X direct messages",
  guide: X_DM_GUIDE,
  logKey: "xDms",
};

/**
 * A personal bot's unseen X direct messages (all of the last day for the
 * briefing), from what contact capture kept. A shared bot reads none: they
 * are its connector's private messages, and a version without the X
 * messages skill reads none either.
 */
export function ownerXDms(
  bot: { id: string; userId: string | null; versionId: string | null },
  input: { briefing: boolean; since: Date },
): Promise<OwnerKeptMessages> {
  return ownerKeptMessages(X_DM_SOURCE, bot, input);
}

/** Jev tags DMs like mail; the owner's mail rules never act on them. */
export function triageXDms(
  sokoBotId: string,
  messages: readonly SokoBotInboxMessage[],
  source: "briefing" | "delta" | "standup",
): Promise<TriagedMail[]> {
  return triageKeptMessages(X_DM_SOURCE, sokoBotId, messages, source);
}

/** The owner's kept X DMs as search_inbox lists them, newest first. */
export function searchXDms(
  sokoBotId: string,
  input: { query?: string; since?: Date; limit: number },
): Promise<SokoBotInboxMessage[]> {
  return searchKeptMessages(X_DM_SOURCE, sokoBotId, input);
}

export function readXDm(
  sokoBotId: string,
  id: string,
): Promise<SokoBotInboxMessageDetail | null> {
  return readKeptMessage(X_DM_SOURCE, sokoBotId, id);
}
