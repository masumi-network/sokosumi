import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  getSokoBotIntegrationProvider,
  isSokoBotEmailProvider,
  SOKO_BOT_POPULAR_TOOLKITS,
  type SokoBotCalendarEvent,
  type SokoBotInboxAttachment,
  type SokoBotInboxMessage,
  type SokoBotInboxMessageDetail,
  type SokoBotIntegrationProvider,
} from "@sokosumi/soko-bot";
import { getComposio } from "@/clients/composio.client";
import { adProviderForToolkit } from "@/config/ads-providers";
import { socialProviderForToolkit } from "@/config/social-providers";
import {
  list as asList,
  field as pick,
  text as str,
} from "@/lib/contacts/capture-provider";
import prisma from "@/lib/db/prisma";
import { evalWorldWorkspace } from "@/lib/evals/eval-world-context";
import { createCoreLogger, logCoreWarning, recordCoreError } from "@/lib/evlog";
import {
  invitationAddresses,
  mailboxAddresses,
} from "@/lib/soko-bot/integration-addresses";
import {
  executeIntegrationTool as execute,
  SokoBotIntegrationError,
} from "@/services/composio-integration-tools.service";
import { unsubscribeChanges } from "@/services/connected-calendar-changes";

const SLUG_PATTERN = /^[a-z0-9_-]{1,64}$/;

/** Known providers carry ingest kinds; any other Composio toolkit is generic. */
export function resolveProvider(id: string): SokoBotIntegrationProvider {
  const slug = id.trim().toLowerCase();
  const known = getSokoBotIntegrationProvider(slug);
  if (known) return known;
  if (!SLUG_PATTERN.test(slug)) {
    throw new SokoBotIntegrationError("Unknown provider", "UNKNOWN_PROVIDER");
  }
  return {
    id: slug,
    name: slug,
    kinds: [],
    tools: {},
    logoUrl: `https://logos.composio.dev/api/${slug}`,
  };
}

export interface SokoBotIntegrationCatalogEntry {
  provider: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  kinds: readonly string[];
  /** Composio's category names, first is the main one. Not in the route's schema. */
  categories?: string[];
}

/** A Composio toolkit Sokosumi does not offer, and why. */
export interface HiddenToolkit {
  provider: string;
  name: string;
  reason: "not-one-click" | "sokosumi-owned" | "ads-project" | "tiktok";
}

const CATALOG_TTL_MS = 60 * 60 * 1_000;
let catalogCache: {
  at: number;
  entries: SokoBotIntegrationCatalogEntry[];
  hidden: HiddenToolkit[];
} | null = null;

/** Asked of Composio in one page; it is refused above its cap, so 500 is the fallback. */
const CATALOG_SIZES = [1_000, 500] as const;

/** One click connects it: Composio signs the owner in, or a social auth config does. */
function connectable(toolkit: {
  slug: string;
  composioManagedAuthSchemes?: string[];
}): boolean {
  return (
    Boolean(toolkit.composioManagedAuthSchemes?.length) ||
    Boolean(getSokoBotIntegrationProvider(toolkit.slug.toLowerCase())) ||
    Boolean(socialProviderForToolkit(toolkit.slug.toLowerCase()))
  );
}

async function loadCatalog(): Promise<{
  entries: SokoBotIntegrationCatalogEntry[];
  hidden: HiddenToolkit[];
} | null> {
  const composio = await getComposio();
  if (!composio) return null;
  for (const limit of CATALOG_SIZES) {
    const toolkits = await composio.toolkits
      .get({ sortBy: "usage", limit })
      .catch(() => null);
    if (!toolkits) continue;
    const entries: SokoBotIntegrationCatalogEntry[] = [];
    const hidden: HiddenToolkit[] = [];
    for (const toolkit of toolkits) {
      const provider = toolkit.slug.toLowerCase();
      const reason: HiddenToolkit["reason"] | null =
        provider === "composio"
          ? "sokosumi-owned"
          : provider === "tiktok"
            ? "tiktok"
            : adProviderForToolkit(toolkit.slug)
              ? "ads-project"
              : connectable(toolkit)
                ? null
                : "not-one-click";
      if (reason) {
        hidden.push({ provider, name: toolkit.name, reason });
        continue;
      }
      const categories = (
        (toolkit.meta as { categories?: { name?: string }[] } | undefined)
          ?.categories ?? []
      )
        .map((c) => c.name)
        .filter((name): name is string => Boolean(name));
      entries.push({
        provider,
        name: toolkit.name,
        description: toolkit.meta?.description ?? null,
        logoUrl: toolkit.meta?.logo ?? null,
        kinds: getSokoBotIntegrationProvider(provider)?.kinds ?? [],
        categories,
      });
    }
    return { entries, hidden };
  }
  return null;
}

