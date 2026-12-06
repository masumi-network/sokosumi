import {
  getSokoBotIntegrationProvider,
  isSokoBotEmailProvider,
  SOKO_BOT_SANDBOX_CAPABILITIES,
} from "@sokosumi/soko-bot";
import { DAY_MS } from "@/config/constants";
import {
  ME_SOKO_BOT,
  memberSokoBot,
  type SokoBotSelector,
} from "@/helpers/soko-bot-resolver";
import { databaseNow } from "@/lib/db/database-now";
import {
  createNetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { proactiveGate } from "@/services/soko-bot-proactive.service";

const DAYS = 30;

export interface SokoBotAutomationCheck {
  /** Stable per check (`schedule:<id>`, `integration:<provider>`); names can repeat. */
  id: string;
  /** `standup`, `weekly-wrap`, `mail`, or `schedule` for an owner's own. */
  key: string;
  name: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  /** Due time passed with nothing run: the automation itself has stopped. */
  late: boolean;
}

export interface SokoBotDailyStats {
  days: number;
  proactive: { usedToday: number; limit: number; paused: boolean };
  checks: {
    lastSelfStartedAt: string | null;
    items: SokoBotAutomationCheck[];
  };
  totals: SokoBotDayStats;
  daily: (SokoBotDayStats & { date: string })[];
}

export interface SokoBotDayStats {
  /** Turns the owner started from chat. */
  messages: number;
  /** Turns the bot started on its own: schedules and coworker events. */
  background: number;
  /** Coworker Tasks it created. */
  tasks: number;
  /** Marketplace Agents it hired. */
  jobs: number;
  /** Tool calls it made across all turns. */
  toolCalls: number;
}

function emptyDay(): SokoBotDayStats {
  return { messages: 0, background: 0, tasks: 0, jobs: 0, toolCalls: 0 };
}

/** What one bot did per day over the last 30 days, oldest first. */
export async function getSokoBotDailyStats(input: {
  userId: string;
  workspaceId: string;
  selector?: SokoBotSelector;
}): Promise<SokoBotDailyStats | null> {
  const bot = await memberSokoBot(
    input.userId,
    input.workspaceId,
    input.selector ?? ME_SOKO_BOT,
  );
  if (!bot) return null;
  const now = (await databaseNow()).getTime();
  const since = new Date(now - DAYS * DAY_MS);
  since.setUTCHours(0, 0, 0, 0);
  const [turns, delegations, toolCalls] = await Promise.all([
    prisma.sokoBotTurn.findMany({
      where: { sokoBotId: bot.id, createdAt: { gte: since } },
      select: { createdAt: true, source: true },
    }),
    prisma.sokoBotDelegation.findMany({
      where: {
        turn: { sokoBotId: bot.id },
        createdAt: { gte: since },
        action: { in: ["create_task", "hire_agent"] },
      },
      select: { createdAt: true, kind: true },
    }),
    prisma.sokoBotToolCall.findMany({
      where: {
        turn: { sokoBotId: bot.id },
        createdAt: { gte: since },
        // Sokosumi tools only; the sandbox's web and shell reads are recorded
        // as tool calls too, but are not what this counts.
        capability: { notIn: [...SOKO_BOT_SANDBOX_CAPABILITIES] },
      },
      select: { createdAt: true },
    }),
  ]);

  const byDay = new Map<string, SokoBotDayStats>();
  const day = (at: Date) => {
    const key = at.toISOString().slice(0, 10);
    const row = byDay.get(key) ?? emptyDay();
    byDay.set(key, row);
    return row;
  };
  for (const turn of turns) {
    if (turn.source === "CHAT") day(turn.createdAt).messages += 1;
    else if (turn.source !== "ADMIN_RETRY") day(turn.createdAt).background += 1;
  }
  for (const delegation of delegations) {
    if (delegation.kind === "TASK") day(delegation.createdAt).tasks += 1;
    else day(delegation.createdAt).jobs += 1;
  }
  for (const call of toolCalls) day(call.createdAt).toolCalls += 1;

  const totals = emptyDay();
  const daily: SokoBotDailyStats["daily"] = [];
  for (let i = DAYS - 1; i >= 0; i -= 1) {
    const date = new Date(now - i * DAY_MS).toISOString().slice(0, 10);
    const row = byDay.get(date) ?? emptyDay();
    daily.push({ date, ...row });
    for (const key of Object.keys(totals) as (keyof SokoBotDayStats)[]) {
      totals[key] += row[key];
    }
  }
  const gate = await proactiveGate(bot.id);
  const paused = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: bot.id },
    select: { proactivePaused: true },
  });
  return {
    days: DAYS,
    proactive: {
      usedToday: gate.usedToday,
      limit: gate.limit,
      paused: paused.proactivePaused || gate.reason === "global-pause",
    },
    checks: await sokoBotAutomationChecks(bot.id),
    totals,
    daily,
  };
}

