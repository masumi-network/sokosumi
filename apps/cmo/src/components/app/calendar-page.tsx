"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { Film, Megaphone } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type ReactNode } from "react";
import { AGENT_NAME } from "../../lib/agent";
import {
  channelLabel,
  formatDay,
  isSocialProvider,
  waitsForNetwork,
} from "../../lib/calendar";
import {
  type CmoCommercial,
  COMMERCIAL_FILTER_KEY,
  commercialCalendarId,
  type ScheduleCommercialAction,
} from "../../lib/commercials";
import { generatesOnDate } from "../../lib/parked";
import { isAd, monthAdCount } from "../../lib/strategy";
import { AlexaInTheLoopNote } from "../alexa-badge";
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
import { AD_FILTER, useCalendarModel } from "./use-calendar-model";

type Strategy = NonNullable<CmoOverview["strategy"]>;

type Entry = Strategy["calendar"][number];

export { PieceState };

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
  const model = useCalendarModel({
    overview,
    loadCommercial,
    onGenerateEntry,
    onConnect,
    onConnectChannel,
    initialOpenId,
    now,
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

  if (model.empty) {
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

  const {
    channel,
    setChannel,
    pillar,
    setPillar,
    showParked,
    setShowParked,
    expandedParkedWeeks,
    toggleParkedWeek,
    openId,
    setOpenId,
    horizonDays,
    connected,
    today,
    stoppedState,
    parkedChannels,
    unconnectedTotal,
    visible,
    channels,
    commercials,
    forChannelCounts,
    commercialsForChannelCount,
    shown,
    shownCommercials,
    weeks,
    thisWeek,
    mediaFor,
    hasMissingVisual,
    made,
    isParked,
    isUpcoming,
    firstUpcomingWeekIndex,
    waits,
    statusParts,
    needsApprovalCount,
    showConnectButton,
    totalPillarCount,
    pillarRows,
    openCommercial,
    openable,
    index,
    open,
    openParked,
    openUpcoming,
    startGenerateNow,
    startConnect,
  } = model;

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
            {statusParts.length > 0 ? (
              <AlexaInTheLoopNote
                reviewed={
                  Object.keys(overview.humanApprovals ?? {}).length > 0 ||
                  Object.keys(overview.humanReviewRequests ?? {}).length > 0
                }
              />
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