/**
 * The whole catalog Sokosumi offers, with Composio's categories, and the
 * toolkits it hides. Cached like the search; the curated list when Composio
 * is not reachable.
 */
export async function listSokoBotIntegrationCatalog(): Promise<{
  entries: SokoBotIntegrationCatalogEntry[];
  hidden: HiddenToolkit[];
}> {
  if (evalWorldWorkspace())
    return { entries: curatedCatalog("", 1_000), hidden: [] };
  if (!catalogCache || Date.now() - catalogCache.at > CATALOG_TTL_MS) {
    const loaded = await loadCatalog();
    if (!loaded) return { entries: curatedCatalog("", 1_000), hidden: [] };
    catalogCache = { at: Date.now(), ...loaded };
  }
  return { entries: catalogCache.entries, hidden: catalogCache.hidden };
}

/**
 * Every Composio toolkit a bot can connect in one click, most used first,
 * cached for an hour and filtered locally.
 */
export async function searchSokoBotIntegrationCatalog(
  query: string,
  limit = 20,
): Promise<SokoBotIntegrationCatalogEntry[]> {
  // An eval lane's turn lists the fixed curated toolkits: never the live
  // Composio catalog, and never the shared cache it fills.
  if (evalWorldWorkspace()) return curatedCatalog(query, limit);
  if (!catalogCache || Date.now() - catalogCache.at > CATALOG_TTL_MS) {
    const loaded = await loadCatalog();
    if (!loaded) return curatedCatalog(query, limit);
    catalogCache = { at: Date.now(), ...loaded };
  }
  const needle = query.trim().toLowerCase();
  const { entries } = catalogCache;
  if (!needle) return entries.slice(0, limit);
  const names: SokoBotIntegrationCatalogEntry[] = [];
  const descriptions: SokoBotIntegrationCatalogEntry[] = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (name.includes(needle) || entry.provider.includes(needle))
      names.push(entry);
    else if (entry.description?.toLowerCase().includes(needle))
      descriptions.push(entry);
  }
  return names.concat(descriptions).slice(0, limit);
}

function curatedCatalog(
  query: string,
  limit: number,
): SokoBotIntegrationCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  return SOKO_BOT_POPULAR_TOOLKITS.filter(
    (toolkit) =>
      !needle ||
      toolkit.id.includes(needle) ||
      toolkit.name.toLowerCase().includes(needle),
  )
    .slice(0, limit)
    .map((toolkit) => ({
      provider: toolkit.id,
      name: toolkit.name,
      description: null,
      logoUrl: null,
      kinds: [],
    }));
}

/**
 * Revoke the account snapshot captured atomically during bot deletion.
 * Failures go on the live request event (bot deletion, member removal), or
 * on their own event in the leaver sweep's cron.
 */
export async function revokeSokoBotIntegrationAccounts(
  sokoBotId: string,
  rows: {
    provider: string;
    composioAccountId: string;
    pendingComposioAccountId: string | null;
  }[],
): Promise<{ revoked: number; failed: string[] }> {
  if (rows.length === 0) return { revoked: 0, failed: [] };
  const composio = await getComposio();
  if (!composio) return { revoked: 0, failed: rows.map((r) => r.provider) };
  // Before the accounts go: their calendar change triggers (ADR 0089).
  await unsubscribeChanges(rows);

  const failed = new Set<string>();
  // One request can revoke for several bots on one event: each record
  // names its bot, since evlog concatenates arrays and overwrites scalars.
  const failures: {
    sokoBotId: string;
    provider: string;
    accountId: string;
    /** Composio's error, as redacted detail. */
    cause: unknown;
  }[] = [];
  let firstError: unknown;
  for (const row of rows) {
    for (const accountId of new Set([
      row.composioAccountId,
      row.pendingComposioAccountId,
    ])) {
      if (!accountId) continue;
      try {
        await composio.connectedAccounts.delete(accountId);
      } catch (error) {
        failed.add(row.provider);
        firstError ??= error;
        failures.push({
          sokoBotId,
          provider: row.provider,
          accountId,
          cause: error,
        });
      }
    }
  }
  if (failures.length > 0) {
    recordCoreError(
      { operation: "soko_bot_integration_revoke" },
      {
        message:
          "Could not revoke a Soko Bot's integration accounts at Composio",
        why: "Composio refused the delete",
        fix: "The integrations are gone from Sokosumi, but the accounts may still be live at Composio. Delete the account ids under integrationRevoke.failures in the Composio dashboard.",
        cause: firstError,
      },
      { integrationRevoke: { failures } },
    );
  }
  return { revoked: rows.length - failed.size, failed: [...failed] };
}

