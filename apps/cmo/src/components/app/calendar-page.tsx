"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { Film, Megaphone } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { useScrollIntoViewWhen } from "../../hooks/effects/use-scroll-into-view-when";
import { isGeneratedAd } from "../../lib/ads";
import { AGENT_NAME } from "../../lib/agent";
import {
  channelLabel,
  connectedNetworks,
  formatDay,
  isSocialProvider,
  pieceMade,
  planWeeks,
  waitsForNetwork,
} from "../../lib/calendar";
import {
  type CmoCommercial,
  COMMERCIAL_FILTER_KEY,
  commercialCalendarId,
  commercialMatchesPillar,
  parseCommercialCalendarId,
  type ScheduleCommercialAction,
  weeksWithCommercials,
} from "../../lib/commercials";
import {
  dismissedChannelSet,
  generatesOnDate,
  isDismissedIdea,
  parkedByChannel,
  parkedEntryIds,
  rollingHorizonDays,
  upcomingEntryIds,
} from "../../lib/parked";
import {
  liveMonthGeneration,
  monthGivenUp,
  planningLine,
} from "../../lib/production";
import { isAd, monthAdCount } from "../../lib/strategy";
import { dayIn, monthMade, waitingLine } from "../../lib/today";
import { ChannelIcon } from "../channel-icon";
import { EntrySheet } from "../entry-sheet";
import { StatusDisc } from "../status";
import {
  editable,
  fileEditable,
  PieceCard,
  PieceInMaking,
  PiecePlaceholder,
  PieceState,
  PieceUpcoming,
  visualRegenerable,
} from "./calendar-piece";
import { CommercialCard } from "./commercial-card";
import { CommercialSheet } from "./commercial-sheet";
import { type DraftActions, DraftPost } from "./draft-post";
import { FirstCommentAlert, type RetryComment } from "./first-comment-alert";

type Strategy = NonNullable<CmoOverview["strategy"]>;
const AD_FILTER = "all-ads";

type Entry = Strategy["calendar"][number];

export { PieceState };

function samePillar(named: string | undefined, pillar: string): boolean {
  return named?.trim().toLowerCase() === pillar.trim().toLowerCase();
}

/**
 * Whether a calendar entry belongs to an unconnected social channel: either
 * parked without credits spent yet, or already generated/scheduled on a social
 * network that is not currently connected. Published history stays visible.
 */
function isUnconnectedEntry(
  entry: Entry,
  parked: ReadonlySet<string>,
  connected: readonly string[],
): boolean {
  if (parked.has(entry.id) || waitsForNetwork(entry, connected) !== null) {
    return true;
  }
  const key = entry.channel.toLowerCase();
  return (
    entry.status !== "published" &&
    isSocialProvider(key) &&
    !connected.includes(key)
  );
}

/**
 * The month piece by piece: every post, article, ad and email Cuso makes,
 * as cards by week. A made piece opens in full and the sheet steps to the
 * next made one; a piece still being made shows only that it is coming.
 */
