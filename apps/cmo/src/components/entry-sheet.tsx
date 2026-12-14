"use client";

import type { CmoOverview, CmoPostMetrics } from "@sokosumi/core-client";
import {
  cmoShapedVideoTarget,
  cmoVideoShape,
  stripCmoInternalIds,
} from "@sokosumi/utils";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Lightbulb,
  Loader2,
  Maximize2,
  RefreshCw,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useMemo, useState, useTransition } from "react";
import { useEventListener } from "../hooks/effects/use-event-listener";
import { useLoaded } from "../hooks/effects/use-loaded";
import { AGENT_NAME } from "../lib/agent";
import {
  channelLabel,
  formatDay,
  isSocialProvider,
  placementLabel,
} from "../lib/calendar";
import { formatHasImage, formatHasVideo, formatName } from "../lib/channels";
import {
  formatExactCount,
  formatRelativeSync,
  safeExternalHttpUrl,
} from "../lib/metrics-format";
import { BusinessMark, businessDisplayName, handleOf } from "./business-mark";
import { ChannelIcon } from "./channel-icon";
import { CopyButton } from "./copy-button";
import { DraftText } from "./draft-text";
import { withoutLabel } from "./showcases";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];

/** "Instagram", or for a video in another shape "Instagram 4:5". */
function alsoOnLabel(name: string): string {
  const shaped = cmoShapedVideoTarget(name);
  return shaped
    ? `${channelLabel(shaped.channel)} ${cmoVideoShape(shaped.channel, shaped.format)}`
    : channelLabel(name);
}
type Media = CmoOverview["media"][number];

/** Actions available when opening a parked placeholder post. */
export interface ParkedSheetActions {
  /** Total planned posts parked for this channel. */
  channelCount: number;
  /** Starts OAuth for this channel (or opens Channels). */
  onConnect: () => Promise<string | null>;
  /** Opts this channel into generating manual drafts without OAuth. */
  onGenerateManual?: () => Promise<string | null>;
  /** Turns off this channel so its placeholders stay hidden. */
  onTurnOffChannel?: () => Promise<string | null>;
}

/** Actions available when opening a planned post outside the rolling 7-day window. */
export interface UpcomingSheetActions {
  /** YYYY-MM-DD local date when this post rolls into automatic generation. */
  generatesOn: string;
  /** Rolling generation window length in days (e.g. 7). */
  horizonDays: number;
  /** Pulls this post forward into immediate generation. */
  onGenerateNow?: () => Promise<string | null>;
}

/**
 * One planned piece in a side sheet: when and where it goes out, the full
 * text, and why it is in the plan. Wrap it in AnimatePresence.
 */