// ---------------------------------------------------------------------------
// Reading data through Composio tools, normalised per provider.
// ---------------------------------------------------------------------------

export interface ActiveIntegration {
  id: string;
  sokoBotId: string;
  provider: SokoBotIntegrationProvider;
  composioAccountId: string;
  /** The member who connected it; `null` on a personal bot means its owner. */
  connectorUserId: string | null;
  cursor: Prisma.JsonValue | null;
}

export async function activeIntegrationsForBot(
  sokoBotId: string,
  kind?: "email" | "calendar" | "generic",
  providerId?: string,
): Promise<ActiveIntegration[]> {
  const rows = await prisma.sokoBotIntegration.findMany({
    where: {
      sokoBotId,
      status: "ACTIVE",
      ...(providerId ? { provider: providerId } : {}),
    },
    select: {
      id: true,
      sokoBotId: true,
      provider: true,
      composioAccountId: true,
      connectorUserId: true,
      cursor: true,
    },
  });
  return rows.flatMap((row) => {
    const provider = resolveProvider(row.provider);
    if (kind === "generic") {
      if (isSokoBotEmailProvider(provider.id)) return [];
    } else if (kind && !provider.kinds.includes(kind)) {
      return [];
    }
    return [{ ...row, provider }];
  });
}

function isoOrEmpty(value: unknown): string {
  if (typeof value === "number") return new Date(value).toISOString();
  const text = str(value);
  if (!text) return "";
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? text : date.toISOString();
}

function normaliseMessage(
  providerId: string,
  raw: unknown,
): SokoBotInboxMessage {
  const from = pick(raw, "sender", "from");
  const fromText =
    from && typeof from === "object"
      ? (mailboxAddresses([from])[0] ?? "")
      : str(from);
  const labels = asList(pick(raw, "labelIds", "categories")).map(str);
  const isRead = pick(raw, "isRead");
  return {
    provider: providerId,
    id: str(pick(raw, "messageId", "id")),
    threadId: str(pick(raw, "threadId", "conversationId")) || null,
    from: fromText,
    to: mailboxAddresses(pick(raw, "to", "toRecipients")),
    subject: str(pick(raw, "subject")),
    snippet: (
      str(pick(pick(raw, "preview"), "body")) ||
      str(pick(raw, "preview", "snippet", "bodyPreview")) ||
      str(pick(raw, "messageText"))
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 400),
    receivedAt: isoOrEmpty(
      pick(raw, "messageTimestamp", "receivedDateTime", "internalDate", "date"),
    ),
    unread: typeof isRead === "boolean" ? !isRead : labels.includes("UNREAD"),
    labels,
  };
}

const MAX_CALENDAR_ATTENDEES = 20;

export function normaliseEvent(
  providerId: string,
  raw: unknown,
): SokoBotCalendarEvent {
  const start = pick(raw, "start");
  const end = pick(raw, "end");
  const startDate = str(pick(start, "dateTime", "date")) || str(start);
  const endDate = str(pick(end, "dateTime", "date")) || str(end);
  const allDay = Boolean(pick(start, "date")) || Boolean(pick(raw, "isAllDay"));
  const { attendees, organizer } = invitationAddresses(raw);
  return {
    provider: providerId,
    id: str(pick(raw, "id")),
    title: str(pick(raw, "summary", "subject", "title")) || "(no title)",
    startsAt: isoOrEmpty(startDate),
    endsAt: isoOrEmpty(endDate) || null,
    allDay,
    location:
      str(pick(raw, "location")) ||
      str(pick(pick(raw, "location"), "displayName")) ||
      null,
    attendees: attendees.slice(0, MAX_CALENDAR_ATTENDEES),
    ...((pick(raw, "attendeesOmitted") === true ||
      attendees.length > MAX_CALENDAR_ATTENDEES) && {
      attendeesIncomplete: true,
    }),
    organizer,
    description:
      str(pick(raw, "description", "bodyPreview")).slice(0, 500) || null,
    link: str(pick(raw, "htmlLink", "webLink")) || null,
    joinUrl:
      str(pick(raw, "hangoutLink")) ||
      str(pick(pick(raw, "onlineMeeting"), "joinUrl")) ||
      null,
    ...eventKind(raw),
    ...eventPrivacyAndStatus(raw),
  };
}

