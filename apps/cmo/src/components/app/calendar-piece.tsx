"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { Clock, PenLine, Play } from "lucide-react";
import {
  channelLabel,
  excerpt,
  formatDay,
  isSocialProvider,
} from "../../lib/calendar";
import {
  channelTone,
  formatHasImage,
  formatHasVideo,
  formatName,
} from "../../lib/channels";
import { postCardMetricsLine } from "../../lib/metrics-format";
import { isDailyReactiveEntry } from "../../lib/parked";
import { missingComment } from "../../lib/today";
import { AlexaBadge, alexaReviewOf, alexaVisualOf } from "../alexa-badge";
import { ChannelIcon } from "../channel-icon";
import { StatusDisc } from "../status";
import { SearchAdThumb } from "./search-ad-thumb";
import { XPostThumb } from "./x-post-thumb";

type Strategy = NonNullable<CmoOverview["strategy"]>;
type Entry = Strategy["calendar"][number];
type Media = CmoOverview["media"][number];

const STATUS: Record<Entry["status"], string> = {
  idea: "Planned",
  draft: "Written",
  scheduled: "Scheduled",
  published: "Published",
  skipped: "Skipped",
};

/**
 * Where a post stands, in words beside a small mark: never a pill. A written
 * post on a network that is not connected says what it waits for.
 */
export function PieceState({
  status,
  needsApproval,
  waitsFor = null,
  notSent,
  missingVisual = false,
  why = false,
}: {
  status: Entry["status"];
  needsApproval?: boolean;
  waitsFor?: string | null;
  /** Why it did not go out, when it failed or missed its time. */
  notSent?: string;
  /** Visual generation gave up on previous attempts; draft stays openable for regeneration. */
  missingVisual?: boolean;
  /** Say why too, where there is room (the open post). */
  why?: boolean;
}) {
  if (notSent && status === "scheduled" && /reconnect/i.test(notSent)) {
    // The account's sign-in is gone; Core holds the post until a reconnect.
    return (
      <span className="state">
        <StatusDisc status="warn" decorative />
        {why ? `Waiting. ${notSent}` : "Waiting for a reconnect"}
      </span>
    );
  }
  if (notSent && status === "scheduled" && /CMO plan/i.test(notSent)) {
    // Core holds every post while the plan is unpaid.
    return (
      <span className="state">
        <StatusDisc status="warn" decorative />
        {why ? notSent : "Paused until your plan is paid"}
      </span>
    );
  }
  if (
    notSent &&
    status === "scheduled" &&
    /daily upload limit/i.test(notSent)
  ) {
    // Core moved the post to just after YouTube's daily reset.
    return (
      <span className="state">
        <Clock size={13} aria-hidden="true" />
        {why ? notSent : "Waiting for YouTube's daily reset"}
      </span>
    );
  }
  if (notSent && status === "scheduled") {
    // A network paused our posting; Core moved the post on and retries it.
    return (
      <span className="state">
        <Clock size={13} aria-hidden="true" />
        {why ? `Retrying. ${notSent}` : "Retrying"}
      </span>
    );
  }
  if (notSent) {
    return (
      <span className="state">
        <StatusDisc status="fail" decorative />
        {why ? `Didn't go out. ${notSent}` : "Didn't go out"}
      </span>
    );
  }
  if (waitsFor) {
    return (
      <span className="state">
        <StatusDisc status="warn" decorative />
        Waiting for {channelLabel(waitsFor)}
      </span>
    );
  }
  if (missingVisual) {
    return (
      <span className="state">
        <StatusDisc status="warn" decorative />
        {why
          ? "No visual yet. Previous attempts missed the brief; regenerate to try again."
          : "Needs visual"}
      </span>
    );
  }
  return (
    <span className="state">
      {status === "published" ? (
        <StatusDisc status="ok" decorative />
      ) : status === "scheduled" ? (
        <Clock size={13} aria-hidden="true" />
      ) : status === "draft" ? (
        <PenLine size={13} aria-hidden="true" />
      ) : null}
      {needsApproval ? "Needs approval" : STATUS[status]}
    </span>
  );
}

/** The owner may rewrite the words of a Social post that has not gone out. */
export function editable(
  entry: Entry,
  revisions: CmoOverview["postRevisions"],
): boolean {
  return (
    Boolean(entry.socialPostId) &&
    (entry.status === "draft" || entry.status === "scheduled") &&
    revisions[entry.socialPostId ?? ""] !== undefined
  );
}

