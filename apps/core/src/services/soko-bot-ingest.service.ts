import {
  getSokoBotVersion,
  SOKO_BOT_BRIEF_FORMAT,
  type SokoBotCalendarEvent,
  type SokoBotInboxMessage,
} from "@sokosumi/soko-bot";
import { createError } from "evlog";
import {
  createNetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createCoreLogger } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { sokoBotSelfStarter } from "@/lib/soko-bot/acting-user";
import {
  MAIL_TRIAGE_GUIDE,
  type TriagedMail,
  triagedMailLines,
  triageMail,
} from "@/lib/soko-bot/mail-triage";
import { reportSokoBotReconciliationLeaseLoss } from "@/lib/soko-bot/reconciliation-lease";
import { SYSTEM_TURN_ROUTES } from "@/lib/soko-bot/system-routes";
import { calendarPeopleBlock } from "@/services/contacts-context.service";
import {
  SokoBotBusyError,
  sokoBotControlPlane,
} from "@/services/soko-bot-control-plane.service";
import { sweepLeaverSokoBotIntegrations } from "@/services/soko-bot-integration-leaver.service";
import {
  activeIntegrationsForBot,
  fetchCalendarEvents,
  fetchInboxMessages,
  withOwnerReplies,
} from "@/services/soko-bot-integrations.service";
import {
  MAX_KEPT_MESSAGES_PER_PACKET,
  ownerKeptMessages,
  triageKeptMessages,
} from "@/services/soko-bot-kept-inbox.service";
import { autoReadBulkMail } from "@/services/soko-bot-mail-auto-read.service";
import {
  isIdleSokoBot,
  proactiveGate,
} from "@/services/soko-bot-proactive.service";
import {
  autoReadBulkSlack,
  SLACK_GUIDE,
  SLACK_SOURCE,
} from "@/services/soko-bot-slack.service";
import {
  MAX_X_DMS_PER_PACKET,
  ownerXDms,
  triageXDms,
  X_DM_GUIDE,
} from "@/services/soko-bot-x-dms.service";

const HOUR_MS = 60 * 60 * 1_000;
/** New mail is checked at most this often per bot. */
const DELTA_INTERVAL_MS = HOUR_MS;
/** The briefing summarises this much mail; a fresh connection starts here. */
const LOOKBACK_MS = 24 * HOUR_MS;
const BRIEFING_HOUR = 7;
/**
 * An hourly check reads every mail since the last one, up to this many: the
 * cursor moves past whatever it read, so a lower cap left the rest of a busy
 * hour untriaged and unread for good.
 */
const MAX_MAIL_PER_CHECK = 100;
/**
 * Mail can land after mail with a later timestamp: a mailbox that collects
 * another account's mail gets it in batches stamped with the original time.
 * A check therefore looks this far behind the newest mail it saw and skips
 * the ids it already handled, instead of trusting the timestamp alone.
 */
const LATE_MAIL_MS = 6 * HOUR_MS;
const MAX_MAIL_PER_FETCH = 300;
const MAX_MAIL_PER_BRIEFING = 40;
const MAX_EVENTS_PER_PACKET = 15;

const OPERATION = "soko_bot_ingest";

/**
 * The ingest cron runs after its response, so a failure the run survives is
 * its own error event with the context of that bot. `why` is Core's own
 * sentence; the error goes into `cause`, except where it can quote a mail, a
 * calendar entry or a prompt built from them (`readsMail`): then the event
 * keeps only `messageSafeErrorFields`, never the error's text.
 */
function logIngestFailure(
  error: unknown,
  failure: { message: string; why: string; fix: string; readsMail?: true },
  context: Record<string, unknown> = {},
): void {
  const log = createCoreLogger({ operation: OPERATION, ...context });
  log.error(
    createError({
      message: failure.message,
      why: failure.why,
      fix: failure.fix,
      cause: !failure.readsMail && error instanceof Error ? error : undefined,
    }),
  );
  log.emit();
}

export interface SokoBotIngestSyncInput {
  abortSignal: AbortSignal;
  shouldContinue: () => boolean;
}