function eventPrivacyAndStatus(
  raw: unknown,
): Pick<SokoBotCalendarEvent, "visibility" | "status" | "declined"> {
  const visibility =
    str(pick(raw, "visibility", "sensitivity"))
      .trim()
      .toLowerCase() || null;
  const rawStatus = str(pick(raw, "status")).trim().toLowerCase();
  const isCancelled =
    pick(raw, "isCancelled") === true ||
    rawStatus === "cancelled" ||
    rawStatus === "canceled";
  const status = isCancelled ? "cancelled" : rawStatus || null;
  const topResponse = (
    str(pick(pick(raw, "responseStatus"), "response")) ||
    str(pick(raw, "responseStatus"))
  )
    .trim()
    .toLowerCase();
  const selfAttendeeDeclined = asList(pick(raw, "attendees")).some(
    (entry) =>
      pick(entry, "self") === true &&
      (str(pick(entry, "responseStatus")).trim().toLowerCase() === "declined" ||
        str(pick(pick(entry, "status"), "response"))
          .trim()
          .toLowerCase() === "declined"),
  );
  const declined =
    isCancelled || topResponse === "declined" || selfAttendeeDeclined;
  return {
    ...(visibility ? { visibility } : {}),
    ...(status ? { status } : {}),
    ...(declined ? { declined: true } : {}),
  };
}

const EVENT_TYPES = new Set([
  "workingLocation",
  "outOfOffice",
  "focusTime",
  "birthday",
]);

/** Google's `eventType` and Outlook's `showAs: "oof"`, and where a working location is. */
function eventKind(
  raw: unknown,
): Pick<SokoBotCalendarEvent, "eventType" | "workingLocation"> {
  const type = str(pick(raw, "eventType"));
  if (EVENT_TYPES.has(type)) {
    const props = pick(raw, "workingLocationProperties");
    const kind = str(pick(props, "type"));
    const workingLocation =
      type !== "workingLocation"
        ? null
        : kind === "homeOffice"
          ? "home"
          : kind === "officeLocation"
            ? str(pick(pick(props, "officeLocation"), "label")) || "office"
            : str(pick(pick(props, "customLocation"), "label")) || "elsewhere";
    return {
      eventType: type as NonNullable<SokoBotCalendarEvent["eventType"]>,
      workingLocation,
    };
  }
  if (str(pick(raw, "showAs")) === "oof") return { eventType: "outOfOffice" };
  return {};
}

/** Gmail's label ids for what the inbox tools change. */
const GMAIL_LABEL = { unread: "UNREAD", inbox: "INBOX" } as const;

function requireMailTool(
  integration: ActiveIntegration,
  tool: "modifyMessages" | "createDraft" | "sendDraft" | "getAttachment",
): string {
  const slug = integration.provider.tools[tool];
  if (!slug)
    throw new SokoBotIntegrationError(
      `${integration.provider.name} mail can only be read for now`,
    );
  return slug;
}

/**
 * Marks mail read or unread and archives it, in the owner's mailbox. Only
 * the changes asked for are made; nothing is sent or deleted.
 */
export async function modifyInboxMessages(
  integration: ActiveIntegration,
  messageIds: readonly string[],
  change: { read?: boolean; archive?: boolean },
): Promise<void> {
  if (messageIds.length === 0) return;
  const slug = requireMailTool(integration, "modifyMessages");
  const addLabelIds: string[] = [];
  const removeLabelIds: string[] = [];
  if (change.read === true) removeLabelIds.push(GMAIL_LABEL.unread);
  if (change.read === false) addLabelIds.push(GMAIL_LABEL.unread);
  if (change.archive) removeLabelIds.push(GMAIL_LABEL.inbox);
  if (addLabelIds.length === 0 && removeLabelIds.length === 0) return;
  await execute(integration, slug, {
    messageIds: [...messageIds],
    ...(addLabelIds.length ? { addLabelIds } : {}),
    ...(removeLabelIds.length ? { removeLabelIds } : {}),
  });
}

