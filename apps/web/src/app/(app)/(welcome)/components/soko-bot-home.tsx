import type {
  SokoBotStatus,
  TaskActivitySummary,
  TaskListItem,
} from "@sokosumi/core-client";
import { avatarStateOf } from "@sokosumi/soko-bot";
import { CalendarClock, MessageCircle } from "lucide-react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { getTaskStatusMarker } from "@/app/tasks/components/task-status-badge";
import { ShortTimeAgo } from "@/components/short-time-ago";
import { BotFace, botFaceSeed } from "@/components/soko-bot/bot-face";
import { getToneStyle, StatusMarker } from "@/components/ui/status-marker";
import { SOKO_BOT_ROUTE } from "@/lib/soko-bot/constants";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";
import { SokoBotHomeComposer } from "./soko-bot-home-composer.client";
import type {
  SokoBotHomeChat,
  SokoBotHomeSchedule,
  SokoBotHomeTask,
} from "./soko-bot-home-data";
import { SokoBotHomeStatsError } from "./soko-bot-home-stats-error.client";

export interface SokoBotHomeBot {
  id: string;
  name: string | null;
  avatarSeed: string | null;
  avatarImageUrl: string | null;
  avatarCode?: string | null;
  status?: SokoBotStatus;
}

interface SokoBotHomeProps {
  bot: SokoBotHomeBot;
  ownerId: string;
  roomId: string | null;
  /** First name for the greeting; none when the account has no name. */
  userName: string | null;
  /** The day's numbers; null when they could not be read. */
  summary: TaskActivitySummary | null;
  /** The summary counts the whole workspace's Tasks, not the reader's. */
  inOrganization?: boolean;
  /** Every request in Needs you, from any workspace and about Tasks, Jobs,
   * grants or access; null when it could not be read. */
  needsYouCount?: number | null;
  /** The reader's Tasks due today or overdue, first; nothing when none are. */
  myDay?: ReactNode;
  /** Bring a file: drop one and see what Sokosumi can do with it. */
  fileDrop?: ReactNode;
  /** {@link SokoBotHomeFeed}, below My day. It streams in after the
   * greeting and composer paint. */
  feed?: ReactNode;
}

interface SokoBotHomeFeedProps {
  bot: Pick<SokoBotHomeBot, "name">;
  /** The day's numbers; null when they could not be read. */
  summary: TaskActivitySummary | null;
  /** Tasks the team moved in the last 24 hours, newest first. */
  teamTasks: SokoBotHomeTask[];
  /** Important chat messages the reader has not read, last 24 hours. */
  chats?: SokoBotHomeChat[];
  /** Schedules the bot got in the last 24 hours, its built-in ones aside. */
  schedules?: SokoBotHomeSchedule[];
  /**
   * The time the page read inside its prefetch cache. A clock read here,
   * outside that cache, would cut a link prefetch of Home short.
   */
  now: Date;
  /** What waits on the reader, above the team's day; one line when nothing
   * does. */
  needsYou?: ReactNode;
}

/**
 * `/` for a user with a personal Soko Bot, laid out as an entry page: the bot
 * and a greeting over a centered composer, a few things to ask, and a quiet
 * list of what the team moved in the last day, with the important chat
 * messages the reader has not read among it. What needs the reader sits
 * above that list, in the same quiet style. The conversation itself lives
 * in the bot's Direct, which every send opens.
 */
