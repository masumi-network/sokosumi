"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { lazyChunk, usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import { AnimatePresence } from "motion/react";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import type {
  LoadCommentsOptions,
  LoadCommentsResult,
} from "../../app/cmo-actions";
import { isGeneratedAd } from "../../lib/ads";
import { postingByHand, postsToShareToday, timeIn } from "../../lib/by-hand";
import {
  channelLabel,
  connectedNetworks,
  pieceMade,
  waitsForNetwork,
  wholeWords,
} from "../../lib/calendar";
import {
  parkedByChannel,
  parkedPostsNote,
  rollingHorizonDays,
  upcomingEntryIds,
  upcomingHorizonNote,
} from "../../lib/parked";
import { monthStatus, planningLine } from "../../lib/production";
import {
  dayIn,
  greeting,
  mediaEntryIds,
  monthEntries,
  monthGap,
  monthMade,
  type NeedsYou,
  todayAttention,
  todayLine,
  tomorrowPosts,
  waitingPosts,
  weekAround,
  withMonthGap,
} from "../../lib/today";
import type { View } from "../../lib/views";
import { ChannelIcon } from "../channel-icon";
import { MonthStatusLine } from "../month-progress-status";
import { DailyAutopilotCard } from "./daily-autopilot-card";
import type { DraftActions } from "./draft-post";
import { FirstCommentAlert, type RetryComment } from "./first-comment-alert";
import {
  ByHandStatus,
  type MarkPosted,
  PostItYourself,
  phoneLink,
  ToPostToday,
} from "./post-it-yourself";
import { PublishingStatus } from "./publishing-status";
import type { Section } from "./settings-layout";
import { CommentsList } from "./today-comments";
import { MonthBar } from "./today-month";
import { WeekStrip } from "./today-week";
import { viewIntent } from "./view-chunks";

// The post sheet loads on its own, so Today's chunk stays small; Today warms it.
const entrySheet = lazyChunk(
  dynamic(() => import("../entry-sheet").then((module) => module.EntrySheet), {
    ssr: false,
  }),
  () => import("../entry-sheet").then((module) => module.EntrySheet),
);

interface UnconnectedChannelNeed {
  channel: string;
  written: number;
  planned: number;
}

/** Merges written-and-waiting posts with parked planned posts per unconnected channel. */
function unconnectedChannelNeeds(
  overview: CmoOverview,
  now: Date,
): UnconnectedChannelNeed[] {
  const connected = connectedNetworks(overview.channels);
  const media = mediaEntryIds(overview);
  const writtenByChannel = new Map<string, number>();

  for (const entry of monthEntries(overview, now)) {
    if (entry.status === "draft" && entry.notSent) continue;
    if (!pieceMade(entry, media.has(entry.id))) continue;
    const network = waitsForNetwork(entry, connected);
    if (network) {
      writtenByChannel.set(network, (writtenByChannel.get(network) ?? 0) + 1);
    }
  }

  // Ensure every channel reported by Core's publishing summary appears even if
  // individual calendar entries aren't counted in the current rolling window.
  const waiting = waitingPosts(overview);
  for (const ch of waiting.waitingChannels) {
    const key = ch.toLowerCase();
    if (!writtenByChannel.has(key)) {
      writtenByChannel.set(key, 0);
    }
  }

  const parked = parkedByChannel(overview);
  const byChannel = new Map<string, UnconnectedChannelNeed>();
  for (const [channel, written] of writtenByChannel) {
    byChannel.set(channel, { channel, written, planned: 0 });
  }
  for (const item of parked) {
    const existing = byChannel.get(item.channel);
    if (existing) {
      existing.planned += item.count;
    } else {
      byChannel.set(item.channel, {
        channel: item.channel,
        written: 0,
        planned: item.count,
      });
    }
  }

  return [...byChannel.values()].sort(
    (a, b) =>
      b.written - a.written ||
      b.planned - a.planned ||
      a.channel.localeCompare(b.channel),
  );
}