/** Writes a draft in the owner's mailbox; nothing is sent. Returns its id. */
export async function createInboxDraft(
  integration: ActiveIntegration,
  draft: {
    to: readonly string[];
    cc?: readonly string[];
    subject: string;
    body: string;
    threadId?: string;
  },
): Promise<string> {
  const slug = requireMailTool(integration, "createDraft");
  const [first, ...rest] = draft.to;
  const data = await execute(integration, slug, {
    ...(first ? { recipient_email: first } : {}),
    ...(rest.length ? { extra_recipients: rest } : {}),
    ...(draft.cc?.length ? { cc: [...draft.cc] } : {}),
    // A reply keeps the thread's subject; a subject would start a new one.
    ...(draft.threadId
      ? { thread_id: draft.threadId }
      : { subject: draft.subject }),
    body: draft.body,
  });
  const draftId =
    str(pick(data, "draft_id", "id")) ||
    str(pick(pick(data, "draft", "data"), "id"));
  if (!draftId)
    throw new SokoBotIntegrationError("The mailbox did not return a draft id");
  return draftId;
}

/** Sends a draft that is already in the owner's mailbox. */
export async function sendInboxDraft(
  integration: ActiveIntegration,
  draftId: string,
): Promise<void> {
  await execute(integration, requireMailTool(integration, "sendDraft"), {
    draft_id: draftId,
  });
}

/**
 * The message id of a draft in the owner's mailbox: search lists a draft by
 * its message id, while sending needs the draft id. Null when the provider
 * cannot say, or the draft is gone.
 */
export async function inboxDraftMessageId(
  integration: ActiveIntegration,
  draftId: string,
): Promise<string | null> {
  const slug = integration.provider.tools.getDraft;
  if (!slug) return null;
  const data = await execute(integration, slug, {
    draft_id: draftId,
    format: "minimal",
  }).catch(() => null);
  return draftMessageIdIn(data);
}

/** A draft's message id wherever the toolkit put it: `message.id` or `message_id`, possibly wrapped. */
export function draftMessageIdIn(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 3) return null;
  const direct =
    str(pick(pick(value, "message"), "id")) ||
    str(pick(value, "message_id", "messageId"));
  if (direct) return direct;
  for (const nested of Object.values(value as Record<string, unknown>)) {
    const found = draftMessageIdIn(nested, depth + 1);
    if (found) return found;
  }
  return null;
}

export async function fetchInboxMessages(
  integration: ActiveIntegration,
  options: {
    since?: Date;
    query?: string;
    unreadOnly?: boolean;
    limit: number;
  },
): Promise<SokoBotInboxMessage[]> {
  return (await fetchInboxPage(integration, options)).messages;
}

/** Sent mail looked at to see what the owner already answered. */
const SENT_MAIL_LIMIT = 50;

/**
 * Incoming mail as of now: each one the owner answered in its thread
 * afterwards carries `repliedAt`, and the owner's own sent mail (Gmail lists
 * it with the rest) is left out. Unreadable sent mail leaves the mail as is.
 */
export async function withOwnerReplies(
  integration: ActiveIntegration,
  messages: SokoBotInboxMessage[],
  since: Date,
): Promise<SokoBotInboxMessage[]> {
  if (messages.length === 0) return messages;
  const sent = await fetchInboxPage(integration, {
    since,
    limit: SENT_MAIL_LIMIT,
    ...(integration.provider.id === "gmail"
      ? { query: "in:sent" }
      : { folder: "sentitems" as const }),
  })
    .then((page) => page.messages)
    .catch(() => []);
  const sentIds = new Set(sent.map((message) => message.id));
  const lastReply = new Map<string, string>();
  for (const message of sent) {
    if (!message.threadId) continue;
    if (message.receivedAt > (lastReply.get(message.threadId) ?? ""))
      lastReply.set(message.threadId, message.receivedAt);
  }
  return messages
    .filter(
      (message) => !sentIds.has(message.id) && !message.labels.includes("SENT"),
    )
    .map((message) => {
      const reply = message.threadId
        ? lastReply.get(message.threadId)
        : undefined;
      return reply && reply > message.receivedAt
        ? { ...message, repliedAt: reply }
        : message;
    });
}

/**
 * One page of mail, newest first. Gmail hands back a page token; Outlook
 * pages by offset, so its token is the next `skip`. `raw` is the provider's
 * own items, for readers that need headers or recipients the normalised
 * shape leaves out (contact capture).
 */
