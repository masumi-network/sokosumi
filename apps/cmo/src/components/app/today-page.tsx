"use client";

import type { CmoComments, CmoOverview } from "@sokosumi/core-client";
import { lazyChunk, usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import { X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import dynamic from "next/dynamic";
import { useId, useRef, useState } from "react";
import type {
  LoadCommentsOptions,
  LoadCommentsResult,
} from "../../app/cmo-actions";
import { AGENT_NAME } from "../../lib/agent";
import { channelLabel, formatDay, wholeWords } from "../../lib/calendar";
import { channelTone, formatName } from "../../lib/channels";
import {
  type ParkedChannelSummary,
  parkedByChannel,
  parkedPostsNote,
  rollingHorizonDays,
  upcomingEntryIds,
  upcomingHorizonNote,
} from "../../lib/parked";
import {
  type LiveMonthStage,
  type MonthStatus,
  monthStatus,
  planningLine,
} from "../../lib/production";
import { withScopedTransition } from "../../lib/scoped-transition";
import {
  dayIn,
  greeting,
  mediaEntryIds,
  monthEntries,
  monthGap,
  monthProgress,
  type NeedsYou,
  todayAttention,
  todayLine,
  tomorrowPosts,
  weekOf,
  withMonthGap,
} from "../../lib/today";
import type { View } from "../../lib/views";
import { ChannelIcon } from "../channel-icon";
import { LocalStamp } from "../local-day";
import { MonthStatusLine } from "../month-progress-status";
import { DailyAutopilotCard } from "./daily-autopilot-card";
import type { DraftActions } from "./draft-post";
import { FirstCommentAlert, type RetryComment } from "./first-comment-alert";
import { PublishingStatus } from "./publishing-status";
import { viewIntent } from "./view-chunks";

type Entry = ReturnType<typeof monthEntries>[number];

// The post sheet loads on its own, so Today's chunk stays small; Today warms it.
const entrySheet = lazyChunk(
  dynamic(() => import("../entry-sheet").then((module) => module.EntrySheet), {
    ssr: false,
  }),
  () => import("../entry-sheet").then((module) => module.EntrySheet),
);

interface TodayPageProps {
  approve?: DraftActions["approve"];
  overview: CmoOverview;
  firstName: string;
  onRetryComment?: RetryComment;
  open: (view: View) => void;
  /** Opens one post of the month on the Calendar. */
  openEntry: (entryId: string) => void;
  /** The words of a piece kept in the owner's Files, for the post sheet. */
  loadText?: (entryId: string) => Promise<string | null>;
  /** Paginated handled comments across all connected channels. */
  loadComments?: (options?: LoadCommentsOptions) => Promise<LoadCommentsResult>;
  /** Starts OAuth for a parked channel (or opens Channels). */
  onConnectChannel?: (channel: string) => Promise<string | null>;
  /** Sets how an unconnected channel produces posts (manual, dismissed, parked). */
  onSetChannelMode?: (
    channel: string,
    mode: "manual" | "dismissed" | "parked",
  ) => Promise<string | null>;
  /** Pins the clock (previews, tests). */
  now?: Date;
}

/**
 * Home: how far the month is, what goes out this week, urgent actions that
 * need the owner, parked channels, and recent comments.
 */
export function TodayPage({
  approve,
  overview,
  firstName,
  onRetryComment,
  open,
  openEntry,
  loadText,
  loadComments,
  onConnectChannel,
  onSetChannelMode,
  now = new Date(),
}: TodayPageProps) {
  const [sheetId, setSheetId] = useState<string | null>(null);
  usePreloadWhenIdle(entrySheet.preload);
  const { needs, missing, count } = todayAttention(overview);
  const [retried, setRetried] = useState<string | null>(null);
  const calendar =
    (overview.approvedStrategy ?? overview.strategy)?.calendar ?? [];
  const sent = calendar.find(
    (entry) => entry.id === retried && entry.firstCommentStatus === "sent",
  );
  const entries = monthEntries(overview, now);
  const parkedChannels = parkedByChannel(overview);
  const publishing = overview.production.publishing;
  const parkedNote = parkedPostsNote(overview);
  const upcomingCount = upcomingEntryIds(overview).size;
  const upcomingNote = upcomingHorizonNote(overview);
  const horizonDays = rollingHorizonDays(overview);
  const month = monthStatus(overview);
  const monthLine = withMonthGap(month, monthGap(overview, now), count === 0);
  const media = mediaEntryIds(overview);
  const livePlanning = month?.stage === "planning";
  // Planning live, the status line says it; otherwise the plain line does.
  const planning = livePlanning ? null : planningLine(overview.production);
  const showBar = !planning && !livePlanning && entries.length > 0;
  const today = dayIn(overview.timeZone, now);
  // A week post opens here in the sheet; its arrows step through its day.
  const sheet = entries.find((entry) => entry.id === sheetId) ?? null;
  const sheetDay = sheet
    ? entries.filter((entry) => entry.date === sheet.date)
    : [];
  const sheetIndex = sheet ? sheetDay.indexOf(sheet) : -1;
  return (
    <div className="today">
      <header className="today-hello">
        <h1 className="page-title">
          {greeting(overview.timeZone, now)}
          {firstName ? `, ${firstName}` : ""}.
        </h1>
        <p className="today-says">{todayLine(overview, count, now)}</p>
      </header>
      {sent ? <FirstCommentAlert entry={sent} overview={overview} /> : null}
      {missing.map((entry) => (
        <FirstCommentAlert
          key={entry.id}
          entry={entry}
          overview={overview}
          retry={
            onRetryComment
              ? (id, revision) => {
                  setRetried(id);
                  return onRetryComment(id, revision);
                }
              : undefined
          }
          view={() => openEntry(entry.id)}
        />
      ))}

      <TomorrowPreview
        overview={overview}
        posts={tomorrowPosts(overview, now, entries)}
        openEntry={openEntry}
        approve={approve}
      />

      {publishing || month !== null || entries.length > 0 ? (
        <section className="card today-month" aria-labelledby="today-month">
          <div className="today-section-head">
            <h2 id="today-month">
              {publishing
                ? "Upcoming social posts"
                : upcomingCount > 0
                  ? `Next ${horizonDays} days`
                  : "This month"}
            </h2>
            <button
              type="button"
              className="button button-ghost button-small"
              {...viewIntent("results")}
              onClick={() => open("results")}
            >
              Results
            </button>
          </div>
          {planning ? <p className="month-lead muted">{planning}</p> : null}
          {publishing ? (
            <>
              <PublishingStatus
                canApprove={overview.viewerCanApprove}
                status={publishing}
                connect={() => open("channels")}
                openDraft={setSheetId}
              />
              {upcomingNote ? (
                <p className="note month-upcoming-note">{upcomingNote}</p>
              ) : null}
            </>
          ) : showBar ? (
            <MonthBar
              entries={entries}
              media={media}
              month={month}
              parkedNote={parkedNote}
              upcomingNote={upcomingNote}
            />
          ) : null}
          {monthLine ? <MonthStatusLine status={monthLine} /> : null}
        </section>
      ) : null}

      <section
        // An empty week keeps its own height instead of filling the screen.
        className={
          entries.some((entry) => weekOf(today).includes(entry.date))
            ? "today-section today-week"
            : "today-section today-week-empty"
        }
        aria-labelledby="today-week"
      >
        <div className="today-section-head">
          <h2 id="today-week">This week</h2>
          <button
            type="button"
            className="button button-ghost button-small"
            {...viewIntent("calendar")}
            onClick={() => open("calendar")}
          >
            Whole month
          </button>
        </div>
        <WeekStrip
          entries={entries}
          today={today}
          openEntry={setSheetId}
          generatingStage={
            month && month.stage !== "paused" ? month.stage : null
          }
        />
      </section>

      <NeedsYouList items={needs} open={open} openEntry={openEntry} />

      <DailyAutopilotCard overview={overview} open={open} />

      <ParkedChannelsCard
        channels={parkedChannels}
        open={open}
        onConnectChannel={onConnectChannel}
        onSetChannelMode={onSetChannelMode}
      />

      <CommentsList
        comments={overview.comments}
        commentsTotal={overview.commentsTotal}
        loadComments={loadComments}
      />
      <AnimatePresence>
        {sheet ? (
          <entrySheet.Component
            key="sheet"
            entry={sheet}
            media={overview.media.find((item) => item.entryId === sheet.id)}
            overview={overview}
            loadText={loadText}
            onClose={() => setSheetId(null)}
            openIn={{
              label: "Open in Calendar",
              onOpen: () => openEntry(sheet.id),
            }}
            position={{ index: sheetIndex, total: sheetDay.length }}
            onPrev={
              sheetIndex > 0
                ? () => setSheetId(sheetDay[sheetIndex - 1]?.id ?? null)
                : undefined
            }
            onNext={
              sheetIndex < sheetDay.length - 1
                ? () => setSheetId(sheetDay[sheetIndex + 1]?.id ?? null)
                : undefined
            }
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function TomorrowPreview({
  overview,
  posts,
  openEntry,
  approve,
}: Pick<TodayPageProps, "overview" | "openEntry" | "approve"> & {
  posts: ReturnType<typeof tomorrowPosts>;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!posts.length) return null;
  return (
    <section className="card today-month" aria-labelledby="tomorrow-title">
      <div className="today-section-head setting-row">
        <h2 id="tomorrow-title">Going live tomorrow</h2>
        <span className="note muted">{overview.timeZone}</span>
      </div>
      <ul className="list">
        {posts.map(({ entry, at, waiting, postId }) => {
          const media = overview.media.find(
            (item) => item.entryId === entry.id,
          );
          const revision = overview.postRevisions[postId];
          return (
            <li className="li tomorrow-row" key={postId}>
              {media?.kind === "video" ? (
                <video
                  muted
                  playsInline
                  preload="metadata"
                  src={media.url + "#t=0.1"}
                />
              ) : media ? (
                <img
                  alt=""
                  src={media.slides?.[0] ?? media.url}
                  loading="lazy"
                />
              ) : null}
              <div className="grow">
                <div className="tomorrow-meta">
                  <ChannelIcon channel={entry.channel} size={16} />
                  <b>{channelLabel(entry.channel)}</b>
                  <time dateTime={at.toISOString()}>
                    {at.toLocaleTimeString("en-US", {
                      timeZone: overview.timeZone,
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                  <span className="note">
                    {waiting ? "Needs approval" : "Scheduled"}
                  </span>
                </div>
                <p>
                  {wholeWords(
                    entry.draft?.trim().split("\n")[0] || entry.title,
                    100,
                  )}
                </p>
              </div>
              <div className="tomorrow-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => openEntry(entry.id)}
                >
                  Open
                </button>
                {waiting &&
                approve &&
                revision !== undefined &&
                overview.viewerCanApprove ? (
                  <button
                    type="button"
                    className="button button-small"
                    disabled={saving !== null}
                    onClick={async () => {
                      setError(null);
                      setSaving(postId);
                      try {
                        setError(await approve(postId, revision));
                      } catch {
                        setError("Could not approve this post. Try again.");
                      } finally {
                        setSaving(null);
                      }
                    }}
                  >
                    {saving === postId ? "Approving…" : "Approve"}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function ParkedChannelsCard({
  channels,
  open,
  onConnectChannel,
  onSetChannelMode,
}: {
  channels: ParkedChannelSummary[];
  open: (view: View) => void;
  onConnectChannel?: (channel: string) => Promise<string | null>;
  onSetChannelMode?: (
    channel: string,
    mode: "manual" | "dismissed" | "parked",
  ) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (channels.length === 0) return null;

  async function handleConnect(channel: string) {
    if (busy) return;
    if (!onConnectChannel) {
      open("channels");
      return;
    }
    setBusy(`connect:${channel}`);
    setError(null);
    try {
      const refusal = await onConnectChannel(channel);
      if (refusal) setError(refusal);
    } catch {
      setError("Could not connect right now. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function handleDismiss(channel: string) {
    if (busy || !onSetChannelMode) return;
    setBusy(`dismiss:${channel}`);
    setError(null);
    try {
      const refusal = await onSetChannelMode(channel, "dismissed");
      if (refusal) setError(refusal);
    } catch {
      setError("Could not turn off this channel. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card today-parked" aria-labelledby="today-parked">
      <div className="today-section-head">
        <h2 id="today-parked">More channels planned</h2>
      </div>
      <p className="note">
        Connect a channel whenever you are ready and {AGENT_NAME} generates its
        planned posts on demand.
      </p>
      <ul className="today-parked-list">
        {channels.map((item) => {
          const name = channelLabel(item.channel);
          return (
            <li key={item.channel} className="today-parked-row">
              <ChannelIcon channel={item.channel} size={18} />
              <span className="today-parked-name">
                <b>{name}</b>
                <span className="note num">
                  {item.count === 1 ? "1 planned" : `${item.count} planned`}
                </span>
              </span>
              {onSetChannelMode ? (
                <button
                  type="button"
                  className="button button-ghost button-small"
                  disabled={busy !== null}
                  onClick={() => void handleDismiss(item.channel)}
                >
                  {busy === `dismiss:${item.channel}` ? "Hiding…" : "Turn off"}
                </button>
              ) : null}
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy !== null}
                onClick={() => void handleConnect(item.channel)}
              >
                {busy === `connect:${item.channel}` ? "Opening…" : "Connect"}
              </button>
            </li>
          );
        })}
      </ul>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function NeedsYouList({
  items,
  open,
  openEntry,
}: {
  items: NeedsYou[];
  open: (view: View) => void;
  openEntry: (entryId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section
      className="today-section today-needs"
      aria-labelledby="today-needs"
    >
      <div className="today-section-head">
        <h2 id="today-needs">Needs you</h2>
        <span className="count num">{items.length}</span>
      </div>
      <ul className="needs">
        {items.map((item, index) => (
          <li key={item.id} className="needs-row">
            <span className="needs-mark" aria-hidden="true">
              !
            </span>
            <span className="needs-text">
              <b>{item.title}</b>
              <span className="note">{item.detail}</span>
            </span>
            <button
              type="button"
              // One primary action on the page: the first thing to do.
              className={
                index === 0 ? "button" : "button button-secondary button-small"
              }
              {...viewIntent(item.entryId ? "calendar" : item.view)}
              onClick={() =>
                item.entryId ? openEntry(item.entryId) : open(item.view)
              }
            >
              {item.action}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Comments shown when collapsed; expanding loads all handled history. */
const COMMENTS_SHOWN = 4;
const COMMENTS_PAGE_SIZE = 50;

type CommentStatusFilter = "all" | "replied" | "owner";

/** What Cuso did with handled comments: collapsed to latest 4, expandable to all channels. */
export function CommentsList({
  comments,
  commentsTotal,
  loadComments,
}: {
  comments: CmoOverview["comments"];
  commentsTotal?: number;
  loadComments?: (options?: LoadCommentsOptions) => Promise<LoadCommentsResult>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState<CmoComments | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<CommentStatusFilter>("all");
  const [networkFilter, setNetworkFilter] = useState<string | null>(null);
  const [seenStatuses, setSeenStatuses] = useState<{
    replied: boolean;
    owner: boolean;
  }>({ replied: false, owner: false });
  const requestSeqRef = useRef(0);

  const totalAllTime = Math.max(commentsTotal ?? 0, comments.length);
  if (totalAllTime === 0) return null;

  const repliedInRecent = comments.filter(
    (comment) => comment.status === "replied",
  ).length;
  const canExpand =
    Boolean(loadComments) ||
    comments.length > COMMENTS_SHOWN ||
    totalAllTime > comments.length;

  async function fetchPage(params: {
    status: CommentStatusFilter;
    network: string | null;
    cursor?: string;
    append: boolean;
  }) {
    if (!loadComments) return;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setError(null);
    if (params.append) setLoadingMore(true);
    else setLoading(true);
    try {
      const result = await loadComments({
        limit: COMMENTS_PAGE_SIZE,
        ...(params.cursor ? { cursor: params.cursor } : {}),
        ...(params.network ? { network: params.network } : {}),
        ...(params.status !== "all" ? { status: params.status } : {}),
      });
      if (requestSeqRef.current !== seq) return;
      if (result.error || !result.data) {
        setError(result.error ?? "Could not load comments. Try again.");
        return;
      }
      const incoming = result.data;
      if (params.status === "all" && !params.network) {
        setSeenStatuses((prev) => ({
          replied:
            prev.replied ||
            incoming.comments.some((item) => item.status === "replied"),
          owner:
            prev.owner ||
            incoming.comments.some((item) => item.status === "owner"),
        }));
      }
      setLoaded((previous) => {
        if (!params.append || !previous) return incoming;
        const existingIds = new Set(previous.comments.map((item) => item.id));
        const merged = [
          ...previous.comments,
          ...incoming.comments.filter((item) => !existingIds.has(item.id)),
        ];
        return {
          ...incoming,
          comments: merged,
        };
      });
    } catch {
      if (requestSeqRef.current !== seq) return;
      setError("Could not load comments. Try again.");
    } finally {
      if (requestSeqRef.current === seq) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  function handleExpand() {
    setExpanded(true);
    setStatusFilter("all");
    setNetworkFilter(null);
    if (loadComments) {
      void fetchPage({ status: "all", network: null, append: false });
    }
  }

  function handleCollapse() {
    requestSeqRef.current += 1;
    setExpanded(false);
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setStatusFilter("all");
    setNetworkFilter(null);
  }

  function handleStatusChange(next: CommentStatusFilter) {
    if (next === statusFilter) return;
    setStatusFilter(next);
    if (loadComments) {
      void fetchPage({ status: next, network: networkFilter, append: false });
    }
  }

  function handleNetworkChange(next: string | null) {
    if (next === networkFilter) return;
    setNetworkFilter(next);
    if (loadComments) {
      void fetchPage({ status: statusFilter, network: next, append: false });
    }
  }

  function handleLoadMore() {
    if (!loaded?.hasMore || !loaded.nextCursor || loading || loadingMore) {
      return;
    }
    void fetchPage({
      status: statusFilter,
      network: networkFilter,
      cursor: loaded.nextCursor,
      append: true,
    });
  }

  const availableNetworks = loaded
    ? loaded.networks
    : [...new Set(comments.map((comment) => comment.network))].sort();
  const hasReplied =
    seenStatuses.replied ||
    comments.some((comment) => comment.status === "replied");
  const hasOwner =
    seenStatuses.owner ||
    comments.some((comment) => comment.status === "owner");
  const showStatusFilters =
    expanded && ((hasReplied && hasOwner) || statusFilter !== "all");
  const showNetworkFilters =
    expanded && (availableNetworks.length > 1 || networkFilter !== null);

  const visibleComments = !expanded
    ? comments.slice(0, COMMENTS_SHOWN)
    : loadComments
      ? (loaded?.comments ?? comments)
      : comments.filter(
          (comment) =>
            (statusFilter === "all" || comment.status === statusFilter) &&
            (!networkFilter || comment.network === networkFilter),
        );

  const headerNote = !expanded
    ? comments.length > 0
      ? `${repliedInRecent === 1 ? "1 answered" : `${repliedInRecent} answered`} in 3 days`
      : totalAllTime === 1
        ? "1 handled"
        : `${totalAllTime} handled`
    : loaded
      ? loaded.total === 1
        ? "1 comment"
        : `${loaded.total} comments`
      : loading
        ? "Loading comments…"
        : visibleComments.length === 1
          ? "1 comment"
          : `${visibleComments.length} comments`;

  return (
    <section
      className="today-section today-cmts"
      aria-labelledby="today-cmts"
      data-expanded={expanded ? "" : undefined}
    >
      <div className="today-section-head">
        <h2 id="today-cmts">Comments</h2>
        <span className="note">{headerNote}</span>
        {canExpand ? (
          <button
            type="button"
            className="button button-ghost button-small"
            aria-expanded={expanded}
            onClick={expanded ? handleCollapse : handleExpand}
          >
            {expanded ? "Show less" : "See all comments"}
          </button>
        ) : null}
      </div>

      {showStatusFilters || showNetworkFilters ? (
        <div className="cmts-filters" role="group" aria-label="Filter comments">
          {showStatusFilters ? (
            <div className="cal-filters" role="group" aria-label="Status">
              {(
                [
                  ["all", "All"],
                  ["replied", "Answered"],
                  ["owner", "Left for you"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="chip"
                  aria-pressed={statusFilter === value}
                  onClick={() => handleStatusChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          {showNetworkFilters ? (
            <div className="cal-filters" role="group" aria-label="Channels">
              <button
                type="button"
                className="chip"
                aria-pressed={networkFilter === null}
                onClick={() => handleNetworkChange(null)}
              >
                All channels
              </button>
              {availableNetworks.map((network) => (
                <button
                  key={network}
                  type="button"
                  className="chip"
                  aria-pressed={networkFilter === network}
                  onClick={() => handleNetworkChange(network)}
                >
                  <ChannelIcon channel={network} size={13} />
                  {channelLabel(network)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}

      <ul className="cmts" data-expanded={expanded ? "" : undefined}>
        {visibleComments.length === 0 ? (
          <li className="cmts-empty note">
            {!expanded
              ? "No comments in the last 3 days."
              : loading
                ? "Loading comments…"
                : "No comments match this filter."}
          </li>
        ) : (
          visibleComments.map((comment) => (
            <li key={comment.id} className="cmts-row">
              <ChannelIcon channel={comment.network} size={14} />
              <span className="cmts-text">
                {expanded ? (
                  <>
                    <span className="cmts-meta">
                      <b>{comment.author ?? "Someone"}</b>
                      <span className="note">
                        on {channelLabel(comment.network)}
                      </span>
                      <span className="note num cmts-time">
                        <LocalStamp at={comment.handledAt} />
                      </span>
                    </span>
                    <span className="cmts-said">{comment.text}</span>
                  </>
                ) : (
                  <span className="cmts-said">
                    <b>{comment.author ?? "Someone"}</b> on{" "}
                    {channelLabel(comment.network)}: {comment.text}
                  </span>
                )}
                {comment.status === "replied" ? (
                  <span className="cmts-reply">
                    {AGENT_NAME}: {comment.reply}
                  </span>
                ) : (
                  <span className="cmts-reply cmts-owner">
                    Left for you{comment.note ? `: ${comment.note}` : ""}
                  </span>
                )}
              </span>
              {comment.postUrl ? (
                <a
                  className="button button-ghost button-small"
                  href={comment.postUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  View
                </a>
              ) : null}
            </li>
          ))
        )}
      </ul>

      {expanded && loaded?.hasMore ? (
        <div className="cmts-more">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={loadingMore || loading}
            onClick={handleLoadMore}
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
          <span className="note num">
            Showing {visibleComments.length} of {loaded.total}
          </span>
        </div>
      ) : null}
    </section>
  );
}

/** Posts a day shows before "+N more"; two on a short window. */
const DAY_SHOWS = 3;
const SHORT_SHOWS = 2;

/**
 * Seven days, Monday first; today stands on Iris. A day counts its posts per
 * network and shows the first three; "+N more" or its date opens the whole
 * day in a panel under the week, so the columns keep their size. Today's
 * panel is open at first.
 * On a phone the week is a row of dates over the open day (today at first).
 */
export function WeekStrip({
  entries,
  today,
  openEntry,
  generatingStage = null,
}: {
  entries: Entry[];
  today: string;
  openEntry: (entryId: string) => void;
  generatingStage?: LiveMonthStage | null;
}) {
  // Today stands open from the start; its date or the close button folds it.
  const [openDay, setOpenDay] = useState<string | null>(today);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const days = weekOf(today);
  const shownDay = openDay ?? today;
  const postsOn = (day: string) =>
    entries.filter((entry) => entry.date === day);
  const emptyLabel = (day: string) =>
    generatingStage !== null && day >= today
      ? generatingStage === "planning"
        ? "Being planned"
        : "Generating…"
      : "Nothing";
  const pick = (next: string | null) => {
    const from = openDay;
    withScopedTransition(wrapRef.current, () => setOpenDay(next));
    // Closing from the panel hands focus back to the day it showed.
    if (next === null && from) {
      wrapRef.current
        ?.querySelector<HTMLButtonElement>(`[data-day="${from}"] .week-date`)
        ?.focus();
    }
  };
  const shownPosts = postsOn(shownDay);
  const shownName = formatDay(shownDay, { weekday: "long", day: "numeric" });
  return (
    <div className="week-wrap" ref={wrapRef}>
      <ol className="week" aria-label="This week">
        {days.map((day) => {
          const posts = postsOn(day);
          const isOpen = day === openDay;
          const isToday = day === today;
          const shown = posts.slice(0, DAY_SHOWS);
          const more = posts.length - shown.length;
          const name = formatDay(day, { weekday: "long", day: "numeric" });
          const upcomingEmpty = generatingStage !== null && day >= today;
          return (
            <li
              key={day}
              className={isToday ? "week-day week-today" : "week-day"}
              aria-current={isToday ? "date" : undefined}
              data-day={day}
              data-shown={day === shownDay ? "" : undefined}
              data-empty={posts.length === 0 ? "" : undefined}
            >
              <button
                type="button"
                className="week-date"
                aria-expanded={isOpen}
                aria-controls={isOpen ? panelId : undefined}
                aria-label={`${name}${isToday ? ", today" : ""}: ${posts.length === 1 ? "1 post" : `${posts.length} posts`}`}
                onClick={() => pick(isOpen ? null : day)}
              >
                <span>{formatDay(day, { weekday: "short" })}</span>
                <b className="num">{formatDay(day, { day: "numeric" })}</b>
                {isToday ? <span className="week-label">Today</span> : null}
                <span className="week-total num" aria-hidden="true">
                  {posts.length || ""}
                </span>
              </button>
              {posts.length === 0 ? (
                <span
                  className={
                    upcomingEmpty
                      ? "week-none week-generating note"
                      : "week-none note"
                  }
                >
                  {emptyLabel(day)}
                </span>
              ) : (
                <>
                  <NetworkCounts posts={posts} />
                  <span className="week-posts">
                    {shown.map((entry, index) => (
                      <WeekPost
                        key={entry.id}
                        entry={entry}
                        openEntry={openEntry}
                        // A short window shows two a day; the third gives way.
                        extra={index === SHORT_SHOWS}
                      />
                    ))}
                  </span>
                  {!isOpen && posts.length > SHORT_SHOWS ? (
                    <button
                      type="button"
                      className={
                        more > 0 ? "week-more" : "week-more week-more-short"
                      }
                      onClick={() => pick(day)}
                    >
                      {more > 0 ? (
                        <span className="more-wide">+{more} more</span>
                      ) : null}
                      <span className="more-short">
                        +{posts.length - SHORT_SHOWS} more
                      </span>
                    </button>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ol>
      {/* The open day in full. A wide screen shows it only once a day is
          picked; the phone always shows it under its row of dates. */}
      <section
        id={panelId}
        className="week-panel"
        aria-label={`${shownName}${shownDay === today ? ", today" : ""}`}
        data-picked={openDay ? "" : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && openDay) pick(null);
        }}
      >
        <div className="week-panel-head">
          <h3>{shownName}</h3>
          {shownPosts.length > 0 ? (
            <>
              <span className="note num">
                {shownPosts.length === 1
                  ? "1 post"
                  : `${shownPosts.length} posts`}
              </span>
              <NetworkCounts posts={shownPosts} />
            </>
          ) : null}
          <button
            type="button"
            className="sheet-close"
            aria-label="Close day"
            onClick={() => pick(null)}
          >
            <X size={16} />
          </button>
        </div>
        {shownPosts.length === 0 ? (
          <p
            className={
              emptyLabel(shownDay) === "Nothing"
                ? "week-panel-empty week-none note"
                : "week-panel-empty week-none week-generating note"
            }
          >
            {emptyLabel(shownDay) === "Nothing"
              ? `Nothing planned for ${formatDay(shownDay, { weekday: "long" })}.`
              : emptyLabel(shownDay)}
          </p>
        ) : (
          <ul className="week-panel-posts">
            {shownPosts.map((entry) => (
              <li key={entry.id}>
                <WeekPost entry={entry} openEntry={openEntry} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** One post of the week: its network mark, its time, its title. Opens it. */
function WeekPost({
  entry,
  openEntry,
  extra = false,
}: {
  entry: Entry;
  openEntry: (entryId: string) => void;
  extra?: boolean;
}) {
  return (
    <button
      type="button"
      className={`week-post net-${channelTone(entry.channel)}${extra ? " week-post-extra" : ""}`}
      onClick={() => openEntry(entry.id)}
      aria-label={`${channelLabel(entry.channel)} ${formatName(entry.channel, entry.format)}${entry.time ? ` at ${entry.time}` : ""}${entry.status === "published" ? ", out" : ""}: ${entry.title}`}
    >
      <ChannelIcon channel={entry.channel} size={12} />
      {entry.time ? <span className="num">{entry.time}</span> : null}
      <span className="week-post-title">{entry.title}</span>
    </button>
  );
}

/** How many posts a day holds on each network, as small chips on its fill. */
function NetworkCounts({ posts }: { posts: Entry[] }) {
  const counts = new Map<string, number>();
  for (const post of posts) {
    counts.set(post.channel, (counts.get(post.channel) ?? 0) + 1);
  }
  return (
    <ul className="week-nets">
      {[...counts].map(([channel, count]) => (
        <li
          key={channel}
          className={`week-net net-${channelTone(channel)}`}
          aria-label={`${channelLabel(channel)}: ${count}`}
        >
          <ChannelIcon channel={channel} size={11} />
          <span className="num" aria-hidden="true">
            {count}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The month as one bar: out, scheduled, written, still to make. While the
 * month is not made yet it counts the posts ready, and the part still to make
 * pulses while Core makes it.
 */
export function MonthBar({
  entries,
  media,
  month,
  parkedNote,
  upcomingNote,
}: {
  entries: Entry[];
  media: ReadonlySet<string>;
  month: MonthStatus | null;
  parkedNote?: string | null;
  upcomingNote?: string | null;
}) {
  const progress = monthProgress(entries, media);
  const ready = progress.total - progress.planned;
  const making = month !== null && month.stage !== "paused";
  const parts = [
    ["out", "Out", progress.out],
    ["scheduled", "Scheduled", progress.scheduled],
    ["written", "Written", progress.written],
    ["planned", "To make", progress.planned],
    // Only when one did: the bar's usual four stay put.
    ...(progress.notSent > 0
      ? ([["not-sent", "Didn't go out", progress.notSent]] as const)
      : []),
  ] as const;
  return (
    <div className="month">
      <p className="month-lead">
        <span className="value num">{month ? ready : progress.out}</span>
        <span className="muted">
          of {progress.total} {progress.total === 1 ? "post" : "posts"}{" "}
          {month ? "ready" : "out"}
          {parkedNote ? ` (${parkedNote})` : ""}
        </span>
      </p>
      <span
        className="month-bar"
        role="img"
        aria-label={parts.map(([, label, n]) => `${label} ${n}`).join(", ")}
      >
        {parts.map(([key, , count]) =>
          count > 0 ? (
            <span
              key={key}
              className={`month-part month-${key}${making && key === "planned" ? " month-planned-live" : ""}`}
              style={{ flexGrow: count }}
            />
          ) : null,
        )}
      </span>
      <ul className="month-legend">
        {parts.map(([key, label, count]) => (
          <li key={key}>
            <span className={`month-swatch month-${key}`} aria-hidden="true" />
            {label} <b className="num">{count}</b>
          </li>
        ))}
      </ul>
      {upcomingNote ? (
        <p className="note month-upcoming-note">{upcomingNote}</p>
      ) : null}
    </div>
  );
}

/** Each network's posts this month: out on its colour, still to come outlined. */
export function NetworkBars({ entries }: { entries: Entry[] }) {
  const networks = [...new Set(entries.map((entry) => entry.channel))]
    .map((channel) => {
      const mine = entries.filter((entry) => entry.channel === channel);
      return {
        channel,
        total: mine.length,
        out: mine.filter((entry) => entry.status === "published").length,
      };
    })
    .sort((a, b) => b.total - a.total);
  const most = Math.max(1, ...networks.map((network) => network.total));
  return (
    <ul className="netbars">
      {networks.map(({ channel, total, out }) => (
        <li key={channel}>
          <span className="netbars-name">
            <ChannelIcon channel={channel} size={14} />
            {channelLabel(channel)}
          </span>
          <span
            className="netbars-track"
            role="img"
            aria-label={`${channelLabel(channel)}: ${out} of ${total} out`}
            style={{ width: `${(total / most) * 100}%` }}
          >
            {out > 0 ? (
              <span
                className={`netbars-out net-${channelTone(channel)}`}
                style={{ width: `${(out / total) * 100}%` }}
              />
            ) : null}
          </span>
          <span className="netbars-count num">
            {out} of {total}
          </span>
        </li>
      ))}
    </ul>
  );
}