export interface SokoBotIngestSyncResult {
  bots: number;
  briefings: number;
  deltas: number;
  skipped: number;
  deferred: number;
  failed: number;
}

interface LocalClock {
  hour: number;
  /** YYYY-MM-DD in the bot's timezone. */
  date: string;
}

export function localClock(now: Date, timeZone: string): LocalClock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    hour: Number(get("hour")) % 24,
    date: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

/** A briefing is due once per local day, from 07:00 on. */
export function briefingDue(
  now: Date,
  timeZone: string,
  lastBriefingAt: Date | null,
): boolean {
  const clock = localClock(now, timeZone);
  if (clock.hour < BRIEFING_HOUR) return false;
  if (!lastBriefingAt) return true;
  return localClock(lastBriefingAt, timeZone).date !== clock.date;
}

function fmtTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function buildIngestMessage(input: {
  kind: "briefing" | "delta";
  timeZone: string;
  mail: readonly TriagedMail[];
  events: SokoBotCalendarEvent[];
  /** Contacts lines for the people on the calendar. */
  people?: string[];
  /** The owner's X direct messages, triaged like mail. */
  xMessages?: readonly TriagedMail[];
  /** The owner's Slack messages, triaged like mail. */
  slackMessages?: readonly TriagedMail[];
}): string {
  const xMessages = input.xMessages ?? [];
  const slackMessages = input.slackMessages ?? [];
  const lines: string[] = [];
  if (input.kind === "briefing") {
    lines.push(
      `Morning briefing time. Below is today's calendar and the mail of the last 24 hours, triaged by Jev. Give the owner a short briefing as described in your inbox skill: today's events, then the mail: urgent first with what each needs and by when, notable mail one line each, bulk only as a count. Update memory follow-ups, and propose (do not start) any delegable work. ${SOKO_BOT_BRIEF_FORMAT}`,
    );
  } else {
    lines.push(
      "New mail or messages arrived that Jev triaged as urgent. Tell the owner briefly what each urgent one needs and by when, as described in your inbox skill, then any notable mail one line each under Notable. Leave out any that, on reading, can wait for tomorrow's briefing; if no urgent mail is left, reply exactly `Nothing new worth flagging.`",
    );
  }
  if (input.mail.some((item) => item.matchesRule))
    lines.push(
      "Some mail matches a saved rule of the owner's (listed first). For each, read it with `read_email` and do what the rule says, such as `save_email_attachment` into the folder it names, then say in one line what you filed where. Do nothing a rule does not ask for.",
    );
  lines.push(MAIL_TRIAGE_GUIDE);
  if (xMessages.length > 0) lines.push(X_DM_GUIDE);
  if (slackMessages.length > 0) lines.push(SLACK_GUIDE);
  lines.push("");
  if (input.events.length > 0) {
    lines.push(`## Calendar (${input.timeZone})`);
    for (const event of input.events) {
      const when = event.allDay
        ? "all day"
        : `${fmtTime(event.startsAt, input.timeZone)}${event.endsAt ? `–${fmtTime(event.endsAt, input.timeZone).slice(-5)}` : ""}`;
      const who = event.attendees.length
        ? ` · with ${event.attendees.slice(0, 4).join(", ")}${event.attendees.length > 4 ? ` +${event.attendees.length - 4}` : ""}`
        : "";
      lines.push(
        `- ${when}: ${event.title}${event.location ? ` @ ${event.location}` : ""}${who} [${event.provider}:${event.id}]`,
      );
    }
    lines.push("");
  }
  if (input.people?.length) lines.push(...input.people);
  lines.push(
    ...triagedMailLines({
      timeZone: input.timeZone,
      mail: input.mail,
      limit:
        input.kind === "briefing" ? MAX_MAIL_PER_BRIEFING : MAX_MAIL_PER_CHECK,
    }),
    ...triagedMailLines({
      timeZone: input.timeZone,
      mail: xMessages,
      limit: MAX_X_DMS_PER_PACKET,
      title: "X direct messages",
    }),
    ...triagedMailLines({
      timeZone: input.timeZone,
      mail: slackMessages,
      limit: MAX_KEPT_MESSAGES_PER_PACKET,
      title: SLACK_SOURCE.title,
    }),
  );
  if (
    input.mail.length === 0 &&
    input.events.length === 0 &&
    xMessages.length === 0 &&
    slackMessages.length === 0
  ) {
    lines.push("Nothing new in mail or calendar.");
  }
  return lines.join("\n").trim();
}