export async function SokoBotHome({
  bot,
  ownerId,
  roomId,
  userName,
  summary,
  inOrganization = false,
  needsYouCount = null,
  myDay,
  fileDrop,
  feed,
}: SokoBotHomeProps) {
  const [t, tStats] = await Promise.all([
    getTranslations("App.Chat.Landing.SokoBotHome"),
    getTranslations("App.Chat.Landing.stats"),
  ]);
  const botName = bot.name?.trim() || t("defaultName");
  const awaitingInput = summary?.awaitingInput ?? 0;
  const pillClassName =
    "bg-muted text-foreground hover:bg-quinary focus-visible:ring-ring inline-flex h-8 items-center gap-2 rounded-full px-3 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2";

  const suggestions = [
    t("suggestions.catchUp"),
    t("suggestions.teamWins"),
    t("suggestions.planTomorrow"),
  ];

  return (
    <SokoBotHomeComposer
      sokoBotId={bot.id}
      botName={botName}
      roomId={roomId}
      suggestions={suggestions}
      header={
        <div className="flex flex-col items-center gap-5 text-center">
          <BotFace
            imageUrl={bot.avatarImageUrl}
            seed={botFaceSeed(bot, ownerId)}
            avatarCode={bot.avatarCode}
            avatarState={avatarStateOf({ status: bot.status })}
            avatarSize={56}
            className="border-background size-14 rounded-full border-4 shadow-md"
          />
          <h1 className="text-foreground text-3xl font-light tracking-tight text-balance md:text-4xl">
            {userName ? t("headingWithName", { name: userName }) : t("heading")}
          </h1>
        </div>
      }
      attention={
        <>
          {awaitingInput > 0 ? (
            <Link
              // The count is the board's Input required column; land on it,
              // on the board even where the list is the saved or phone default.
              // The default scope names a view, so a saved one does not hide the count.
              href="/tasks?view=board&scope=workspace#input-required"
              className={pillClassName}
            >
              <span
                aria-hidden
                className="bg-foreground size-1.5 rounded-full"
              />
              {/* In an org the count is the team's, so it does not say
                  "your". */}
              {inOrganization
                ? tStats("awaitingTeam", { count: awaitingInput })
                : tStats("awaiting", { count: awaitingInput })}
            </Link>
          ) : null}
          {/* Needs you's own number beside the team's: its asks are not a
              share of those Tasks (Jobs, grants, other workspaces). */}
          {inOrganization && needsYouCount ? (
            <a href="#soko-bot-home-needs-you" className={pillClassName}>
              {tStats("needsYou", { count: needsYouCount })}
            </a>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-10">
        {myDay}
        {fileDrop}
        {feed}
      </div>
    </SokoBotHomeComposer>
  );
}

/**
 * The Soko Bot home below the composer: what needs the reader, then a quiet
 * list of what the team moved in the last day, with the important chat
 * messages the reader has not read among it.
 */
export async function SokoBotHomeFeed({
  bot,
  summary,
  teamTasks,
  chats = [],
  schedules = [],
  needsYou,
  now,
}: SokoBotHomeFeedProps) {
  const [t, tStats, tStatus, format] = await Promise.all([
    getTranslations("App.Chat.Landing.SokoBotHome"),
    getTranslations("App.Chat.Landing.stats"),
    getTranslations("App.Tasks.Filters.statusOptions"),
    getFormatter(),
  ]);
  const botName = bot.name?.trim() || t("defaultName");
  const stats = summary
    ? [
        summary.completed > 0
          ? tStats("completed", { count: summary.completed })
          : null,
        summary.workedMinutes >= 60
          ? tStats("workedHours", {
              hours: Math.round(summary.workedMinutes / 60),
            })
          : summary.workedMinutes > 0
            ? tStats("worked", { minutes: summary.workedMinutes })
            : null,
        summary.createdByOtherHumans > 0
          ? tStats("byTeammates", { count: summary.createdByOtherHumans })
          : null,
      ].filter((stat): stat is string => stat !== null)
    : [];
  // One list, newest first: a chat sits among the Tasks by its last
  // activity, a new schedule by when it was set up.
  const rows = [
    ...teamTasks.map((task) => ({
      kind: "task" as const,
      at: task.updatedAt,
      task,
    })),
    ...chats.map((chat) => ({ kind: "chat" as const, at: chat.at, chat })),
    ...schedules.map((schedule) => ({
      kind: "schedule" as const,
      at: schedule.createdAt,
      schedule,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const timeOf = (at: Date) => (
    <time
      dateTime={at.toISOString()}
      title={format.dateTime(at, "dateTimeMedium")}
      className="text-muted-foreground shrink-0 text-end text-sm whitespace-nowrap tabular-nums"
    >
      {/* The sidebar's short form, on its clock: "Active 2m ago" beside
          "2m ago", both moving. */}
      <ShortTimeAgo at={at} now={now} />
    </time>
  );

  return (
    <>
      <div id="soko-bot-home-needs-you" className="scroll-mt-4">
        {needsYou}
      </div>
      <section aria-labelledby="soko-bot-home-day">
        <h2
          id="soko-bot-home-day"
          className="text-foreground px-3 pb-2 text-sm font-medium"
        >
          {tStats("recent")}
          {stats.length > 0 ? (
            <span className="text-muted-foreground font-normal">
              {" "}
              · {stats.join(" · ")}
            </span>
          ) : null}
        </h2>
        {summary ? null : <SokoBotHomeStatsError />}
        {rows.length > 0 ? (
          <ul className="flex flex-col">
            {rows.map((row) =>
              row.kind === "schedule" ? (
                <HomeRow
                  key={`schedule:${row.schedule.id}`}
                  href={`${SOKO_BOT_ROUTE}?schedule=${encodeURIComponent(row.schedule.id)}`}
                  icon={
                    <CalendarClock
                      aria-hidden
                      className="text-muted-foreground size-4 shrink-0"
                    />
                  }
                  title={row.schedule.name}
                  meta={t("newSchedule", { name: botName })}
                  time={timeOf(row.at)}
                  open={t("open")}
                />
              ) : row.kind === "chat" ? (
                <HomeRow
                  key={`chat:${row.chat.roomId}`}
                  href={chatRoomMessageHref(
                    row.chat.roomId,
                    row.chat.messageId,
                  )}
                  icon={
                    <MessageCircle
                      aria-hidden
                      className="text-muted-foreground size-4 shrink-0"
                    />
                  }
                  title={row.chat.title}
                  meta={row.chat.from}
                  time={timeOf(row.at)}
                  open={t("open")}
                />
              ) : (
                <HomeRow
                  key={row.task.id}
                  href={`/tasks/${encodeURIComponent(row.task.id)}`}
                  icon={
                    <TaskStatusIcon
                      status={row.task.status}
                      label={tStatus(row.task.status)}
                    />
                  }
                  title={row.task.name}
                  meta={row.task.who}
                  time={timeOf(row.at)}
                  open={t("open")}
                />
              ),
            )}
          </ul>
        ) : (
          <p className="text-muted-foreground px-3 py-2 text-sm">
            {t("quietDay", { name: botName })}
          </p>
        )}
      </section>
    </>
  );
}

/**
 * One row of the day, whatever it is: what happened on its first line, who
 * and when under it, and Open at the end, so every row reads and opens the
 * same way. The first line wraps to two on a phone and cuts at one from
 * `sm`; who truncates alone and the time keeps its width, so a long name
 * cannot push the time out of view.
 */
function HomeRow({
  href,
  icon,
  title,
  meta,
  time,
  open,
}: {
  href: string;
  icon: ReactNode;
  title: string;
  meta: string | null;
  time: ReactNode;
  open: string;
}) {
  return (
    <li>
      <Link
        href={href}
        className="hover:bg-accent focus-visible:ring-ring flex min-w-0 items-center gap-3 rounded-md px-3 py-2 outline-none transition-colors focus-visible:ring-2"
      >
        {icon}
        <span className="min-w-0 flex-1 text-sm">
          <span className="text-foreground line-clamp-2 break-words sm:line-clamp-1">
            {title}
          </span>
          <span className="text-muted-foreground flex min-w-0 items-center gap-1">
            {meta ? <span className="min-w-0 truncate">{meta}</span> : null}
            <span className="flex shrink-0 items-center gap-1">
              {meta ? <span aria-hidden>·</span> : null}
              {time}
            </span>
          </span>
        </span>
        <span className="text-foreground shrink-0 text-sm font-medium">
          {open}
        </span>
      </Link>
    </li>
  );
}

/**
 * A Task's status as its bare marker, in the colour it takes on the page.
 * The chip's colour cannot be stripped instead: a failed Task's glyph is
 * white on a red chip, so without the chip it vanished.
 */
function TaskStatusIcon({
  status,
  label,
}: {
  status: TaskListItem["status"];
  label: string;
}) {
  const spec = getTaskStatusMarker(status);
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex">
      <StatusMarker spec={spec} tone={getToneStyle(spec.tone).onSurface} />
    </span>
  );
}
