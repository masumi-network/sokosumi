"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { lazyChunk, usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import { AnimatePresence } from "motion/react";
import dynamic from "next/dynamic";
import { useState } from "react";
import type {
  LoadCommentsOptions,
  LoadCommentsResult,
} from "../../app/cmo-actions";
import { AGENT_NAME } from "../../lib/agent";
import { channelLabel, wholeWords } from "../../lib/calendar";
import {
  type ParkedChannelSummary,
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
  type NeedsYou,
  todayAttention,
  todayLine,
  tomorrowPosts,
  weekOf,
  withMonthGap,
} from "../../lib/today";
import type { View } from "../../lib/views";
import { ChannelIcon } from "../channel-icon";
import { MonthStatusLine } from "../month-progress-status";
import { DailyAutopilotCard } from "./daily-autopilot-card";
import type { DraftActions } from "./draft-post";
import { FirstCommentAlert, type RetryComment } from "./first-comment-alert";
import { PublishingStatus } from "./publishing-status";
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
  const month = monthStatus(overview, now);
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