export async function fetchInboxPage(
  integration: ActiveIntegration,
  options: {
    since?: Date;
    before?: Date;
    query?: string;
    unreadOnly?: boolean;
    /** Outlook folder; Gmail selects folders in `query` (`in:sent`). */
    folder?: "sentitems";
    /** Gmail: include the headers (List-Unsubscribe, Cc, …). */
    includePayload?: boolean;
    limit: number;
    pageToken?: string;
  },
): Promise<{
  messages: SokoBotInboxMessage[];
  raw: unknown[];
  nextPageToken: string | null;
}> {
  const slug = integration.provider.tools.listMessages;
  if (!slug) return { messages: [], raw: [], nextPageToken: null };
  const gmail = integration.provider.id === "gmail";
  const args: Record<string, unknown> = { max_results: options.limit };
  if (gmail) {
    const parts = [options.query ?? ""];
    if (options.since)
      parts.push(`after:${Math.floor(options.since.getTime() / 1000)}`);
    if (options.before)
      parts.push(`before:${Math.floor(options.before.getTime() / 1000)}`);
    if (options.unreadOnly) parts.push("is:unread");
    args.query = parts.filter(Boolean).join(" ");
    args.include_payload = options.includePayload ?? false;
    args.verbose = false;
    if (options.pageToken) args.page_token = options.pageToken;
  } else if (options.query) {
    // Graph refuses $search next to $filter or $orderby, and wants it quoted;
    // results come newest first, and since/unread are applied below.
    args.search = `"${options.query.replaceAll('"', "")}"`;
    args.top = options.limit;
  } else {
    const filters: string[] = [];
    if (options.since)
      filters.push(`receivedDateTime ge ${options.since.toISOString()}`);
    if (options.before)
      filters.push(`receivedDateTime lt ${options.before.toISOString()}`);
    if (options.unreadOnly) filters.push("isRead eq false");
    if (filters.length) args.filter = filters.join(" and ");
    args.top = options.limit;
    args.orderby = "receivedDateTime desc";
    if (options.folder) args.folder = options.folder;
    if (options.pageToken) args.skip = Number(options.pageToken) || 0;
  }
  const data = await execute(integration, slug, args);
  const items = asList(pick(data, "messages", "value", "items", "data"));
  const searched = !gmail && !!options.query;
  const messages = items
    .map((item) => normaliseMessage(integration.provider.id, item))
    .filter(
      (message) =>
        message.id &&
        (!searched ||
          ((!options.since ||
            message.receivedAt >= options.since.toISOString()) &&
            (!options.unreadOnly || message.unread))),
    );
  const nextPageToken = gmail
    ? str(pick(data, "nextPageToken", "next_page_token")) || null
    : !searched && items.length >= options.limit
      ? String((Number(options.pageToken) || 0) + items.length)
      : null;
  return { messages, raw: items, nextPageToken };
}

export async function fetchInboxMessage(
  integration: ActiveIntegration,
  messageId: string,
): Promise<SokoBotInboxMessageDetail> {
  const slug = integration.provider.tools.getMessage;
  if (!slug) throw new SokoBotIntegrationError("Provider cannot read mail");
  const args =
    integration.provider.id === "gmail"
      ? { message_id: messageId, format: "full" }
      : { message_id: messageId };
  const data = await execute(integration, slug, args);
  const raw = pick(data, "message", "data") ?? data;
  const body =
    str(pick(raw, "messageText", "text")) ||
    str(pick(pick(raw, "body"), "content")) ||
    str(pick(raw, "body", "snippet"));
  return {
    ...normaliseMessage(integration.provider.id, raw),
    body: body.slice(0, 20_000),
    attachments: messageAttachments(raw),
  };
}

function attachmentOf(entry: unknown): SokoBotInboxAttachment | null {
  const id = str(
    pick(entry, "attachmentId", "attachment_id") ??
      pick(pick(entry, "body"), "attachmentId"),
  );
  const filename = str(pick(entry, "filename", "fileName", "name"));
  if (!id || !filename) return null;
  const size = Number(pick(entry, "size") ?? pick(pick(entry, "body"), "size"));
  return {
    id,
    filename,
    mimeType:
      str(pick(entry, "mimeType", "mimetype", "contentType")) ||
      "application/octet-stream",
    size: Number.isFinite(size) && size > 0 ? size : null,
  };
}