export function EntrySheet({
  entry,
  media,
  onClose,
  onAsk,
  loadText,
  extra,
  position,
  onPrev,
  onNext,
  openIn,
  overview,
  state,
  onEdit,
  onRegenerateVisual,
  parkedActions,
  upcomingActions,
}: {
  /** Whose post it is; with it a social post shows as it will on its network. */
  overview?: CmoOverview;
  /** Where the post stands ("Scheduled", "Waiting for LinkedIn"). */
  state?: ReactNode;
  /** Saves the owner's own words for the post or file piece; a refusal comes back as text. */
  onEdit?: (text: string) => Promise<string | null>;
  /** Queues a fresh picture or video for this piece; a refusal comes back as text. */
  onRegenerateVisual?: (feedback?: string) => Promise<string | null>;
  /** Set when opening a planned placeholder parked for an unconnected channel. */
  parkedActions?: ParkedSheetActions;
  /** Set when opening a planned post waiting outside the rolling 7-day window. */
  upcomingActions?: UpcomingSheetActions;
  entry: Entry;
  /** The image or video Cuso made for this piece, once he has. */
  media?: Media;
  onClose: () => void;
  /** Sends Cuso a change to this one piece. */
  onAsk?: (text: string) => Promise<void>;
  /** The words of a piece kept in the owner's Files (an article, a newsletter). */
  loadText?: (entryId: string) => Promise<string | null>;
  /** What the owner can do with this piece beyond reading it (launch an ad). */
  extra?: ReactNode;
  /** Where this piece sits among the ones the sheet steps through. */
  position?: { index: number; total: number };
  onPrev?: () => void;
  onNext?: () => void;
  /** Where the piece opens in full, from a sheet on another page ("Open in Calendar"). */
  openIn?: { label: string; onOpen: () => void };
}) {
  const filed = Boolean(entry.fileId && !entry.draft);
  const loadFiledText = useMemo(
    () => (filed && loadText ? () => loadText(entry.id) : null),
    [entry.id, filed, loadText],
  );
  // Stepping to another piece must not show the last one's words.
  const { value: filedText } = useLoaded(loadFiledText, {
    resetOnChange: true,
  });
  const [editedFiled, setEditedFiled] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const draft =
    (editedFiled?.id === entry.id ? editedFiled.text : null) ??
    entry.draft ??
    filedText;
  const canRegenerate = Boolean(
    onRegenerateVisual &&
      entry.status !== "published" &&
      !parkedActions &&
      !upcomingActions &&
      (media ||
        formatHasImage(entry.channel, entry.format) ||
        formatHasVideo(entry.channel, entry.format)),
  );
  useEventListener("window", "keydown", (event) => {
    if (event.key === "Escape") onClose();
    // The arrows step through pieces, except while typing a change.
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    )
      return;
    if (event.key === "ArrowLeft") onPrev?.();
    if (event.key === "ArrowRight") onNext?.();
  });
  return (
    <>
      {/* The sheet's Close button is its one control; the scrim only catches clicks. */}
      <motion.div
        className="sheet-scrim"
        aria-hidden="true"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      />
      <motion.aside
        className="sheet"
        role="dialog"
        aria-label={entry.title}
        initial={{ x: 40, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 40, opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.25, 1, 0.5, 1] as const }}
      >
        <div className="sheet-head">
          <ChannelIcon channel={entry.channel} size={18} />
          <span>
            {channelLabel(entry.channel)} ·{" "}
            {formatName(entry.channel, entry.format)}
            {formatHasVideo(entry.channel, entry.format)
              ? ` · video by ${AGENT_NAME}`
              : media?.slides
                ? ` · ${media.slides.length} images by ${AGENT_NAME}`
                : formatHasImage(entry.channel, entry.format)
                  ? ` · image by ${AGENT_NAME}`
                  : ""}
            {entry.alsoOn?.length
              ? ` · also on ${entry.alsoOn.map(alsoOnLabel).join(", ")}`
              : ""}
          </span>
          {position ? (
            <span className="sheet-steps">
              <button
                type="button"
                className="sheet-close"
                onClick={onPrev}
                disabled={!onPrev}
                aria-label="Previous post"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="note num">
                {position.index + 1} of {position.total}
              </span>
              <button
                type="button"
                className="sheet-close"
                onClick={onNext}
                disabled={!onNext}
                aria-label="Next post"
              >
                <ChevronRight size={16} />
              </button>
            </span>
          ) : null}
          {openIn ? (
            <button
              type="button"
              className="sheet-close"
              onClick={openIn.onOpen}
              aria-label={openIn.label}
              title={openIn.label}
            >
              <Maximize2 size={15} />
            </button>
          ) : null}
          <button
            type="button"
            className="sheet-close"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>
        <p className="note sheet-when">
          <Clock size={13} aria-hidden="true" />
          {formatDay(entry.date, {
            weekday: "long",
            day: "numeric",
            month: "long",
          })}
          {entry.time ? ` at ${entry.time}` : ""}
        </p>
        {entry.pillar ? (
          <span className="cal-pillar">{entry.pillar}</span>
        ) : null}
        <h3 className="sheet-title">{entry.title}</h3>
        {overview && draft && isSocialProvider(entry.channel.toLowerCase()) ? (
          <>
            <PostPreview
              key={entry.id}
              entry={entry}
              media={media}
              text={draft}
              overview={overview}
              state={state}
              onEdit={onEdit}
              onRegenerateVisual={
                canRegenerate ? onRegenerateVisual : undefined
              }
            />
            {entry.status === "published" ? (
              <PostPerformanceStrip
                metrics={overview.postMetrics?.[entry.socialPostId ?? entry.id]}
                fallbackUrl={entry.publishedUrl ?? null}
              />
            ) : null}
          </>
        ) : (
          <>
            {state ? <p className="sheet-state">{state}</p> : null}
            {media?.kind === "video" ? (
              <video
                className="sheet-media"
                src={media.url}
                controls
                playsInline
                preload="metadata"
                aria-label={`Video for ${entry.title}`}
              />
            ) : media?.slides ? (
              <ol
                className="sheet-slides"
                aria-label={`Slides for ${entry.title}`}
              >
                {media.slides.map((slide, index) => (
                  <li key={slide}>
                    <img
                      src={slide}
                      alt={`Slide ${index + 1} of ${media.slides?.length}`}
                    />
                  </li>
                ))}
              </ol>
            ) : media?.kind === "image" ? (
              <img className="sheet-media" src={media.url} alt={entry.title} />
            ) : null}
            {canRegenerate && onRegenerateVisual ? (
              <RegenerateVisualRow
                key={`regen-${entry.id}`}
                supportsNote={!entry.script || Boolean(entry.shortFormat)}
                onRegenerate={onRegenerateVisual}
              />
            ) : null}
            {draft ? (
              <FileDraftPreview
                key={entry.id}
                entry={entry}
                text={draft}
                filed={filed}
                onEdit={
                  onEdit
                    ? async (next) => {
                        const error = await onEdit(next);
                        if (!error)
                          setEditedFiled({ id: entry.id, text: next });
                        return error;
                      }
                    : undefined
                }
              />
            ) : filed ? (
              <p className="note">Opening it from your Files…</p>
            ) : parkedActions ? (
              <ParkedPanel
                entry={entry}
                actions={parkedActions}
                onClose={onClose}
              />
            ) : upcomingActions ? (
              <UpcomingPanel
                entry={entry}
                actions={upcomingActions}
                onClose={onClose}
              />
            ) : (
              <>
                {entry.hook ? (
                  <p className="sheet-hook">“{withoutLabel(entry.hook)}”</p>
                ) : null}
                {entry.brief ? <p>{stripCmoInternalIds(entry.brief)}</p> : null}
                <p className="note">
                  {AGENT_NAME} makes it with the rest of the month once you
                  subscribe.
                </p>
              </>
            )}
          </>
        )}
        {extra}
        {entry.why ? (
          <div className="sheet-why">
            <Lightbulb size={15} aria-hidden="true" />
            <p>{entry.why}</p>
          </div>
        ) : null}
        {/* A post already out or not generated yet does not ask for edits. */}
        {onAsk &&
        entry.status !== "published" &&
        !parkedActions &&
        !upcomingActions ? (
          <ChangePiece entry={entry} onAsk={onAsk} />
        ) : null}
      </motion.aside>
    </>
  );
}