interface TodayPageProps {
  approve?: DraftActions["approve"];
  overview: CmoOverview;
  firstName: string;
  onRetryComment?: RetryComment;
  open: (view: View, section?: Section) => void;
  /** Opens one post of the month on the Calendar. */
  openEntry: (entryId: string) => void;
  /** Sends Cuso a quick-chat request scoped to a post opened from Today. */
  onAsk?: (text: string) => Promise<void>;
  /** The words of a piece kept in the owner's Files, for the post sheet. */
  loadText?: (entryId: string) => Promise<string | null>;
  /** Paginated handled comments across all connected channels. */
  loadComments?: (options?: LoadCommentsOptions) => Promise<LoadCommentsResult>;
  /** Starts OAuth for an unconnected channel (or opens Channels). */
  onConnectChannel?: (channel: string) => Promise<string | null>;
  /** Sets how an unconnected channel produces posts (manual, dismissed, parked). */
  onSetChannelMode?: (
    channel: string,
    mode: "manual" | "dismissed" | "parked",
  ) => Promise<string | null>;
  /** Marks a post the owner put up himself as posted, or takes it back. */
  /** Starts making posts by hand again after a quiet week. */
  onResumeByHand?: () => Promise<string | null>;
  onMarkPosted?: MarkPosted;
  /** A post to open first, from the link on the owner's phone. */
  initialPostId?: string | null;
  /** Pins the clock (previews, tests). */
  now?: Date;
}

/**
 * Home: what goes out this week right up top, unified Needs you (including
 * unconnected channels), month progress, compact autopilot grid, and comments.
 */