/** The hourly delta packet for one bot right now (mail since `hours` ago); used by the lab. */
export async function buildIngestDeltaMessageForBot(
  sokoBotId: string,
  hours = 24,
): Promise<string> {
  const bot = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: sokoBotId },
    select: { id: true, userId: true, ingestTimezone: true, versionId: true },
  });
  const since = new Date(Date.now() - hours * HOUR_MS);
  const mail: SokoBotInboxMessage[] = [];
  for (const integration of await activeIntegrationsForBot(
    sokoBotId,
    "email",
  )) {
    mail.push(
      ...(await fetchInboxMessages(integration, {
        since,
        limit: MAX_MAIL_PER_CHECK,
      })),
    );
  }
  mail.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  const triage = await triageMail({
    sokoBotId,
    mail: mail.slice(0, MAX_MAIL_PER_CHECK),
    source: "lab",
  });
  triage.log.emit();
  const xDms = await ownerXDms(bot, { briefing: true, since });
  const slack = await ownerKeptMessages(SLACK_SOURCE, bot, {
    briefing: true,
    since,
  });
  return buildIngestMessage({
    kind: "delta",
    timeZone: bot.ingestTimezone,
    mail: triage.mail,
    events: [],
    xMessages: await triageXDms(sokoBotId, xDms.messages, "delta"),
    slackMessages: await triageKeptMessages(
      SLACK_SOURCE,
      sokoBotId,
      slack.messages,
      "delta",
    ),
  });
}

export class SokoBotIngestSyncService {
  async syncIngest(
    input: SokoBotIngestSyncInput,
  ): Promise<SokoBotIngestSyncResult> {
    const result: SokoBotIngestSyncResult = {
      bots: 0,
      briefings: 0,
      deltas: 0,
      skipped: 0,
      deferred: 0,
      failed: 0,
    };
    // A member who left must not have their mailbox read once more.
    try {
      const disconnected = await sweepLeaverSokoBotIntegrations();
      if (disconnected > 0) {
        createCoreLogger({
          operation: OPERATION,
          leaverIntegrations: { disconnected },
        }).emit();
      }
    } catch (error) {
      logIngestFailure(error, {
        message: "Could not disconnect the integrations of members who left",
        why: "The leaver sweep failed",
        fix: "This run may still read the mailbox of a member who left. The next soko-bot-ingest sync sweeps again; if it fails every run, read error.cause and disconnect those integrations by hand.",
      });
    }
    const bots = await prisma.sokoBot.findMany({
      where: {
        archivedAt: null,
        integrations: { some: { status: "ACTIVE" } },
      },
      select: {
        id: true,
        userId: true,
        workspaceId: true,
        ingestTimezone: true,
        lastBriefingAt: true,
        mailAutoRead: true,
        versionId: true,
      },
    });
    for (const bot of bots) {
      if (!input.shouldContinue()) break;
      result.bots += 1;
      try {
        const outcome = await this.ingestBot(bot, input.abortSignal);
        result[outcome] += 1;
      } catch (error) {
        if (error instanceof SokoBotBusyError) {
          result.deferred += 1;
          continue;
        }
        result.failed += 1;
        logIngestFailure(
          error,
          {
            message: "Could not check a Soko Bot's mail and calendar",
            why: "Reading the mailbox, the calendar or Jev's tags failed",
            readsMail: true,
            fix: "The next soko-bot-ingest sync checks this bot again. If it fails every run, check failure.operation and failure.status, and the mailbox's state on the bot's console tile.",
          },
          {
            sokoBot: { id: bot.id },
            failure: messageSafeErrorFields(error),
          },
        );
      }
    }
    return result;
  }