/** Gmail lists attachments in `attachmentList`, and always in the payload's parts. */
function messageAttachments(raw: unknown): SokoBotInboxAttachment[] {
  const found = new Map<string, SokoBotInboxAttachment>();
  const add = (entry: unknown) => {
    const attachment = attachmentOf(entry);
    if (attachment && !found.has(attachment.id))
      found.set(attachment.id, attachment);
  };
  asList(pick(raw, "attachmentList", "attachments")).forEach(add);
  const walk = (part: unknown, depth: number) => {
    if (depth > 8) return;
    add(part);
    for (const child of asList(pick(part, "parts"))) walk(child, depth + 1);
  };
  walk(pick(raw, "payload"), 0);
  return [...found.values()];
}

/** Mail attachments a bot may save; Gmail's own limit is 25 MB. */
export const INBOX_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

function base64Bytes(value: string): Buffer | null {
  const text = value.replace(/^data:[^,]*,/, "").trim();
  if (!text || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  return Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

async function downloadBytes(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok)
    throw new SokoBotIntegrationError(
      `The attachment download failed (HTTP ${response.status})`,
    );
  const declared = Number(response.headers.get("content-length"));
  if (declared > INBOX_ATTACHMENT_MAX_BYTES)
    throw new SokoBotIntegrationError("The attachment is larger than 25 MB");
  return Buffer.from(await response.arrayBuffer());
}

/**
 * The bytes of one attachment. Composio documents the result only as
 * `data`, so a file link (`s3url`/`url`) and inline base64 are both read.
 */
export async function fetchInboxAttachment(
  integration: ActiveIntegration,
  input: { messageId: string; attachmentId: string; filename: string },
): Promise<Buffer> {
  const slug = requireMailTool(integration, "getAttachment");
  const data = await execute(integration, slug, {
    message_id: input.messageId,
    attachment_id: input.attachmentId,
    file_name: input.filename,
  });
  const candidates = [data, pick(data, "file", "data", "attachment")];
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      if (/^https:\/\//.test(candidate)) return downloadBytes(candidate);
      const bytes = base64Bytes(candidate);
      if (bytes) return bytes;
      continue;
    }
    const url = str(pick(candidate, "s3url", "s3_url", "url", "downloadUrl"));
    if (/^https:\/\//.test(url)) return downloadBytes(url);
    const inline = str(pick(candidate, "data", "content", "base64"));
    const bytes = inline ? base64Bytes(inline) : null;
    if (bytes) return bytes;
  }
  // Read from a Soko Bot turn's tool call, in the background: its own event.
  // Only the operation: the result's keys and values can quote the mail.
  const log = createCoreLogger({
    operation: "soko_bot_mail_attachment",
    integration: {
      id: integration.id,
      provider: integration.provider.id,
      operation: slug,
    },
  });
  logCoreWarning(log, {
    message: "A mailbox returned an attachment Sokosumi cannot read",
    why: "Composio's result held no file link and no base64 data",
    fix: "Run the attachment tool for a test mailbox in the Composio playground and teach fetchInboxAttachment the shape it returns.",
  });
  log.emit();
  throw new SokoBotIntegrationError(
    "The mailbox returned the attachment in a form Sokosumi cannot read",
  );
}

export async function fetchCalendarEvents(
  integration: ActiveIntegration,
  options: {
    from: Date;
    to: Date;
    limit: number;
    /** Provider pages to follow; one unless asked. */
    pages?: number;
  },
): Promise<SokoBotCalendarEvent[]> {
  return (await readCalendarPages(integration, options)).events;
}

/**
 * Whether the provider said the grant itself is gone (revoked, expired past
 * refresh, account deleted), as opposed to a one-off failure: a timeout, a
 * rate limit, a 5xx. Composio's failed-tool envelope names the first with a
 * fixed code (`connectionReason`); a status code alone never counts, so an
 * unclear failure keeps the copy.
 */
export function isGrantRevoked(error: unknown): boolean {
  return (
    error instanceof SokoBotIntegrationError &&
    error.details.connectionReason !== undefined
  );
}

/**
 * `fetchCalendarEvents` that also says whether it read every page: `complete`
 * is false when a later page failed, the page cap came first or
 * `shouldContinue` stopped it before a page, or a page held an item that is
 * not an event. Only a complete read proves that an event missing from it is
 * gone. A reply without an event list is not an empty calendar: it throws, as
 * does a revoked grant on any page.
 */
export async function readCalendarPages(
  integration: ActiveIntegration,
  options: {
    from: Date;
    to: Date;
    limit: number;
    pages?: number;
    shouldContinue?: () => boolean;
  },
): Promise<{
  events: SokoBotCalendarEvent[];
  complete: boolean;
  /** Stopped before a page because the run was out of time, page zero too: nothing failed. */
  deferred: boolean;
}> {
  const { pages = 1, shouldContinue = () => true, ...range } = options;
  const events: SokoBotCalendarEvent[] = [];
  let pageToken: string | undefined;
  let fetched = false;
  let malformed = false;
  let complete = false;
  let deferred = false;
  for (let page = 0; page < pages; page++) {
    if (!shouldContinue()) {
      // A time limit cannot undo a failure on a page already read.
      deferred = !malformed;
      break;
    }
    let result: Awaited<ReturnType<typeof fetchCalendarPage>>;
    try {
      result = await fetchCalendarPage(integration, { ...range, pageToken });
    } catch (error) {
      // A later page failing keeps the pages already read, unless the grant
      // itself is gone: that answers for the whole connection.
      if (page === 0 || isGrantRevoked(error)) throw error;
      break;
    }
    if (!result.listed)
      throw new SokoBotIntegrationError(
        "The calendar answered without an event list",
        "UPSTREAM",
        { operation: "calendar_events_page" },
      );
    fetched = true;
    events.push(...result.events);
    // Live reads still need later pages, but a dropped item rules out sync deletes.
    if (result.events.length < result.raw.length) malformed = true;
    if (!result.nextPageToken) {
      complete = !malformed;
      break;
    }
    pageToken = result.nextPageToken;
  }
  if (!fetched) return { events, complete, deferred };
  // A calendar is read inside the stand-up, meeting prep and briefings, not
  // by the hourly mail ingest, so the read itself records that it worked.
  // Raw SQL leaves `updatedAt` untouched so read-meetings' cache key only
  // invalidates on real connection or event writes.
  try {
    await stampCalendarRead(integration.id);
  } catch {
    // A missed stamp only affects the console tile, never the read itself.
  }
  return { events, complete, deferred };
}

/** Records a successful calendar read without touching `updatedAt`. */
export async function stampCalendarRead(integrationId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE ${sharedTable("soko_bot_integration")}
    SET "lastIngestAt" = NOW() AT TIME ZONE 'UTC'
    WHERE id = ${integrationId}::uuid
  `;
}

/**
 * One page of events between `from` and `to`, in start order. Google hands
 * back a page token; Outlook pages by offset. `raw` keeps the provider's
 * attendee details (responses, rooms) for contact capture.
 */
export async function fetchCalendarPage(
  integration: ActiveIntegration,
  options: { from: Date; to: Date; limit: number; pageToken?: string },
): Promise<{
  events: SokoBotCalendarEvent[];
  raw: unknown[];
  nextPageToken: string | null;
  /** Whether the reply held an event list at all; an empty one counts. */
  listed: boolean;
}> {
  const slug = integration.provider.tools.listEvents;
  if (!slug) return { events: [], raw: [], nextPageToken: null, listed: true };
  const google = integration.provider.id === "googlecalendar";
  const args: Record<string, unknown> = google
    ? {
        calendar_id: "primary",
        timeMin: options.from.toISOString(),
        timeMax: options.to.toISOString(),
        single_events: true,
        order_by: "startTime",
        max_results: options.limit,
        ...(options.pageToken ? { page_token: options.pageToken } : {}),
      }
    : {
        start_datetime: options.from.toISOString(),
        end_datetime: options.to.toISOString(),
        top: options.limit,
        ...(options.pageToken ? { skip: Number(options.pageToken) || 0 } : {}),
      };
  const data = await execute(integration, slug, args);
  const list = pick(data, "event_data", "events", "items", "value");
  const items = asList(list);
  const events = items
    .map((item) => normaliseEvent(integration.provider.id, item))
    .filter(
      (event) =>
        event.id &&
        Number.isFinite(Date.parse(event.startsAt)) &&
        (event.endsAt === null || Number.isFinite(Date.parse(event.endsAt))),
    );
  events.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const nextPageToken = google
    ? str(pick(data, "nextPageToken", "next_page_token")) || null
    : items.length >= options.limit
      ? String((Number(options.pageToken) || 0) + items.length)
      : null;
  return { events, raw: items, nextPageToken, listed: Array.isArray(list) };
}