export function CalendarPage({
  overview,
  drafts,
  onAsk,
  onOpenChat,
  loadText,
  onEditPieceText,
  onRegenerateVisual,
  onGenerateEntry,
  onRetryComment,
  pieceExtra,
  onConnect,
  onConnectChannel,
  onSetChannelMode,
  loadCommercial,
  onRetryCommercial,
  onScheduleCommercial,
  initialOpenId = null,
  now,
}: {
  overview: CmoOverview;
  /** Approve, decline or rewrite a post that waits for the owner. */
  drafts: DraftActions;
  /** Opens Channels, where a network a post waits for is connected. */
  onConnect?: () => void;
  /** Starts OAuth directly for one unconnected channel, returning an error if any. */
  onConnectChannel?: (channel: string) => Promise<string | null>;
  /** Updates an unconnected channel's production mode (manual, dismissed, or parked). */
  onSetChannelMode?: (
    channel: string,
    mode: "manual" | "dismissed" | "parked",
  ) => Promise<string | null>;
  loadCommercial?: (jobId: string) => Promise<CmoCommercial | null>;
  onRetryCommercial?: (commercial: CmoCommercial) => Promise<string | null>;
  /** Schedules a completed weekly commercial video onto connected channels. */
  onScheduleCommercial?: ScheduleCommercialAction;
  onAsk: (text: string) => Promise<void>;
  /** Opens the full Chat view after sending a quick-chat message from a post modal. */
  onOpenChat?: () => void;
  /** The words of a piece kept in the owner's Files. */
  loadText?: (entryId: string) => Promise<string | null>;
  /** Saves edited words for a non-social piece kept in Files. */
  onEditPieceText?: (entryId: string, text: string) => Promise<string | null>;
  /** Queues a fresh picture or video for an unsent piece. */
  onRegenerateVisual?: (
    entryId: string,
    feedback?: string,
  ) => Promise<string | null>;
  /** Pulls a planned Day 8+ piece ahead of the rolling 7-day window. */
  onGenerateEntry?: (entryId: string) => Promise<string | null>;
  onRetryComment?: RetryComment;
  /** What the owner can do with a piece beyond reading it (launch an ad). */
  pieceExtra?: (entry: Entry) => ReactNode;
  /** The post to open first, picked on Today. */
  initialOpenId?: string | null;
  /** Pins the clock (previews, tests). */
  now?: Date;
}) {
  // The month being made; a change waiting for approval does not empty it.
  const strategy = overview.approvedStrategy ?? overview.strategy;
  useScrollIntoViewWhen(
    () => document.getElementById("waiting-" + initialOpenId),
    !!initialOpenId?.startsWith("draft-"),
    { block: "center" },
  );
  const [channel, setChannel] = useState<string | null>(null);
  const [pillar, setPillar] = useState<string | null>(null);
  const [showParked, setShowParked] = useState(true);
  const [expandedParkedWeeks, setExpandedParkedWeeks] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const toggleParkedWeek = (weekKey: string) => {
    setExpandedParkedWeeks((prev) => {
      const next = new Set(prev);
      if (next.has(weekKey)) next.delete(weekKey);
      else next.add(weekKey);
      return next;
    });
  };
  const [openId, setOpenId] = useState<string | null>(initialOpenId);
  const [queuedIds, setQueuedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // What the plan bought does not make waits for a bigger plan, off the month.
  const beyond = useMemo(
    () => new Set(overview.production.beyondPlan),
    [overview.production.beyondPlan],
  );
  const withoutPicture = useMemo(
    () => new Set(overview.production.withoutPicture),
    [overview.production.withoutPicture],
  );
  const parked = useMemo(() => parkedEntryIds(overview), [overview]);
  const upcoming = useMemo(() => upcomingEntryIds(overview), [overview]);
  const horizonDays = rollingHorizonDays(overview);
  const dismissed = useMemo(() => dismissedChannelSet(overview), [overview]);
  const connected = useMemo(
    () => connectedNetworks(overview.channels),
    [overview.channels],
  );
  const today = dayIn(overview.timeZone, now);
  // A stopped month writes nothing more: a piece with no words yet says so. A
  // written piece can still be getting its picture, so it stays "Being made".
  const stoppedState =
    overview.production.state !== "stuck"
      ? "Being made"
      : monthGivenUp(overview.production)
        ? "Couldn't be created"
        : "Not created yet";
  const live = useMemo(
    () =>
      (strategy?.calendar ?? [])
        .filter(
          (entry) =>
            entry.status !== "skipped" &&
            !beyond.has(entry.id) &&
            !isDismissedIdea(entry, dismissed, connected),
        )
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            (a.time ?? "").localeCompare(b.time ?? ""),
        ),
    [strategy, beyond, dismissed, connected],
  );
  const parkedChannels = useMemo(() => parkedByChannel(overview), [overview]);
  const parkedTotal = parkedChannels.reduce((sum, item) => sum + item.count, 0);
  const unconnectedTotal = useMemo(
    () =>
      live.filter((entry) => isUnconnectedEntry(entry, parked, connected))
        .length,
    [live, parked, connected],
  );
  const visible = useMemo(
    () =>
      showParked
        ? live
        : live.filter((entry) => !isUnconnectedEntry(entry, parked, connected)),
    [live, parked, connected, showParked],
  );
  const channels = useMemo(
    () => [...new Set(visible.map((entry) => entry.channel))],
    [visible],
  );
  const openCommercialJobId = strategy?.calendar.some(
    (entry) => entry.id === openId,
  )
    ? null
    : parseCommercialCalendarId(openId);
  const missingId =
    openCommercialJobId &&
    !overview.commercials?.some((item) => item.id === openCommercialJobId)
      ? openCommercialJobId
      : null;
  const loadFocused = useCallback(
    () =>
      missingId && loadCommercial
        ? loadCommercial(missingId)
        : Promise.resolve(null),
    [missingId, loadCommercial],
  );
  const { value: loaded } = useLoaded(
    missingId && loadCommercial ? loadFocused : null,
    {
      resetKey: overview.calendarRevision,
    },
  );
  const focused = loaded?.id === missingId ? loaded : null;
  const commercials = useMemo(
    () =>
      focused
        ? [...(overview.commercials ?? []), focused]
        : (overview.commercials ?? []),
    [overview.commercials, focused],
  );
  const forChannelCounts = useMemo(
    () =>
      pillar
        ? visible.filter((entry) => samePillar(entry.pillar, pillar))
        : visible,
    [visible, pillar],
  );
  const forPillarCounts = useMemo(
    () =>
      channel === COMMERCIAL_FILTER_KEY
        ? []
        : channel
          ? visible.filter((entry) =>
              channel === AD_FILTER ? isAd(entry) : entry.channel === channel,
            )
          : visible,
    [visible, channel],
  );
  const commercialsForChannelCount = useMemo(
    () =>
      pillar
        ? commercials.filter((item) => commercialMatchesPillar(item, pillar))
        : commercials,
    [commercials, pillar],
  );
  const commercialsForPillarCounts = useMemo(
    () =>
      channel === null || channel === COMMERCIAL_FILTER_KEY ? commercials : [],
    [commercials, channel],
  );
  const shown = pillar
    ? forPillarCounts.filter((entry) => samePillar(entry.pillar, pillar))
    : forPillarCounts;
  const shownCommercials =
    channel === null || channel === COMMERCIAL_FILTER_KEY
      ? commercialsForChannelCount
      : [];
  const pillars = strategy?.pillars ?? [];
  const weeks = useMemo(
    () => weeksWithCommercials(planWeeks(visible), commercials),
    [visible, commercials],
  );
  const thisWeek = useRef<HTMLElement>(null);
  // The month opens on this week, not on weeks already gone out.
  useScrollIntoViewWhen(thisWeek, !initialOpenId?.startsWith("draft-"), {
    block: "start",
  });

  // Posts Cuso made on request, outside the month: they go out only once
  // the owner says so, so they lead the page.
  const waiting =
    overview.drafts.length > 0 ? (
      <section className="cal-week" aria-labelledby="cal-waiting">
        <h2 className="cal-week-head" id="cal-waiting">
          {overview.viewerCanApprove
            ? "Waiting for you"
            : "Waiting for approval"}
          <span className="note num">
            {overview.drafts.length === 1
              ? "1 post"
              : `${overview.drafts.length} posts`}
          </span>
        </h2>
        <div className="cal-waiting">
          {overview.drafts.map((draft) => (
            <div key={draft.id} id={"waiting-draft-" + draft.id}>
              <DraftPost
                compact
                draft={draft}
                actions={drafts}
                canApprove={overview.viewerCanApprove}
                timeZone={overview.timeZone}
              />
            </div>
          ))}
        </div>
      </section>
    ) : null;

  if (!strategy && commercials.length === 0) {
    return (
      <div className="cal">
        {waiting}
        <div className="empty">
          <span className="shape" aria-hidden="true" />
          <span>{AGENT_NAME} is still writing the strategy.</span>
        </div>
      </div>
    );
  }

  const mediaFor = (entry: Entry) =>
    overview.media.find((item) => item.entryId === entry.id);
  const hasMissingVisual = (entry: Entry) =>
    entry.status === "draft" &&
    withoutPicture.has(entry.id) &&
    !mediaFor(entry);
  const made = (entry: Entry) =>
    isGeneratedAd(entry) ||
    pieceMade(entry, Boolean(mediaFor(entry))) ||
    hasMissingVisual(entry);
  const isParked = (entry: Entry) => parked.has(entry.id) && !made(entry);
  const isUpcoming = (entry: Entry) =>
    upcoming.has(entry.id) &&
    !made(entry) &&
    !isParked(entry) &&
    !queuedIds.has(entry.id);
  const upcomingTotal = live.filter(isUpcoming).length;
  const firstUpcomingWeekIndex = weeks.findIndex((week) =>
    shown.some((entry) => week.days.includes(entry.date) && isUpcoming(entry)),
  );
  const publishing = overview.production.publishing;
  const waits = publishing ? null : waitingLine(overview);
  const liveProgress = liveMonthGeneration(overview);
  const planning = planningLine(overview.production);
  // Posts only, the count Today and the chat say; ads are counted apart.
  const { ready, total } = monthMade(overview);
  const ads = monthAdCount(live);
  const statusParts = publishing
    ? [
        `${publishing.scheduled} scheduled`,
        ...(publishing.written > 0 || publishing.paused > 0
          ? [`${publishing.written} written`, `${publishing.paused} paused`]
          : []),
        ...(upcomingTotal > 0 ? [`${upcomingTotal} planned`] : []),
        ...(overview.production.state === "running" && ready < total
          ? [`${ready} ready · ${total - ready} ${stoppedState.toLowerCase()}`]
          : []),
        ...(ads > 0 ? [ads === 1 ? "1 ad" : `${ads} ads`] : []),
        ...(beyond.size > 0
          ? [`${beyond.size} more with a bigger plan, in Settings`]
          : []),
      ]
    : [
        ...(planning
          ? liveProgress
            ? []
            : [planning]
          : [
              `${ready} ready${ready < total ? ` · ${total - ready} ${stoppedState.toLowerCase()}` : ""}`,
            ]),
        ...(upcomingTotal > 0 ? [`${upcomingTotal} planned`] : []),
        ...(parkedTotal > 0 ? [`${parkedTotal} paused`] : []),
        ...(ads > 0 ? [ads === 1 ? "1 ad" : `${ads} ads`] : []),
        ...(beyond.size > 0
          ? [`${beyond.size} more with a bigger plan, in Settings`]
          : []),
      ];
  const needsApprovalCount = publishing?.needsApproval ?? 0;
  const showConnectButton = Boolean(
    onConnect &&
      (waits ||
        unconnectedTotal > 0 ||
        (publishing && (publishing.written > 0 || publishing.paused > 0))),
  );
  const pillarStats = pillars.map(({ name }, idx) => {
    const count =
      forPillarCounts.filter((entry) => samePillar(entry.pillar, name)).length +
      commercialsForPillarCounts.filter((item) =>
        commercialMatchesPillar(item, name),
      ).length;
    return { name, count, tone: idx % 6 };
  });
  const totalPillarCount = pillarStats.reduce(
    (sum, item) => sum + item.count,
    0,
  );
  // Largest-remainder rounding so non-empty pillar shares always sum to 100%.
  const pillarRows = (() => {
    if (totalPillarCount <= 0) {
      return pillarStats.map((item) => ({ ...item, pct: 0 }));
    }
    const raw = pillarStats.map((item, idx) => {
      const scaled = item.count * 100;
      const floor = Math.floor(scaled / totalPillarCount);
      return { item, idx, floor, remainder: scaled % totalPillarCount };
    });
    let remaining = 100 - raw.reduce((sum, r) => sum + r.floor, 0);
    const byRemainder = [...raw].sort(
      (a, b) => b.remainder - a.remainder || a.idx - b.idx,
    );
    const bumps = new Set<number>();
    for (const r of byRemainder) {
      if (remaining <= 0) break;
      if (r.item.count > 0) {
        bumps.add(r.idx);
        remaining -= 1;
      }
    }
    return raw.map((r) => ({
      ...r.item,
      pct: r.floor + (bumps.has(r.idx) ? 1 : 0),
    }));
  })();
  const openCommercial = openCommercialJobId
    ? commercials.find((item) => item.id === openCommercialJobId)
    : undefined;
  const openable = shown.filter(
    (entry) => made(entry) || isParked(entry) || isUpcoming(entry),
  );
  const index = openCommercial
    ? -1
    : openable.findIndex((entry) => entry.id === openId);
  const open = index >= 0 ? openable[index] : undefined;
  const openParked = open ? isParked(open) : false;
  const openUpcoming = open ? isUpcoming(open) : false;

  async function startGenerateNow(entryId: string): Promise<string | null> {
    if (!onGenerateEntry) return null;
    const error = await onGenerateEntry(entryId);
    if (!error) {
      setQueuedIds((prev) => new Set([...prev, entryId]));
    }
    return error;
  }

  async function startConnect(target: string): Promise<string | null> {
    if (onConnectChannel) {
      return onConnectChannel(target);
    }
    onConnect?.();
    return null;
  }

  return (
    <div className="cal">
      {channel === AD_FILTER ? null : waiting}
      <div className="card cal-head">
        {/* Row 1: Slim status bar */}
        <div className="cal-status-bar">
          <div className="cal-status-summary">
            {statusParts.length > 0 ? (
              <p className="note num">
                {statusParts.join(" · ")}
                {overview.timeZone ? ` · ${overview.timeZone}` : ""}
              </p>
            ) : null}
            {needsApprovalCount > 0 ? (
              <p className="note num cal-approval-note">
                <b>{needsApprovalCount} to approve</b> ·{" "}
                {overview.viewerCanApprove
                  ? "You decide whether to publish."
                  : "An owner or admin decides whether to publish."}
              </p>
            ) : null}
            {waits ? (
              <p className="cal-waits note">
                <StatusDisc status="warn" decorative />
                <span>{waits}</span>
              </p>
            ) : null}
          </div>
          {unconnectedTotal > 0 || showConnectButton ? (
            <div className="cal-status-actions">
              {unconnectedTotal > 0 ? (
                <button
                  type="button"
                  className="button button-ghost button-small"
                  onClick={() => {
                    const hiding = showParked;
                    setShowParked((prev) => !prev);
                    if (hiding && channel) {
                      const key = channel.toLowerCase();
                      if (
                        parkedChannels.some((p) => p.channel === key) ||
                        (isSocialProvider(key) && !connected.includes(key))
                      ) {
                        setChannel(null);
                      }
                    }
                  }}
                >
                  {showParked
                    ? "Hide unconnected"
                    : `Show unconnected (${unconnectedTotal})`}
                </button>
              ) : null}
              {showConnectButton && onConnect ? (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={onConnect}
                >
                  Connect channels
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Row 2: Interactive content pillar mix bar + clickable legend */}
        {pillarRows.length > 0 ? (
          <div className="cal-pillars-block">
            {totalPillarCount > 0 ? (
              <div
                className="cal-pillar-bar"
                role="group"
                aria-label="Content pillar mix"
              >
                {pillarRows
                  .filter((item) => item.count > 0)
                  .map((item) => (
                    <button
                      key={item.name}
                      type="button"
                      className="cal-pillar-seg"
                      data-tone={item.tone}
                      data-dim={
                        pillar !== null && pillar !== item.name ? "" : undefined
                      }
                      style={{ flexGrow: item.count }}
                      aria-pressed={pillar === item.name}
                      aria-label={`Filter by ${item.name}: ${item.pct}% (${item.count})`}
                      title={`${item.name} · ${item.pct}% (${item.count})`}
                      onClick={() =>
                        setPillar(pillar === item.name ? null : item.name)
                      }
                    />
                  ))}
              </div>
            ) : null}
            <div
              className="cal-filters cal-pillar-legend"
              role="group"
              aria-label="Pillar"
            >
              <button
                type="button"
                className="cal-filter"
                aria-pressed={pillar === null}
                onClick={() => setPillar(null)}
              >
                All pillars
              </button>
              {pillarRows.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  className="cal-filter"
                  aria-pressed={pillar === item.name}
                  onClick={() =>
                    setPillar(pillar === item.name ? null : item.name)
                  }
                >
                  <span
                    className="cal-pillar-dot"
                    data-tone={item.tone}
                    aria-hidden="true"
                  />
                  <span>{item.name}</span>
                  <span className="cal-pillar-pct num">{item.pct}%</span>
                  <span className="num cal-pillar-count">({item.count})</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* Row 3: Channel filter row */}
        <div className="cal-filters" role="group" aria-label="Network">
          <button
            type="button"
            className="cal-filter"
            aria-pressed={channel === null}
            onClick={() => setChannel(null)}
          >
            All
          </button>
          {channels.map((key) => (
            <button
              key={key}
              type="button"
              className="cal-filter"
              aria-pressed={channel === key}
              onClick={() => setChannel(key)}
            >
              <ChannelIcon channel={key} size={13} />
              {channelLabel(key)}
              <span className="num">
                {
                  forChannelCounts.filter((entry) => entry.channel === key)
                    .length
                }
              </span>
            </button>
          ))}
          {visible.some(isAd) ? (
            <button
              type="button"
              className="cal-filter"
              aria-pressed={channel === AD_FILTER}
              onClick={() => setChannel(AD_FILTER)}
            >
              <Megaphone size={13} aria-hidden="true" />
              Ads
              <span className="num">{monthAdCount(forChannelCounts)}</span>
            </button>
          ) : null}
          {commercials.length > 0 ? (
            <button
              type="button"
              className="cal-filter"
              aria-pressed={channel === COMMERCIAL_FILTER_KEY}
              onClick={() => setChannel(COMMERCIAL_FILTER_KEY)}
            >
              <Film size={13} aria-hidden="true" />
              Commercials
              <span className="num">{commercialsForChannelCount.length}</span>
            </button>
          ) : null}
        </div>
      </div>

      {weeks.map((week, weekIndex) => {
        const days = new Set(week.days);
        const pieces = shown.filter((entry) => days.has(entry.date));
        const weekCommercials = shownCommercials.filter((item) =>
          days.has(item.scheduledDate),
        );
        if (pieces.length === 0 && weekCommercials.length === 0) return null;
        const current = days.has(today);
        const weekItems = [
          ...weekCommercials.map((commercial) => ({
            kind: "commercial" as const,
            date: commercial.scheduledDate,
            sortOrder: 0,
            key: commercialCalendarId(commercial.id),
            commercial,
          })),
          ...pieces.map((entry) => ({
            kind: "entry" as const,
            date: entry.date,
            sortOrder: 1,
            key: entry.id,
            entry,
          })),
        ].sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            a.sortOrder - b.sortOrder ||
            (a.kind === "entry" && b.kind === "entry"
              ? (a.entry.time ?? "").localeCompare(b.entry.time ?? "")
              : 0),
        );
        const mainItems = weekItems.filter(
          (item) =>
            item.kind === "commercial" ||
            made(item.entry) ||
            !isParked(item.entry),
        );
        const parkedItems = weekItems.filter(
          (
            item,
          ): item is Extract<(typeof weekItems)[number], { kind: "entry" }> =>
            item.kind === "entry" && !made(item.entry) && isParked(item.entry),
        );
        return (
          <section
            key={week.start}
            className={current ? "cal-week cal-this-week" : "cal-week"}
            ref={current && weekIndex > 0 ? thisWeek : undefined}
          >
            <h2 className="cal-week-head">
              {current ? <span className="cal-now">This week</span> : null}
              Week {weekIndex + 1}
              <span className="note num">
                {formatDay(week.days[0] ?? week.start, {
                  day: "numeric",
                  month: "short",
                })}
              </span>
            </h2>
            {weekIndex === firstUpcomingWeekIndex ? (
              <p className="note cal-horizon-note">
                Planned ahead · {AGENT_NAME} writes and renders each day&apos;s
                posts {horizonDays} days before they go out so they stay fresh.
              </p>
            ) : null}
            {mainItems.length > 0 ? (
              <ul className="cal-grid">
                {mainItems.map((item) =>
                  item.kind === "commercial" ? (
                    <li key={item.key}>
                      <CommercialCard
                        commercial={item.commercial}
                        open={openId === item.key}
                        onOpen={() => setOpenId(item.key)}
                        today={item.commercial.scheduledDate === today}
                      />
                    </li>
                  ) : (
                    <li key={item.key}>
                      {made(item.entry) ? (
                        <PieceCard
                          overview={overview}
                          entry={item.entry}
                          media={mediaFor(item.entry)}
                          open={item.entry.id === openId}
                          onOpen={() => setOpenId(item.entry.id)}
                          waitsFor={waitsForNetwork(item.entry, connected)}
                          missingVisual={hasMissingVisual(item.entry)}
                          today={item.entry.date === today}
                        />
                      ) : isUpcoming(item.entry) ? (
                        <PieceUpcoming
                          entry={item.entry}
                          generatesOn={generatesOnDate(
                            item.entry.date,
                            horizonDays,
                          )}
                          open={item.entry.id === openId}
                          onOpen={() => setOpenId(item.entry.id)}
                          today={item.entry.date === today}
                        />
                      ) : (
                        <PieceInMaking
                          entry={item.entry}
                          today={item.entry.date === today}
                          state={
                            item.entry.status === "idea"
                              ? stoppedState
                              : "Being made"
                          }
                        />
                      )}
                    </li>
                  ),
                )}
              </ul>
            ) : null}
            {parkedItems.length > 0
              ? (() => {
                  const weekKey = week.start;
                  const stripId = `cal-parked-strip-${weekKey}`;
                  const filteringUnconnectedOnly =
                    channel !== null && mainItems.length === 0;
                  const parkedExpanded =
                    filteringUnconnectedOnly ||
                    expandedParkedWeeks.has(weekKey);
                  const canConnect = Boolean(onConnect || onConnectChannel);
                  const channelCounts = new Map<string, number>();
                  for (const item of parkedItems) {
                    const key = item.entry.channel.toLowerCase();
                    channelCounts.set(key, (channelCounts.get(key) ?? 0) + 1);
                  }
                  const weekChannels = [...channelCounts.entries()].sort(
                    (a, b) => b[1] - a[1],
                  );
                  return (
                    <div className="cal-parked-week">
                      <div className="cal-parked-bar">
                        <span className="note">
                          {parkedItems.length} waiting for connection
                        </span>
                        <div className="cal-parked-pills">
                          {weekChannels.map(([ch, count]) =>
                            canConnect ? (
                              <button
                                key={ch}
                                type="button"
                                className="cal-parked-pill"
                                aria-label={`Connect ${channelLabel(ch)} (${count} waiting)`}
                                onClick={() => {
                                  void startConnect(ch);
                                }}
                              >
                                <ChannelIcon channel={ch} size={14} />
                                <span>{channelLabel(ch)}</span>
                                <span className="note num">{count}</span>
                              </button>
                            ) : (
                              <span key={ch} className="cal-parked-pill">
                                <ChannelIcon channel={ch} size={14} />
                                <span>{channelLabel(ch)}</span>
                                <span className="note num">{count}</span>
                              </span>
                            ),
                          )}
                        </div>
                        {!filteringUnconnectedOnly ? (
                          <button
                            type="button"
                            className="cal-parked-toggle"
                            aria-expanded={parkedExpanded}
                            aria-controls={stripId}
                            onClick={() => toggleParkedWeek(weekKey)}
                          >
                            {parkedExpanded
                              ? "Hide"
                              : `Show ${parkedItems.length}`}
                          </button>
                        ) : null}
                      </div>
                      {parkedExpanded ? (
                        <ul id={stripId} className="cal-parked-strip">
                          {parkedItems.map((item) => (
                            <li key={item.key}>
                              <PiecePlaceholder
                                entry={item.entry}
                                open={item.entry.id === openId}
                                onOpen={() => setOpenId(item.entry.id)}
                                today={item.entry.date === today}
                              />
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  );
                })()
              : null}
          </section>
        );
      })}

      <AnimatePresence>
        {open ? (
          <EntrySheet
            key="sheet"
            entry={open}
            media={mediaFor(open)}
            overview={overview}
            state={
              openParked || openUpcoming ? undefined : (
                <PieceState
                  status={open.status}
                  needsApproval={open.delivery?.status === "NEEDS_APPROVAL"}
                  waitsFor={waitsForNetwork(open, connected)}
                  notSent={open.notSent}
                  missingVisual={hasMissingVisual(open)}
                  why
                />
              )
            }
            parkedActions={
              openParked
                ? {
                    channelCount:
                      parkedChannels.find(
                        (item) => item.channel === open.channel.toLowerCase(),
                      )?.count ?? 1,
                    onConnect: () => startConnect(open.channel),
                    onGenerateManual: onSetChannelMode
                      ? () => onSetChannelMode(open.channel, "manual")
                      : undefined,
                    onTurnOffChannel: onSetChannelMode
                      ? () => onSetChannelMode(open.channel, "dismissed")
                      : undefined,
                  }
                : undefined
            }
            upcomingActions={
              openUpcoming
                ? {
                    generatesOn: generatesOnDate(open.date, horizonDays),
                    horizonDays,
                    onGenerateNow: onGenerateEntry
                      ? () => startGenerateNow(open.id)
                      : undefined,
                  }
                : undefined
            }
            onEdit={
              !openParked &&
              !openUpcoming &&
              editable(open, overview.postRevisions)
                ? (text) =>
                    drafts.edit(
                      open.socialPostId ?? open.id,
                      overview.postRevisions[open.socialPostId ?? open.id] ?? 0,
                      text,
                    )
                : !openParked &&
                    !openUpcoming &&
                    fileEditable(open) &&
                    onEditPieceText
                  ? (text) => onEditPieceText(open.id, text)
                  : undefined
            }
            onApprove={
              !openParked &&
              !openUpcoming &&
              open.delivery?.status === "NEEDS_APPROVAL" &&
              overview.viewerCanApprove &&
              open.channel.toLowerCase() !== "tiktok" &&
              overview.postRevisions[open.socialPostId ?? open.id] !== undefined
                ? () =>
                    drafts.approve(
                      open.socialPostId ?? open.id,
                      overview.postRevisions[open.socialPostId ?? open.id] ?? 0,
                    )
                : undefined
            }
            onRegenerateVisual={
              !openParked &&
              !openUpcoming &&
              onRegenerateVisual &&
              visualRegenerable(open, mediaFor(open))
                ? (feedback) => onRegenerateVisual(open.id, feedback)
                : undefined
            }
            onClose={() => setOpenId(null)}
            onAsk={onAsk}
            onOpenChat={onOpenChat}
            loadText={loadText}
            extra={
              <>
                <FirstCommentAlert
                  key={open.id}
                  entry={open}
                  overview={overview}
                  retry={onRetryComment}
                />
                {pieceExtra?.(open)}
              </>
            }
            position={{ index, total: openable.length }}
            onPrev={
              index > 0
                ? () => setOpenId(openable[index - 1]?.id ?? null)
                : undefined
            }
            onNext={
              index < openable.length - 1
                ? () => setOpenId(openable[index + 1]?.id ?? null)
                : undefined
            }
          />
        ) : openCommercial ? (
          <CommercialSheet
            key={`commercial-sheet-${openCommercial.id}`}
            commercial={openCommercial}
            overview={overview}
            onClose={() =>
              setOpenId((current) =>
                current === commercialCalendarId(openCommercial.id)
                  ? null
                  : current,
              )
            }
            onSchedule={onScheduleCommercial}
            onConnect={onConnect}
            onRetry={overview.viewerCanApprove ? onRetryCommercial : undefined}
            now={now}
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}