  private async ingestBot(
    bot: {
      id: string;
      /** `null` for a shared bot. */
      userId: string | null;
      workspaceId: string;
      ingestTimezone: string;
      lastBriefingAt: Date | null;
      mailAutoRead: boolean;
      versionId: string | null;
    },
    abortSignal: AbortSignal,
  ): Promise<"briefings" | "deltas" | "skipped"> {
    const now = new Date();
    if (
      getSokoBotVersion(bot.versionId).profile !== "cmo" &&
      (await isIdleSokoBot(bot.id, now))
    )
      return "skipped";
    // Schedules are Mainnet's: the stand-up check reads Mainnet's schedule tables.
    const scope = createNetworkScope("mainnet");
    const hasStandup = await (
      sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb
    ).sokoBotSchedule.findFirst({
      where: { sokoBotId: bot.id, systemKey: "standup", enabled: true },
      select: { id: true },
    });
    // The daily stand-up carries calendar + mail; only bots without it get
    // the standalone morning briefing.
    const briefing =
      !hasStandup && briefingDue(now, bot.ingestTimezone, bot.lastBriefingAt);
    const mailIntegrations = await activeIntegrationsForBot(bot.id, "email");
    const dueMail = mailIntegrations.filter((integration) => {
      const last = cursorDate(integration.cursor, "lastIngestAt");
      return (
        briefing || !last || now.getTime() - last.getTime() >= DELTA_INTERVAL_MS
      );
    });
    const dayAgo = new Date(now.getTime() - LOOKBACK_MS);
    const xDms = await ownerXDms(bot, { briefing, since: dayAgo });
    const slack = await ownerKeptMessages(SLACK_SOURCE, bot, {
      briefing,
      since: dayAgo,
    });
    const keptCount = xDms.messages.length + slack.messages.length;
    if (!briefing && dueMail.length === 0 && keptCount === 0) return "skipped";

    const mail: SokoBotInboxMessage[] = [];
    const cursors = new Map<string, MailCursor>();
    for (const integration of dueMail) {
      const previous = cursorDate(integration.cursor, "newestSeenAt");
      // The briefing summarises the whole last day, mail the hourly checks
      // already looked at included; a check reads only what is new.
      const since =
        briefing || !previous
          ? dayAgo
          : new Date(previous.getTime() - LATE_MAIL_MS);
      let messages: SokoBotInboxMessage[];
      try {
        messages = await withOwnerReplies(
          integration,
          await fetchInboxMessages(integration, {
            since,
            limit: briefing ? MAX_MAIL_PER_BRIEFING : MAX_MAIL_PER_FETCH,
          }),
          since,
        );
      } catch (error) {
        // Surfaced on the console tile by the integrations service; the
        // bot must not treat an unreadable mailbox as an empty one.
        logIngestFailure(
          error,
          {
            message: "Could not read a Soko Bot's mailbox",
            why: `${integration.provider.name} rejected reading the mailbox`,
            readsMail: true,
            fix: "The mailbox is skipped this check and its cursor is kept, so no mail is lost. If it keeps failing, ask the owner to reconnect the mailbox.",
          },
          {
            sokoBot: { id: bot.id },
            integration: {
              provider: integration.provider.id,
              ...messageSafeErrorFields(error),
            },
          },
        );
        continue;
      }
      // A cursor from before `seenIds` handled everything up to its newest.
      const seen =
        cursorIds(integration.cursor, "seenIds") ??
        new Set(
          messages
            .filter((m) => previous && new Date(m.receivedAt) <= previous)
            .map((m) => m.id),
        );
      const fresh = messages
        .filter(
          (message) =>
            (briefing || !seen.has(message.id)) &&
            (!message.receivedAt || new Date(message.receivedAt) > since),
        )
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .slice(0, briefing ? MAX_MAIL_PER_BRIEFING : MAX_MAIL_PER_CHECK);
      mail.push(...fresh);
      const floor = (previous ?? since).toISOString();
      const newest =
        [...fresh.map((message) => message.receivedAt).filter(Boolean), floor]
          .sort()
          .at(-1) ?? floor;
      // Ids outside a check's window can no longer come back, so the list
      // stays as long as one window of mail. The briefing reads only part of
      // the day and keeps the list whole.
      const shown = new Set(fresh.map((message) => message.id));
      const inWindow = (ids: Set<string>) =>
        briefing
          ? [...ids]
          : messages.filter((m) => ids.has(m.id)).map((m) => m.id);
      cursors.set(integration.id, {
        previous: floor,
        newest,
        seenBefore: inWindow(seen),
        seenAfter: inWindow(new Set([...seen, ...shown])),
      });
    }
    mail.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));

    let events: SokoBotCalendarEvent[] = [];
    if (briefing) {
      const dayStart = new Date(now.getTime() - 60 * 60 * 1_000);
      const dayEnd = new Date(now.getTime() + 36 * HOUR_MS);
      for (const integration of await activeIntegrationsForBot(
        bot.id,
        "calendar",
      )) {
        events.push(
          ...(await fetchCalendarEvents(integration, {
            from: dayStart,
            to: dayEnd,
            limit: MAX_EVENTS_PER_PACKET,
          })),
        );
      }
      events = events.slice(0, MAX_EVENTS_PER_PACKET);
    }
    const people = events.length
      ? await calendarPeopleBlock({
          workspaceId: bot.workspaceId,
          attendees: events.flatMap((event) => event.attendees),
          timeZone: bot.ingestTimezone,
        }).catch(() => [])
      : [];

    // `consumed` is false when the mail was fetched but not shown to the bot:
    // the check is recorded, the mail stays unseen for the next open slot.
    const stamp = async (consumed = true) => {
      for (const [id, cursor] of cursors) {
        await prisma.sokoBotIntegration.update({
          where: { id },
          data: {
            lastIngestAt: now,
            cursor: {
              newestSeenAt: consumed ? cursor.newest : cursor.previous,
              seenIds: consumed ? cursor.seenAfter : cursor.seenBefore,
              lastIngestAt: now.toISOString(),
            },
          },
        });
      }
      if (consumed) {
        await xDms.markSeen(now);
        await slack.markSeen(now);
      }
      if (briefing && consumed) {
        await prisma.sokoBot.update({
          where: { id: bot.id },
          data: { lastBriefingAt: now },
        });
      }
    };

    if (!briefing && mail.length === 0 && keptCount === 0) {
      await stamp();
      return "skipped";
    }

    // A personal bot runs for its owner; a shared bot runs for nobody.
    const starter = sokoBotSelfStarter(bot);
    const kind = briefing ? "briefing" : "delta";
    const gate = await proactiveGate(bot.id);
    if (!gate.ok) {
      // Logged like the events sync's withheld wake: a capped bot and a quiet
      // inbox look the same from the outside.
      createCoreLogger({
        operation: OPERATION,
        sokoBot: { id: bot.id },
        wakeWithheld: {
          reason: gate.reason,
          usedToday: gate.usedToday,
          limit: gate.limit,
          mail: mail.length,
        },
      }).emit();
      // A capped bot is not woken, but its owner's bulk mail and Slack are
      // still read.
      if (bot.mailAutoRead && slack.messages.length > 0) {
        const log = createCoreLogger({
          operation: OPERATION,
          sokoBot: { id: bot.id },
        });
        log.set({
          slackAutoRead: await autoReadBulkSlack(
            bot.id,
            await triageKeptMessages(
              SLACK_SOURCE,
              bot.id,
              slack.messages,
              kind,
            ),
            log,
          ),
        });
        log.emit();
      }
      if (bot.mailAutoRead && mail.length > 0) {
        const tagged = await triageMail({
          sokoBotId: bot.id,
          mail: mail.slice(0, MAX_MAIL_PER_CHECK),
          source: kind,
        });
        tagged.log.set({
          outcome: "withheld",
          mailAutoRead: await autoReadBulkMail(bot.id, tagged.mail, tagged.log),
        });
        tagged.log.emit();
      }
      await stamp(false);
      return "skipped";
    }
    // Jev tags every mail the bot is shown. Between briefings only urgent
    // mail, or mail a saved rule of the owner's asks the bot to act on, wakes
    // it; the rest, and everything when Jev is down, waits for the briefing.
    const triage = await triageMail({
      sokoBotId: bot.id,
      mail: mail.slice(
        0,
        briefing ? MAX_MAIL_PER_BRIEFING : MAX_MAIL_PER_CHECK,
      ),
      source: kind,
    });
    if (bot.mailAutoRead)
      triage.log.set({
        mailAutoRead: await autoReadBulkMail(bot.id, triage.mail, triage.log),
      });
    const xTriage = await triageXDms(bot.id, xDms.messages, kind);
    const slackTriage = await triageKeptMessages(
      SLACK_SOURCE,
      bot.id,
      slack.messages,
      kind,
    );
    if (bot.mailAutoRead && slackTriage.length > 0)
      triage.log.set({
        slackAutoRead: await autoReadBulkSlack(bot.id, slackTriage, triage.log),
      });
    if (
      !briefing &&
      !triage.mail.some((item) => item.tag === "URGENT" || item.matchesRule) &&
      ![...xTriage, ...slackTriage].some((item) => item.tag === "URGENT")
    ) {
      triage.log.set({ outcome: "quiet" });
      triage.log.emit();
      await stamp();
      return "skipped";
    }
    let started: Awaited<ReturnType<typeof sokoBotControlPlane.startTurn>>;
    try {
      started = await sokoBotControlPlane.startTurn({
        network: "mainnet",
        ...starter,
        workspaceId: bot.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `ingest:${kind}:${bot.id}:${now.toISOString().slice(0, 13)}`,
        message: buildIngestMessage({
          kind,
          timeZone: bot.ingestTimezone,
          mail: triage.mail,
          events,
          people,
          xMessages: xTriage,
          slackMessages: slackTriage,
        }),
        source: "INGEST",
        presetRoute: SYSTEM_TURN_ROUTES[`ingest:${kind}`],
      });
      // The turn's answer shows whether the bot agreed: "Nothing new worth
      // flagging." after a wake means Jev let through mail that could wait.
      triage.log.set({ outcome: "woke", turn: { id: started.turnId } });
    } catch (error) {
      triage.log.set({
        outcome: error instanceof SokoBotBusyError ? "deferred" : "failed",
      });
      throw error;
    } finally {
      triage.log.emit();
    }
    await stamp();
    if (
      started.reconciliationLeaseToken &&
      (started.status === "STARTING" || started.status === "RUNNING")
    ) {
      await sokoBotControlPlane
        .reconcileTurn(
          started.turnId,
          abortSignal,
          started.reconciliationLeaseToken,
        )
        .catch((error) => {
          if (reportSokoBotReconciliationLeaseLoss(started.turnId, error))
            return;
          logIngestFailure(
            error,
            {
              message:
                "Could not reconcile a Soko Bot turn that ingest started",
              why: "Turn reconciliation threw",
              fix: "The soko-bot-turns sync picks the turn up. If the turn stays stuck, check failure.errorName and failure.status, and the turn's events.",
              readsMail: true,
            },
            {
              sokoBot: { id: bot.id },
              turn: { id: started.turnId },
              failure: messageSafeErrorFields(error),
            },
          );
        });
    }
    return briefing ? "briefings" : "deltas";
  }
}

interface MailCursor {
  previous: string;
  newest: string;
  seenBefore: string[];
  seenAfter: string[];
}

function cursorIds(cursor: unknown, key: string): Set<string> | null {
  if (!cursor || typeof cursor !== "object") return null;
  const value = (cursor as Record<string, unknown>)[key];
  if (!Array.isArray(value)) return null;
  return new Set(value.filter((id): id is string => typeof id === "string"));
}

function cursorDate(cursor: unknown, key: string): Date | null {
  if (!cursor || typeof cursor !== "object") return null;
  const value = (cursor as Record<string, unknown>)[key];
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export const sokoBotIngestSyncService = new SokoBotIngestSyncService();