/** The owner may edit a non-social Markdown file piece (not structured Google Ads). */
export function fileEditable(entry: Entry): boolean {
  const channel = entry.channel.toLowerCase();
  return (
    !isSocialProvider(channel) &&
    !entry.socialPostId &&
    !entry.searchAd &&
    channel !== "google_ads" &&
    entry.status !== "published" &&
    Boolean(entry.fileId || entry.draft)
  );
}

/** An unsent piece that carries a generated image or video can be remade in one click. */
export function visualRegenerable(entry: Entry, media?: Media): boolean {
  if (entry.status === "published") return false;
  return Boolean(
    media ||
      formatHasImage(entry.channel, entry.format) ||
      formatHasVideo(entry.channel, entry.format),
  );
}

/**
 * A planned post parked for an unconnected channel: compact slim row below
 * the week's real cards instead of a full-height empty media card; clicking
 * opens the sheet with the full planned brief and connect actions.
 */
export function PiecePlaceholder({
  entry,
  open,
  onOpen,
  today,
}: {
  entry: Entry;
  open: boolean;
  onOpen: () => void;
  today: boolean;
}) {
  return (
    <button
      type="button"
      className={
        open
          ? "cal-card cal-placeholder cal-placeholder-compact card-focus"
          : "cal-card cal-placeholder cal-placeholder-compact"
      }
      onClick={onOpen}
    >
      <span className="cal-compact-lead">
        <ChannelIcon channel={entry.channel} size={15} />
        <span className="cal-compact-title">{entry.title}</span>
      </span>
      <span className="cal-compact-tail">
        <When entry={entry} today={today} />
        <span className="cal-placeholder-cue">
          Connect {channelLabel(entry.channel)} to generate
        </span>
      </span>
    </button>
  );
}

/**
 * A planned post waiting outside the rolling 7-day generation window: shows
 * the planned topic with calm skeleton lines and the exact date it rolls in.
 * Clicking reveals the full brief and an optional "Generate now" button.
 */
export function PieceUpcoming({
  entry,
  generatesOn,
  open,
  onOpen,
  today,
}: {
  entry: Entry;
  generatesOn: string;
  open: boolean;
  onOpen: () => void;
  today: boolean;
}) {
  return (
    <button
      type="button"
      className={
        open
          ? "cal-card cal-placeholder cal-upcoming card-focus"
          : "cal-card cal-placeholder cal-upcoming"
      }
      onClick={onOpen}
    >
      <span className="cal-thumb" aria-hidden="true">
        <ChannelIcon channel={entry.channel} size={26} />
      </span>
      <span className="cal-body">
        <span className="cal-meta">
          <ChannelIcon channel={entry.channel} size={13} />
          {formatName(entry.channel, entry.format)}
          <When entry={entry} today={today} />
        </span>
        <span className="cal-title">{entry.title}</span>
        <span className="cal-placeholder-lines" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="cal-placeholder-cue num">
          Generates{" "}
          {formatDay(generatesOn, {
            weekday: "short",
            day: "numeric",
            month: "short",
          })}
        </span>
      </span>
    </button>
  );
}

/** A piece Cuso is still making: compact loading card, never its unfinished title or empty media box. */
export function PieceInMaking({
  entry,
  today,
  state,
}: {
  entry: Entry;
  today: boolean;
  state: string;
}) {
  const active = state === "Being made";
  return (
    <div className="cal-card cal-making" aria-busy={active || undefined}>
      <span className="cal-body">
        <span className="cal-meta">
          <ChannelIcon channel={entry.channel} size={13} />
          {formatName(entry.channel, entry.format)}
          <When entry={entry} today={today} />
        </span>
        <span className="state">
          {active ? (
            <span className="cal-spinner" aria-hidden="true" />
          ) : (
            <span className="ob-box-dot" aria-hidden="true" />
          )}
          {state}
        </span>
      </span>
    </div>
  );
}