export function TodayPage({
  approve,
  overview,
  firstName,
  onRetryComment,
  open,
  openEntry,
  onAsk,
  loadText,
  loadComments,
  onConnectChannel,
  onSetChannelMode,
  onMarkPosted,
  onResumeByHand,
  initialPostId = null,
  now = new Date(),
}: TodayPageProps) {
  const [sheetId, setSheetId] = useState<string | null>(initialPostId);
  usePreloadWhenIdle(entrySheet.preload);
  const { needs, missing, count } = todayAttention(overview, now);
  const [retried, setRetried] = useState<string | null>(null);
  const calendar =
    (overview.approvedStrategy ?? overview.strategy)?.calendar ?? [];
  const sent = calendar.find(
    (entry) => entry.id === retried && entry.firstCommentStatus === "sent",
  );
  const entries = monthEntries(overview, now);
  const byHand = postingByHand(overview);
  const unconnectedChannels = useMemo(
    () => (byHand ? [] : unconnectedChannelNeeds(overview, now)),
    [byHand, overview, now],
  );
  const publishing = overview.production.publishing;
  const parkedNote = parkedPostsNote(overview);
  const upcomingCount = upcomingEntryIds(overview).size;
  const upcomingNote = upcomingHorizonNote(overview);
  const horizonDays = rollingHorizonDays(overview);
  const month = monthStatus(overview, now);
  const monthLine = withMonthGap(month, monthGap(overview, now), count === 0);
  const media = mediaEntryIds(overview);
  const livePlanning = month?.stage === "planning";
  const made = monthMade(overview, now);
  const calendarReady = made.total > 0 && made.ready === made.total;
  // Planning live, the status line says it; otherwise the plain line does.
  const planning = livePlanning ? null : planningLine(overview.production);
  const showBar = !planning && !livePlanning && entries.length > 0;
  const today = dayIn(overview.timeZone, now);
  // A week post opens here in the modal; its arrows step through its day.
  const sheet = entries.find((entry) => entry.id === sheetId) ?? null;
  const sheetDay = sheet
    ? entries.filter((entry) => entry.date === sheet.date)
    : [];
  const sheetIndex = sheet ? sheetDay.indexOf(sheet) : -1;
  const toShare = postsToShareToday(overview, entries, today);
  const sheetMedia = sheet
    ? overview.media.find((item) => item.entryId === sheet.id)
    : undefined;
  const sheetByHand =
    byHand &&
    sheet?.socialPostId &&
    sheet.draft &&
    (sheet.status === "draft" ||
      (sheet.status === "published" && sheet.postedBy === "owner")) ? (
      <PostItYourself
        key={sheet.id}
        entry={sheet}
        media={sheetMedia}
        link={phoneLink(overview.projectId, sheet.id)}
        nowTime={timeIn(overview.timeZone, now)}
        onMark={onMarkPosted}
        onConnect={() => open("channels")}
      />
    ) : undefined;
  return (
    <div className="today">
      <header className="today-hello">
        <h1 className="page-title">
          {greeting(overview.timeZone, now)}
          {firstName ? `, ${firstName}` : ""}.
        </h1>
        <p className="today-says">{todayLine(overview, count, now)}</p>
      </header>
      {byHand ? (
        <ByHandStatus
          onConnect={() => open("channels")}
          paused={overview.postsByHandPaused}
          onResume={onResumeByHand}
        />
      ) : null}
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

      {byHand ? (
        <ToPostToday
          overview={overview}
          left={toShare.left}
          posted={toShare.posted}
          nowTime={timeIn(overview.timeZone, now)}
          onOpen={setSheetId}
          onMark={onMarkPosted}
        />
      ) : null}

      <TomorrowPreview
        overview={overview}
        posts={tomorrowPosts(overview, now, entries)}
        openEntry={openEntry}
        approve={approve}
      />

      <section
        // An empty week keeps its own height instead of filling the screen.
        className={
          entries.some((entry) => weekAround(today).includes(entry.date))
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
          isMade={(entry) =>
            isGeneratedAd(entry) || pieceMade(entry, media.has(entry.id))
          }
          generatingStage={
            month &&
            month.stage !== "paused" &&
            (livePlanning || !calendarReady)
              ? month.stage
              : null
          }
        />
      </section>

      <NeedsYouList
        items={needs}
        unconnectedChannels={unconnectedChannels}
        open={open}
        openEntry={openEntry}
        onConnectChannel={onConnectChannel}
        onSetChannelMode={onSetChannelMode}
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

      <DailyAutopilotCard
        overview={overview}
        openRoutines={() => open("settings", "cuso")}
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
            media={sheetMedia}
            overview={overview}
            byHand={sheetByHand}
            loadText={loadText}
            onAsk={onAsk}
            onOpenChat={() => open("chat")}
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

function tomorrowFormatKind(format: string): {
  singular: string;
  plural: string;
} {
  const key = format.trim().toLowerCase();
  if (key.includes("reel")) return { singular: "Reel", plural: "Reels" };
  if (key.includes("short")) return { singular: "Short", plural: "Shorts" };
  if (key.includes("carousel")) {
    return { singular: "carousel", plural: "carousels" };
  }
  if (key.includes("story")) return { singular: "Story", plural: "Stories" };
  if (key.includes("thread")) return { singular: "thread", plural: "threads" };
  if (key.includes("video")) return { singular: "video", plural: "videos" };
  if (key.includes("article")) {
    return { singular: "article", plural: "articles" };
  }
  if (key.includes("newsletter")) {
    return { singular: "newsletter", plural: "newsletters" };
  }
  return { singular: "post", plural: "posts" };
}

function summarizeTomorrowPosts(
  posts: ReturnType<typeof tomorrowPosts>,
): string {
  const groups = new Map<
    string,
    { channel: string; singular: string; plural: string; count: number }
  >();
  for (const { entry } of posts) {
    const channel = entry.channel.toLowerCase();
    const kind = tomorrowFormatKind(entry.format);
    const key = `${channel}:${kind.singular}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(key, {
        channel,
        singular: kind.singular,
        plural: kind.plural,
        count: 1,
      });
    }
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .map(
      (g) =>
        `${g.count} ${channelLabel(g.channel)} ${g.count === 1 ? g.singular : g.plural}`,
    )
    .join(", ");
}

function TomorrowPreview({
  overview,
  posts,
  openEntry,
  approve,
}: Pick<TodayPageProps, "overview" | "openEntry" | "approve"> & {
  posts: ReturnType<typeof tomorrowPosts>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!posts.length) return null;
  const summary = summarizeTomorrowPosts(posts);
  const waitingCount = posts.filter((p) => p.waiting).length;
  return (
    <section className="card today-month" aria-labelledby="tomorrow-title">
      <div className="today-section-head setting-row">
        <div className="grow">
          <h2 id="tomorrow-title">Going live tomorrow</h2>
          <p className="note">
            {summary}
            {waitingCount > 0
              ? ` · ${waitingCount} ${waitingCount === 1 ? "needs" : "need"} approval`
              : ""}
          </p>
        </div>
        <div className="tomorrow-actions">
          {expanded ? (
            <span className="note muted">{overview.timeZone}</span>
          ) : null}
          <button
            type="button"
            className="button button-ghost button-small"
            aria-expanded={expanded}
            aria-controls="tomorrow-list"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? "Hide" : "Show"}
          </button>
        </div>
      </div>
      {expanded ? (
        <ul id="tomorrow-list" className="list">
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
      ) : null}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function formatUnconnectedCounts(item: UnconnectedChannelNeed): string {
  const { written, planned } = item;
  const count = written || planned;
  if (!count) return "Waiting to connect";
  const posts = count === 1 ? "1 post" : `${count} posts`;
  if (!written) return `${posts} planned`;
  return planned ? `${posts} written · ${planned} planned` : `${posts} written`;
}

function NeedsYouList({
  items,
  unconnectedChannels,
  open,
  openEntry,
  onConnectChannel,
  onSetChannelMode,
}: {
  items: NeedsYou[];
  unconnectedChannels: UnconnectedChannelNeed[];
  open: (view: View) => void;
  openEntry: (entryId: string) => void;
  onConnectChannel?: (channel: string) => Promise<string | null>;
  onSetChannelMode?: (
    channel: string,
    mode: "manual" | "dismissed" | "parked",
  ) => Promise<string | null>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const nonChannelItems =
    unconnectedChannels.length > 0
      ? items.filter((item) => item.id !== "connect")
      : items;
  const badgeCount = items.length;

  if (nonChannelItems.length === 0 && unconnectedChannels.length === 0) {
    return null;
  }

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
    <section
      className="today-section today-needs"
      aria-labelledby="today-needs"
    >
      <div className="today-section-head">
        <h2 id="today-needs">
          {badgeCount ? "Needs you" : "Optional channels"}
        </h2>
        {badgeCount > 0 ? (
          <span className="count num">{badgeCount}</span>
        ) : null}
      </div>
      {nonChannelItems.length > 0 ? (
        <ul className="needs">
          {nonChannelItems.map((item, index) => (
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
                  index === 0
                    ? "button"
                    : "button button-secondary button-small"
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
      ) : null}
      {unconnectedChannels.length > 0 ? (
        <div className="needs-group">
          {badgeCount > 0 ? (
            <div className="needs-group-heading">
              <b>
                {items.some((item) => item.id === "connect")
                  ? "Connect channels"
                  : "Optional channels"}
              </b>
              <span className="note">
                {unconnectedChannels.length}{" "}
                {unconnectedChannels.length === 1 ? "channel" : "channels"}
              </span>
            </div>
          ) : null}
          <ul className="needs" aria-label="Channel connections">
            {unconnectedChannels.map((item, index) => {
              const name = channelLabel(item.channel);
              const isPrimary = nonChannelItems.length === 0 && index === 0;
              return (
                <li
                  key={`channel-${item.channel}`}
                  className="needs-row needs-channel-row"
                >
                  <span className="needs-channel-icon" aria-hidden="true">
                    <ChannelIcon channel={item.channel} size={18} />
                  </span>
                  <span className="needs-text">
                    <b>{name}</b>
                    <span className="note num">
                      {formatUnconnectedCounts(item)}
                    </span>
                  </span>
                  {onSetChannelMode && item.planned > 0 ? (
                    <button
                      type="button"
                      className="button button-ghost button-small"
                      disabled={busy !== null}
                      aria-label={
                        busy === `dismiss:${item.channel}`
                          ? `Turning off ${name}…`
                          : `Turn off ${name}`
                      }
                      onClick={() => void handleDismiss(item.channel)}
                    >
                      {busy === `dismiss:${item.channel}`
                        ? "Turning off…"
                        : "Turn off"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={
                      isPrimary
                        ? "button"
                        : "button button-secondary button-small"
                    }
                    disabled={busy !== null}
                    aria-label={
                      busy === `connect:${item.channel}`
                        ? `Opening ${name}…`
                        : `Connect ${name}`
                    }
                    onClick={() => void handleConnect(item.channel)}
                  >
                    {busy === `connect:${item.channel}`
                      ? "Opening…"
                      : "Connect"}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