function PostPerformanceStrip({
  metrics,
  fallbackUrl,
}: {
  metrics?: CmoPostMetrics;
  fallbackUrl: string | null;
}) {
  const counters: Array<{ label: string; value: number }> = [];
  if (metrics) {
    if (metrics.views !== null)
      counters.push({ label: "Views", value: metrics.views });
    if (metrics.likes !== null)
      counters.push({ label: "Likes", value: metrics.likes });
    if (metrics.comments !== null)
      counters.push({ label: "Comments", value: metrics.comments });
    if (metrics.shares !== null)
      counters.push({ label: "Shares", value: metrics.shares });
    if (metrics.saves !== null)
      counters.push({ label: "Saves", value: metrics.saves });
    if (metrics.clicks !== null)
      counters.push({ label: "Clicks", value: metrics.clicks });
  }
  const syncLabel = formatRelativeSync(metrics?.fetchedAt);
  const liveUrl = safeExternalHttpUrl(metrics?.publishedUrl ?? fallbackUrl);

  return (
    <section className="post-perf" aria-label="Post performance">
      <div className="post-perf-head">
        <span className="label">Performance</span>
        {syncLabel ? <span className="note num">{syncLabel}</span> : null}
        <span className="sp" />
        {liveUrl ? (
          <a
            className="post-perf-link"
            href={liveUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            View live post
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        ) : null}
      </div>
      {counters.length > 0 ? (
        <dl className="post-perf-grid">
          {counters.map((item) => (
            <div key={item.label} className="post-perf-item">
              <dt className="note">{item.label}</dt>
              <dd className="num">{formatExactCount(item.value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="note">Numbers arrive after the daily sync</p>
      )}
    </section>
  );
}

function ParkedPanel({
  entry,
  actions,
  onClose,
}: {
  entry: Entry;
  actions: ParkedSheetActions;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<"connect" | "manual" | "dismiss" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const network = channelLabel(entry.channel);
  const count = actions.channelCount;
  const noun = count === 1 ? "post" : "posts";

  async function run(
    kind: "connect" | "manual" | "dismiss",
    work: () => Promise<string | null>,
    closeOnSuccess = false,
  ) {
    if (busy) return;
    setBusy(kind);
    setError(null);
    try {
      const refusal = await work();
      if (refusal) {
        setError(refusal);
        setBusy(null);
        return;
      }
      setBusy(null);
      if (closeOnSuccess) onClose();
    } catch {
      setError("That did not go through. Try again.");
      setBusy(null);
    }
  }

  return (
    <>
      {entry.hook ? (
        <p className="sheet-hook">“{withoutLabel(entry.hook)}”</p>
      ) : null}
      {entry.brief ? <p>{stripCmoInternalIds(entry.brief)}</p> : null}
      <div className="sheet-parked">
        <p className="sheet-parked-title">Not generated yet</p>
        <p className="note">
          No credits spent on this channel yet. Connect {network} and{" "}
          {AGENT_NAME} writes and creates{" "}
          {count === 1
            ? `this ${network} post`
            : `all ${count} ${network} ${noun}`}
          .
        </p>
        <div className="sheet-parked-actions">
          <button
            type="button"
            className="button"
            disabled={busy !== null}
            onClick={() => void run("connect", actions.onConnect)}
          >
            {busy === "connect" ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : null}
            Connect {network}
          </button>
        </div>
        {actions.onGenerateManual || actions.onTurnOffChannel ? (
          <div className="sheet-parked-more">
            {actions.onGenerateManual ? (
              <button
                type="button"
                className="button button-ghost button-small"
                disabled={busy !== null}
                onClick={() =>
                  void run(
                    "manual",
                    actions.onGenerateManual ?? (async () => null),
                    true,
                  )
                }
              >
                {busy === "manual" ? "Starting…" : "Generate as manual drafts"}
              </button>
            ) : null}
            {actions.onTurnOffChannel ? (
              <button
                type="button"
                className="button button-ghost button-small"
                disabled={busy !== null}
                onClick={() =>
                  void run(
                    "dismiss",
                    actions.onTurnOffChannel ?? (async () => null),
                    true,
                  )
                }
              >
                {busy === "dismiss" ? "Turning off…" : `Turn off ${network}`}
              </button>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <p className="alert" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </>
  );
}

function UpcomingPanel({
  entry,
  actions,
  onClose,
}: {
  entry: Entry;
  actions: UpcomingSheetActions;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const when = formatDay(actions.generatesOn, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

  async function handleGenerateNow() {
    if (busy || !actions.onGenerateNow) return;
    setBusy(true);
    setError(null);
    try {
      const refusal = await actions.onGenerateNow();
      if (refusal) {
        setError(refusal);
        setBusy(false);
        return;
      }
      setBusy(false);
      onClose();
    } catch {
      setError("Could not start generating this post. Try again.");
      setBusy(false);
    }
  }

  return (
    <>
      {entry.hook ? (
        <p className="sheet-hook">“{withoutLabel(entry.hook)}”</p>
      ) : null}
      {entry.brief ? <p>{stripCmoInternalIds(entry.brief)}</p> : null}
      <div className="sheet-parked">
        <p className="sheet-parked-title">Generates {when}</p>
        <p className="note">
          {AGENT_NAME} writes and renders posts {actions.horizonDays} days ahead
          so they stay fresh with your latest news, feedback, and results. No
          credits have been spent on this post yet.
        </p>
        {actions.onGenerateNow ? (
          <div className="sheet-parked-actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void handleGenerateNow()}
            >
              {busy ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              {busy ? "Starting…" : "Generate now"}
            </button>
          </div>
        ) : null}
        {error ? (
          <p className="alert" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </>
  );
}

function PieceMedia({ entry, media }: { entry: Entry; media?: Media }) {
  if (media?.kind === "video") {
    return (
      <video
        className="post-media"
        src={media.url}
        controls
        playsInline
        preload="metadata"
        aria-label={`Video for ${entry.title}`}
      />
    );
  }
  if (media?.slides) {
    return (
      <ol className="sheet-slides" aria-label={`Slides for ${entry.title}`}>
        {media.slides.map((slide, index) => (
          <li key={slide}>
            <img
              src={slide}
              alt={`Slide ${index + 1} of ${media.slides?.length}`}
            />
          </li>
        ))}
      </ol>
    );
  }
  return media?.kind === "image" ? (
    <img className="post-media" src={media.url} alt={entry.title} />
  ) : null;
}

/**
 * A social post as it will look on its network: who posts it, the words,
 * then the picture or video (Instagram leads with the picture). The owner
 * can rewrite the words in place; Core checks and saves them.
 */
function PostPreview({
  entry,
  media,
  text,
  overview,
  state,
  onEdit,
  onRegenerateVisual,
}: {
  entry: Entry;
  media?: Media;
  text: string;
  overview: CmoOverview;
  state?: ReactNode;
  onEdit?: (text: string) => Promise<string | null>;
  onRegenerateVisual?: (feedback?: string) => Promise<string | null>;
}) {
  const channel = entry.channel.toLowerCase();
  const [editing, setEditing] = useState(false);
  const [prevText, setPrevText] = useState(text);
  const [words, setWords] = useState(text);
  const [refusal, setRefusal] = useState<string | null>(null);
  // The words last saved here: "Saved." shows while the post holds them.
  const [savedText, setSavedText] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const [regenBusy, startRegen] = useTransition();
  const [regenQueued, setRegenQueued] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);
  const [regenNoteOpen, setRegenNoteOpen] = useState(false);
  const [regenNote, setRegenNote] = useState("");
  const supportsRegenNote = !entry.script || Boolean(entry.shortFormat);
  // Stepping to another post, or a save, shows that post's own words.
  if (prevText !== text) {
    setPrevText(text);
    setWords(text);
    setEditing(false);
    setRefusal(null);
  }
  const pictureFirst = channel === "instagram";
  const picture = <PieceMedia entry={entry} media={media} />;
  return (
    <div className="post-wrap">
      <article
        className="post"
        aria-label={`Post for ${channelLabel(channel)}`}
      >
        <header className="post-head">
          <BusinessMark overview={overview} size={36} />
          <span className="post-who">
            <b>{businessDisplayName(overview)}</b>
            <span className="note">
              @{handleOf(overview, channel)} ·{" "}
              {formatDay(entry.date, { day: "numeric", month: "short" })}
              {entry.time ? `, ${entry.time}` : ""}
            </span>
          </span>
          <ChannelIcon channel={channel} size={18} />
        </header>
        {pictureFirst ? picture : null}
        {editing ? (
          <div key={text} className="field">
            <label htmlFor={`post-text-${entry.id}`}>Post text</label>
            <textarea
              id={`post-text-${entry.id}`}
              rows={8}
              value={words}
              disabled={saving}
              onChange={(event) => setWords(event.target.value)}
            />
          </div>
        ) : (
          <div className="post-text">
            <DraftText text={text} title={entry.title} />
          </div>
        )}
        {pictureFirst ? null : picture}
      </article>
      <div className="post-foot">
        {state}
        <span className="sp" />
        {editing ? (
          <>
            <button
              type="button"
              className="button button-small"
              disabled={saving || !words.trim() || words.trim() === text.trim()}
              onClick={() =>
                startSaving(async () => {
                  const error = await onEdit?.(words.trim()).catch(
                    () => "That didn't go through. Try again.",
                  );
                  setRefusal(error ?? null);
                  if (!error) {
                    setSavedText(words.trim());
                    setEditing(false);
                  }
                })
              }
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={saving}
              onClick={() => {
                setWords(text);
                setRefusal(null);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            <CopyButton key={text} text={text} label="Copy post" />
            {savedText === text.trim() ? (
              <span className="note" role="status">
                Saved.
              </span>
            ) : null}
            {onRegenerateVisual ? (
              <>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={regenBusy}
                  onClick={() => {
                    const pendingNote =
                      supportsRegenNote && regenNoteOpen
                        ? regenNote.trim() || undefined
                        : undefined;
                    setRegenError(null);
                    setRegenQueued(false);
                    startRegen(async () => {
                      const error = await onRegenerateVisual(pendingNote).catch(
                        () => "That didn't go through. Try again.",
                      );
                      if (error) setRegenError(error);
                      else {
                        setRegenQueued(true);
                        setRegenNoteOpen(false);
                        setRegenNote("");
                      }
                    });
                  }}
                >
                  {regenBusy ? (
                    <Loader2 size={13} className="spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw size={13} aria-hidden="true" />
                  )}
                  {regenBusy ? "Starting…" : "Regenerate visual"}
                </button>
                {supportsRegenNote ? (
                  <button
                    type="button"
                    className="button button-ghost button-small"
                    aria-expanded={regenNoteOpen}
                    disabled={regenBusy}
                    onClick={() => {
                      setRegenError(null);
                      setRegenNoteOpen((open) => !open);
                    }}
                  >
                    With note
                  </button>
                ) : null}
              </>
            ) : null}
            {onEdit ? (
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setEditing(true)}
              >
                Edit text
              </button>
            ) : null}
          </>
        )}
      </div>
      {entry.firstComment ? (
        <section className="post">
          <div className="post-foot">
            <b>{channel === "x" ? "First reply" : "First comment"}</b>
            <span className="sp" />
            <CopyButton
              key={entry.firstComment}
              label={channel === "x" ? "Copy reply" : "Copy comment"}
              text={entry.firstComment}
            />
          </div>
          <div className="post-text txt">{entry.firstComment}</div>
        </section>
      ) : null}
      {entry.trackedLinks?.map((link, index) => {
        const placement = placementLabel(link.placement, channel);
        return (
          <div key={link.utmContent} className="stack-sm">
            <div className="post-foot">
              <span className="note">
                {placement} · Link {index + 1}
              </span>
              <span className="sp" />
              <CopyButton
                key={link.url}
                text={link.url}
                label="Copy tracked link"
                detail={`${index + 1} for ${placement}`}
              />
            </div>
            {link.placement === "bio" ? (
              <div className="post-text note">{link.url}</div>
            ) : null}
          </div>
        );
      })}
      {onRegenerateVisual && supportsRegenNote && regenNoteOpen && !editing ? (
        <form
          className="sheet-change"
          onSubmit={(event) => {
            event.preventDefault();
            const note = regenNote.trim();
            setRegenError(null);
            setRegenQueued(false);
            startRegen(async () => {
              const error = await onRegenerateVisual(note || undefined).catch(
                () => "That didn't go through. Try again.",
              );
              if (error) setRegenError(error);
              else {
                setRegenQueued(true);
                setRegenNoteOpen(false);
                setRegenNote("");
              }
            });
          }}
        >
          <label className="label" htmlFor={`regen-note-${entry.id}`}>
            What should change? (optional)
          </label>
          <div className="sheet-change-row">
            <input
              id={`regen-note-${entry.id}`}
              className="sheet-change-input"
              value={regenNote}
              onChange={(event) => setRegenNote(event.target.value)}
              placeholder="e.g. Darker background, less text"
              maxLength={400}
              disabled={regenBusy}
            />
            <button
              type="submit"
              className="button button-secondary button-small"
              disabled={regenBusy}
            >
              {regenBusy ? "Starting…" : "Remake"}
            </button>
          </div>
        </form>
      ) : null}
      {regenQueued ? (
        <p className="note" role="status">
          Making a fresh visual. Scheduled posts wait as drafts until it
          finishes.
        </p>
      ) : null}
      {regenError ? (
        <p className="note" role="alert">
          {regenError}
        </p>
      ) : null}
      {refusal ? (
        <p className="note" role="alert">
          {refusal}
        </p>
      ) : null}
    </div>
  );
}

/** Inline view and Markdown editor for non-social pieces kept in Files. */
function FileDraftPreview({
  entry,
  text,
  filed,
  onEdit,
}: {
  entry: Entry;
  text: string;
  filed: boolean;
  onEdit?: (text: string) => Promise<string | null>;
}) {
  const [editing, setEditing] = useState(false);
  const [prevText, setPrevText] = useState(text);
  const [words, setWords] = useState(text);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  if (prevText !== text) {
    setPrevText(text);
    setWords(text);
    setEditing(false);
    setRefusal(null);
  }

  return (
    <div className="post-wrap">
      <div className="sheet-draft">
        {editing ? (
          <div key={text} className="field">
            <label htmlFor={`file-text-${entry.id}`}>Draft text</label>
            <textarea
              id={`file-text-${entry.id}`}
              rows={12}
              value={words}
              disabled={saving}
              onChange={(event) => setWords(event.target.value)}
            />
          </div>
        ) : (
          <>
            <DraftText text={text} title={entry.title} />
            {filed ? (
              <p className="note">
                In your Files, ready to paste, launch or send.
              </p>
            ) : null}
          </>
        )}
      </div>
      {onEdit ? (
        <div className="post-foot">
          <span className="sp" />
          {editing ? (
            <>
              <button
                type="button"
                className="button button-small"
                disabled={
                  saving || !words.trim() || words.trim() === text.trim()
                }
                onClick={() =>
                  startSaving(async () => {
                    const error = await onEdit(words.trim()).catch(
                      () => "That didn't go through. Try again.",
                    );
                    setRefusal(error ?? null);
                    if (!error) {
                      setSavedText(words.trim());
                      setEditing(false);
                    }
                  })
                }
              >
                {saving ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={saving}
                onClick={() => {
                  setWords(text);
                  setRefusal(null);
                  setEditing(false);
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              {savedText === text.trim() ? (
                <span className="note" role="status">
                  Saved.
                </span>
              ) : null}
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setEditing(true)}
              >
                Edit text
              </button>
            </>
          )}
        </div>
      ) : null}
      {refusal ? (
        <p className="note" role="alert">
          {refusal}
        </p>
      ) : null}
    </div>
  );
}

/** One-click regenerate action for non-social pieces that carry media. */
function RegenerateVisualRow({
  onRegenerate,
  supportsNote = true,
}: {
  onRegenerate: (feedback?: string) => Promise<string | null>;
  supportsNote?: boolean;
}) {
  const [busy, startRegen] = useTransition();
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  function run(feedback?: string) {
    setError(null);
    setQueued(false);
    startRegen(async () => {
      const refusal = await onRegenerate(feedback).catch(
        () => "That didn't go through. Try again.",
      );
      if (refusal) setError(refusal);
      else {
        setQueued(true);
        setNoteOpen(false);
        setNote("");
      }
    });
  }
  return (
    <div className="post-wrap">
      <div className="post-foot">
        <span className="sp" />
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={busy}
          onClick={() =>
            run(supportsNote && noteOpen ? note.trim() || undefined : undefined)
          }
        >
          {busy ? (
            <Loader2 size={13} className="spin" aria-hidden="true" />
          ) : (
            <RefreshCw size={13} aria-hidden="true" />
          )}
          {busy ? "Starting…" : "Regenerate visual"}
        </button>
        {supportsNote ? (
          <button
            type="button"
            className="button button-ghost button-small"
            aria-expanded={noteOpen}
            disabled={busy}
            onClick={() => {
              setError(null);
              setNoteOpen((open) => !open);
            }}
          >
            With note
          </button>
        ) : null}
      </div>
      {supportsNote && noteOpen ? (
        <form
          className="sheet-change"
          onSubmit={(event) => {
            event.preventDefault();
            run(note.trim() || undefined);
          }}
        >
          <label className="label" htmlFor="regen-note-file">
            What should change? (optional)
          </label>
          <div className="sheet-change-row">
            <input
              id="regen-note-file"
              className="sheet-change-input"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="e.g. Darker background, less text"
              maxLength={400}
              disabled={busy}
            />
            <button
              type="submit"
              className="button button-secondary button-small"
              disabled={busy}
            >
              {busy ? "Starting…" : "Remake"}
            </button>
          </div>
        </form>
      ) : null}
      {queued ? (
        <p className="note" role="status">
          Making a fresh visual. Scheduled posts wait as drafts until it
          finishes.
        </p>
      ) : null}
      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** One line to Cuso about this piece; he changes it and reschedules it. */
function ChangePiece({
  entry,
  onAsk,
}: {
  entry: Entry;
  onAsk: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sending, startSending] = useTransition();
  if (sent)
    return (
      <p className="note sheet-sent">
        Sent. {AGENT_NAME} changes it and tells you in the chat.
      </p>
    );
  return (
    <form
      className="sheet-change"
      onSubmit={(event) => {
        event.preventDefault();
        const request = text.trim();
        if (!request) return;
        startSending(async () => {
          setFailed(false);
          try {
            await onAsk(
              `Change this post: "${entry.title}" (${entry.channel}, ${entry.date}, id ${entry.id}). ${request}`,
            );
            setSent(true);
          } catch {
            setFailed(true);
          }
        });
      }}
    >
      <label className="label" htmlFor={`change-${entry.id}`}>
        Change this post
      </label>
      <div className="sheet-change-row">
        <input
          id={`change-${entry.id}`}
          className="sheet-change-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="e.g. “Make it shorter and lead with the price”"
          maxLength={500}
          disabled={sending}
        />
        <button
          type="submit"
          className="button button-small"
          disabled={sending || !text.trim()}
        >
          {sending ? (
            <Loader2 size={14} className="spin" aria-hidden="true" />
          ) : null}
          Send
        </button>
      </div>
      {failed ? (
        <p className="note" role="alert">
          That didn't send. Try again.
        </p>
      ) : null}
    </form>
  );
}