export function PieceCard({
  overview,
  entry,
  media,
  open,
  onOpen,
  waitsFor,
  missingVisual = false,
  today,
}: {
  overview: CmoOverview;
  entry: Entry;
  media?: Media;
  open: boolean;
  onOpen: () => void;
  waitsFor: string | null;
  missingVisual?: boolean;
  /** Goes out today: the day stands on Iris. */
  today: boolean;
}) {
  const picture =
    media?.slides?.[0] ?? (media?.kind === "image" ? media.url : null);
  // Every card leads with the same box, so a row stays even: the picture or
  // video, or the opening words of a post that has neither.
  const visual =
    Boolean(media) ||
    formatHasImage(entry.channel, entry.format) ||
    formatHasVideo(entry.channel, entry.format);
  const words = excerpt(entry);
  // On X the card shows the post as the timeline will; a video keeps its frame.
  // LinkedIn and Facebook posts show as their feeds do.
  const tone = channelTone(entry.channel);
  const postNetwork =
    tone === "x" || tone === "linkedin" || tone === "facebook" ? tone : null;
  const asPost =
    postNetwork !== null && Boolean(words) && media?.kind !== "video";
  const metricsLine =
    entry.status === "published"
      ? postCardMetricsLine(
          overview.postMetrics?.[entry.socialPostId ?? entry.id],
        )
      : null;
  const review = alexaReviewOf(overview, entry);
  const card = (
    <button
      type="button"
      className={open ? "cal-card card-focus" : "cal-card"}
      onClick={onOpen}
    >
      {entry.searchAd ? (
        <SearchAdThumb overview={overview} ad={entry.searchAd} />
      ) : asPost && postNetwork ? (
        <XPostThumb
          overview={overview}
          network={postNetwork}
          words={words}
          picture={picture}
        />
      ) : !visual && words ? (
        <span
          className={`cal-thumb cal-words net-${channelTone(entry.channel)}`}
        >
          <span>{words}</span>
        </span>
      ) : (
        <span className="cal-thumb">
          {picture ? (
            <img src={picture} alt="" loading="lazy" />
          ) : media?.kind === "video" ? (
            <>
              <video
                src={`${media.url}#t=0.1`}
                muted
                playsInline
                preload="metadata"
              />
              <Play size={18} className="cal-play" aria-hidden="true" />
            </>
          ) : (
            <ChannelIcon channel={entry.channel} size={28} />
          )}
          {media?.slides ? (
            <span className="cal-slides num">{media.slides.length}</span>
          ) : null}
        </span>
      )}
      <span className="cal-body">
        <span className="cal-meta">
          <ChannelIcon channel={entry.channel} size={13} />
          {formatName(entry.channel, entry.format)}
          <When entry={entry} today={today} />
        </span>
        {isDailyReactiveEntry(entry) ? (
          <span className="cal-daily-tag">Daily news add</span>
        ) : entry.pillar ? (
          <span className="cal-pillar">{entry.pillar}</span>
        ) : null}
        <span className="cal-title">{entry.title}</span>
        {visual && words && !asPost && !entry.searchAd ? (
          <span className="cal-excerpt">{words}</span>
        ) : null}
        {missingComment(entry) ? (
          <span className="state">
            <StatusDisc status="warn" decorative />
            Live · {entry.channel.toLowerCase() === "x" ? "reply" : "comment"}{" "}
            {entry.firstCommentStatus === "failed"
              ? "failed"
              : entry.firstCommentStatus === "manual"
                ? "missing"
                : "unconfirmed"}
          </span>
        ) : (
          <PieceState
            status={entry.status}
            needsApproval={entry.delivery?.status === "NEEDS_APPROVAL"}
            waitsFor={waitsFor}
            notSent={entry.notSent}
            missingVisual={missingVisual}
          />
        )}
        {metricsLine ? (
          <span className="cal-metrics num">{metricsLine}</span>
        ) : null}
      </span>
    </button>
  );
  return review ? (
    <>
      {card}
      <AlexaBadge review={review} visual={alexaVisualOf(media)} compact />
    </>
  ) : (
    card
  );
}

/** When a piece goes out; today stands on Iris. */
function When({ entry, today }: { entry: Entry; today: boolean }) {
  return (
    <span className={today ? "cal-when cal-when-today num" : "cal-when num"}>
      <Clock size={12} aria-hidden="true" />
      {today
        ? "Today"
        : formatDay(entry.date, { weekday: "short", day: "numeric" })}
      {entry.time ? ` ${entry.time}` : ""}
    </span>
  );
}