/**
 * A check is late when its due time passed and nothing ran. That is the only
 * signal an owner has that the automation itself stopped — on an environment
 * without crons, every check reads late rather than silently doing nothing.
 */
const CHECK_GRACE_MS = 10 * 60 * 1_000;

export async function sokoBotAutomationChecks(
  sokoBotId: string,
): Promise<SokoBotDailyStats["checks"]> {
  const now = (await databaseNow()).getTime();
  // Schedules are Mainnet's: the automation checks read Mainnet's schedule tables.
  const scope = createNetworkScope("mainnet");
  const [schedules, integrations, lastSelfStarted] = await Promise.all([
    (
      sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb
    ).sokoBotSchedule.findMany({
      where: { sokoBotId, enabled: true },
      orderBy: { nextRunAt: "asc" },
      select: {
        id: true,
        name: true,
        systemKey: true,
        lastRunAt: true,
        nextRunAt: true,
      },
    }),
    prisma.sokoBotIntegration.findMany({
      where: { sokoBotId, status: "ACTIVE" },
      select: { provider: true, name: true, cursor: true, lastIngestAt: true },
    }),
    prisma.sokoBotTurn.findFirst({
      where: { sokoBotId, source: { in: ["SCHEDULE", "EVENT", "INGEST"] } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  const items: SokoBotAutomationCheck[] = schedules.map((schedule) => ({
    id: `schedule:${schedule.id}`,
    key: schedule.systemKey ?? "schedule",
    name: schedule.name,
    lastRunAt: schedule.lastRunAt?.toISOString() ?? null,
    nextRunAt: schedule.nextRunAt.toISOString(),
    late: schedule.nextRunAt.getTime() < now - CHECK_GRACE_MS,
  }));

  // The owner knows "Google Calendar", not the toolkit id.
  const appName = (integration: (typeof integrations)[number]) =>
    integration.name ??
    getSokoBotIntegrationProvider(integration.provider)?.name ??
    integration.provider;
  // Apps read A to Z, like the owner scans for one.
  const apps = [...integrations].sort((a, b) =>
    appName(a).localeCompare(appName(b)),
  );
  for (const integration of apps) {
    const cursor =
      integration.cursor && typeof integration.cursor === "object"
        ? (integration.cursor as Record<string, unknown>)
        : {};
    const lastRunAt =
      integration.lastIngestAt?.toISOString() ??
      (typeof cursor.lastIngestAt === "string" ? cursor.lastIngestAt : null);
    const isMail = isSokoBotEmailProvider(integration.provider);
    items.push({
      // A bot connects each provider once.
      id: `integration:${integration.provider}`,
      key: isMail ? "mail" : "calendar",
      name: appName(integration),
      lastRunAt,
      nextRunAt: null,
      // Mail is pulled hourly by the ingest cron. A calendar is read by the
      // stand-up and meeting prep, so only days without a read mean trouble.
      late: lastRunAt
        ? new Date(lastRunAt).getTime() <
          now - (isMail ? 2 : 72) * 60 * 60 * 1_000
        : false,
    });
  }

  return {
    lastSelfStartedAt: lastSelfStarted?.createdAt.toISOString() ?? null,
    items,
  };
}
