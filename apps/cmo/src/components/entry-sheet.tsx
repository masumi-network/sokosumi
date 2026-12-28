"use client";

import type { CmoOverview, CmoPostMetrics } from "@sokosumi/core-client";
import {
  cmoShapedVideoTarget,
  cmoVideoShape,
  stripCmoInternalIds,
} from "@sokosumi/utils";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Lightbulb,
  Loader2,
  Maximize2,
  MessageSquare,
  RefreshCw,
  Send,
  X,
} from "lucide-react";
import * as motionReact from "motion/react";
import {
  type ReactNode,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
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
import {
  AlexaBadge,
  type AlexaReview,
  alexaReviewOf,
  alexaVisualOf,
} from "./alexa-badge";
import {
  isVerticalVideoPreview,
  NativePostPreview,
} from "./app/native-post-preview";
import { ChannelIcon } from "./channel-icon";
import { CopyButton } from "./copy-button";
import { CusoFace } from "./cuso";
import { DraftText } from "./draft-text";
import { withoutLabel } from "./showcases";

const { motion } = motionReact;

// Safe read for tests that partially mock `motion/react` without `useIsPresent`.
const useSheetPresent: () => boolean = (() => {
  try {
    return typeof motionReact.useIsPresent === "function"
      ? motionReact.useIsPresent
      : () => true;
  } catch {
    return () => true;
  }
})();

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
type Media = CmoOverview["media"][number];

/** "Instagram", or for a video in another shape "Instagram 4:5". */
function alsoOnLabel(name: string): string {
  const shaped = cmoShapedVideoTarget(name);
  return shaped
    ? `${channelLabel(shaped.channel)} ${cmoVideoShape(shaped.channel, shaped.format)}`
    : channelLabel(name);
}

function downloadUrlFor(media?: Media): string | null {
  if (!media) return null;
  return media.slides?.[0] ?? media.url ?? null;
}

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
 * Centered post detail popup modal: native platform preview on the left,
 * details/editing/actions rail on the right, and a corner Cuso quick-chat
 * launcher for fast revisions. Wrap in AnimatePresence.
 */
export function EntrySheet({
  entry,
  media,
  onClose,
  onAsk,
  onOpenChat,
  loadText,
  extra,
  position,
  onPrev,
  onNext,
  openIn,
  overview,
  state,
  onEdit,
  onApprove,
  onRegenerateVisual,
  parkedActions,
  upcomingActions,
  byHand,
}: {
  /** The owner posts this one himself: his post-it block replaces the action row. */
  byHand?: ReactNode;
  /** Whose post it is; with it a social post or newsletter renders in its native preview. */
  overview?: CmoOverview;
  /** Where the post stands ("Scheduled", "Waiting for LinkedIn"). */
  state?: ReactNode;
  /** Saves the owner's own words for the post or file piece; a refusal comes back as text. */
  onEdit?: (text: string) => Promise<string | null>;
  /** Approves a post waiting for owner OK; a refusal comes back as text. */
  onApprove?: () => Promise<string | null>;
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
  /** Navigates to the full Chat view after sending a quick-chat message. */
  onOpenChat?: () => void;
  /** The words of a piece kept in the owner's Files (an article, a newsletter). */
  loadText?: (entryId: string) => Promise<string | null>;
  /** What the owner can do with this piece beyond reading it (launch an ad, pause). */
  extra?: ReactNode;
  /** Where this piece sits among the ones the modal steps through. */
  position?: { index: number; total: number };
  onPrev?: () => void;
  onNext?: () => void;
  /** Where the piece opens in full, from a preview on another page ("Open in Calendar"). */
  openIn?: { label: string; onOpen: () => void };
}) {
  const channel = entry.channel.toLowerCase();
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
  const hasNativeStage = Boolean(
    overview &&
      draft &&
      !parkedActions &&
      !upcomingActions &&
      (isSocialProvider(channel) || channel === "newsletter"),
  );
  const canCornerChat = Boolean(
    onAsk && entry.status !== "published" && !parkedActions && !upcomingActions,
  );
  const isPresent = useSheetPresent();
  const [prevEntryId, setPrevEntryId] = useState(entry.id);
  const [prevPresent, setPrevPresent] = useState(isPresent);
  const [quickChatOpen, setQuickChatOpen] = useState(false);
  // The sheet stays mounted while it fades out. Until it is gone it takes no
  // press and no key, so the next press reaches the page under it. If the user
  // reopens the same card mid-exit, AnimatePresence flips `isPresent` back to
  // true and we clear `closing` so the reopened modal stays interactive.
  const [closing, setClosing] = useState(false);
  if (prevEntryId !== entry.id) {
    setPrevEntryId(entry.id);
    setQuickChatOpen(false);
    setClosing(false);
  }
  if (prevPresent !== isPresent) {
    setPrevPresent(isPresent);
    if (isPresent) setClosing(false);
  }
  const close = () => {
    setClosing(true);
    onClose();
  };
  const isLeaving = !isPresent || closing;
  const leaving = isLeaving ? { pointerEvents: "none" as const } : undefined;
  const review = alexaReviewOf(overview, entry);
  useEventListener("window", "keydown", (event) => {
    if (isLeaving) return;
    if (event.key === "Escape") {
      if (quickChatOpen && canCornerChat) {
        setQuickChatOpen(false);
        return;
      }
      close();
      return;
    }
    // The arrows step through pieces, except while typing a change.
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (event.key === "ArrowLeft") onPrev?.();
    if (event.key === "ArrowRight") onNext?.();
  });

  const handleEditSave = onEdit
    ? async (next: string) => {
        const error = await onEdit(next);
        if (!error && filed) {
          setEditedFiled({ id: entry.id, text: next });
        }
        return error;
      }
    : undefined;

  return (
    <>
      {/* The modal's Close button is its one control; the scrim only catches clicks. */}
      <motion.div
        className="sheet-scrim"
        aria-hidden="true"
        style={leaving}
        onClick={close}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      />
      <div className="entry-modal-stage">
        <motion.aside
          className={
            hasNativeStage
              ? "sheet entry-modal entry-modal-wide"
              : "sheet entry-modal"
          }
          role="dialog"
          aria-modal="true"
          aria-label={entry.title}
          style={leaving}
          initial={{ opacity: 0, scale: 0.97, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.97, y: 12 }}
          transition={{ duration: 0.2, ease: [0.25, 1, 0.5, 1] as const }}
        >
          <div className="sheet-head entry-modal-head">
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
              onClick={close}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          {hasNativeStage && overview && draft ? (
            <NativeModalWorkspace
              key={entry.id}
              entry={entry}
              media={media}
              text={draft}
              overview={overview}
              state={state}
              review={review}
              extra={extra}
              onEdit={handleEditSave}
              onApprove={onApprove}
              onRegenerateVisual={
                canRegenerate ? onRegenerateVisual : undefined
              }
              byHand={byHand}
            />
          ) : (
            <div className="entry-modal-single">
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
              {state ? <p className="sheet-state">{state}</p> : null}
              {review ? (
                <AlexaBadge review={review} visual={alexaVisualOf(media)} />
              ) : null}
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
                <img
                  className="sheet-media"
                  src={media.url}
                  alt={entry.title}
                />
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
                  onEdit={handleEditSave}
                />
              ) : filed ? (
                <p className="note">Opening it from your Files…</p>
              ) : parkedActions ? (
                <ParkedPanel
                  entry={entry}
                  actions={parkedActions}
                  onClose={close}
                />
              ) : upcomingActions ? (
                <UpcomingPanel
                  entry={entry}
                  actions={upcomingActions}
                  onClose={close}
                />
              ) : (
                <>
                  {entry.hook ? (
                    <p className="sheet-hook">“{withoutLabel(entry.hook)}”</p>
                  ) : null}
                  {entry.brief ? (
                    <p>{stripCmoInternalIds(entry.brief)}</p>
                  ) : null}
                  <p className="note">
                    {AGENT_NAME} makes it with the rest of the month once you
                    subscribe.
                  </p>
                </>
              )}
              {extra}
              {entry.why ? (
                <div className="sheet-why">
                  <Lightbulb size={15} aria-hidden="true" />
                  <p>{entry.why}</p>
                </div>
              ) : null}
            </div>
          )}

          {canCornerChat && onAsk ? (
            <CusoCornerChat
              key={`cuso-chat-${entry.id}`}
              entry={entry}
              hasVisual={Boolean(
                media ||
                  formatHasImage(entry.channel, entry.format) ||
                  formatHasVideo(entry.channel, entry.format),
              )}
              open={quickChatOpen}
              onToggle={() => setQuickChatOpen((prev) => !prev)}
              onClose={() => setQuickChatOpen(false)}
              onAsk={onAsk}
              onOpenChat={
                onOpenChat
                  ? () => {
                      setQuickChatOpen(false);
                      close();
                      onOpenChat();
                    }
                  : undefined
              }
            />
          ) : null}
        </motion.aside>
      </div>
    </>
  );
}

/**
 * Two-column centered workspace: authentic native platform preview on the left
 * (staying mounted during inline edits so videos never reset) and details,
 * editing, copy, download, regenerate, and links rail on the right.
 */
function NativeModalWorkspace({
  entry,
  media,
  text,
  overview,
  state,
  review,
  extra,
  onEdit,
  onApprove,
  onRegenerateVisual,
  byHand,
}: {
  entry: Entry;
  media?: Media;
  text: string;
  overview: CmoOverview;
  state?: ReactNode;
  review: AlexaReview | null;
  extra?: ReactNode;
  byHand?: ReactNode;
  onEdit?: (text: string) => Promise<string | null>;
  onApprove?: () => Promise<string | null>;
  onRegenerateVisual?: (feedback?: string) => Promise<string | null>;
}) {
  const channel = entry.channel.toLowerCase();
  const [editing, setEditing] = useState(false);
  const [prevText, setPrevText] = useState(text);
  const [words, setWords] = useState(text);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const [approving, startApproving] = useTransition();
  const [approved, setApproved] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [regenBusy, startRegen] = useTransition();
  const [regenQueued, setRegenQueued] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);
  const [regenNoteOpen, setRegenNoteOpen] = useState(false);
  const [regenNote, setRegenNote] = useState("");
  const supportsRegenNote = !entry.script || Boolean(entry.shortFormat);
  const downloadUrl = downloadUrlFor(media);
  // A 9:16 player shows two lines of the caption; the rail holds all of it.
  const vertical = isVerticalVideoPreview(entry, media);

  // Stepping to another post, or a save, syncs the editor words cleanly.
  if (prevText !== text) {
    setPrevText(text);
    setWords(text);
    setEditing(false);
    setRefusal(null);
  }

  return (
    <div className="entry-modal-body">
      <div className="entry-modal-preview-col">
        <NativePostPreview
          entry={entry}
          media={media}
          text={editing ? words : text}
          overview={overview}
          regenerating={regenBusy || regenQueued}
        />
      </div>

      <div className="entry-modal-rail">
        <div className="entry-modal-meta">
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
          {state ? <div className="sheet-state">{state}</div> : null}
        </div>

        {editing ? (
          <div key={text} className="field entry-modal-editor">
            <label htmlFor={`post-text-${entry.id}`}>Post text</label>
            <textarea
              id={`post-text-${entry.id}`}
              rows={8}
              value={words}
              disabled={saving}
              onChange={(event) => setWords(event.target.value)}
            />
          </div>
        ) : null}
        {review ? (
          <AlexaBadge review={review} visual={alexaVisualOf(media)} />
        ) : null}
        {entry.status === "published" && isSocialProvider(channel) ? (
          <PostPerformanceStrip
            metrics={overview.postMetrics?.[entry.socialPostId ?? entry.id]}
            fallbackUrl={entry.publishedUrl ?? null}
            byOwner={entry.postedBy === "owner"}
          />
        ) : null}

        {byHand ? (
          byHand
        ) : (
          <div className="post-foot entry-modal-actions">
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
                {onApprove && !approved ? (
                  <button
                    type="button"
                    className="button button-small"
                    disabled={approving}
                    onClick={() => {
                      setApproveError(null);
                      startApproving(async () => {
                        const error = await onApprove().catch(
                          () => "Could not approve this post. Try again.",
                        );
                        if (error) setApproveError(error);
                        else setApproved(true);
                      });
                    }}
                  >
                    {approving ? (
                      <Loader2 size={13} className="spin" aria-hidden="true" />
                    ) : (
                      <Check size={13} aria-hidden="true" />
                    )}
                    {approving ? "Approving…" : "Approve"}
                  </button>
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
                <CopyButton key={text} text={text} label="Copy post" />
                {downloadUrl ? (
                  <a
                    className="button button-secondary button-small"
                    href={downloadUrl}
                    download
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Download size={13} aria-hidden="true" />
                    Download
                  </a>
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
                          const error = await onRegenerateVisual(
                            pendingNote,
                          ).catch(() => "That didn't go through. Try again.");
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
                        <Loader2
                          size={13}
                          className="spin"
                          aria-hidden="true"
                        />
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
                {savedText === text.trim() ? (
                  <span className="note" role="status">
                    Saved.
                  </span>
                ) : null}
              </>
            )}
          </div>
        )}

        {approved ? (
          <p className="note" role="status">
            Approved. Scheduled to go out.
          </p>
        ) : null}
        {approveError ? (
          <p className="note" role="alert">
            {approveError}
          </p>
        ) : null}

        {onRegenerateVisual &&
        supportsRegenNote &&
        regenNoteOpen &&
        !editing ? (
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

        {vertical && !editing && text.trim() ? (
          <section className="entry-modal-block entry-modal-caption">
            <b>Caption</b>
            <div className="post-text">
              <DraftText text={text} title={entry.title} />
            </div>
          </section>
        ) : null}

        {entry.firstComment ? (
          <section className="entry-modal-block">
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

        {extra ? <div className="entry-modal-extra">{extra}</div> : null}

        {entry.why ? (
          <div className="sheet-why">
            <Lightbulb size={15} aria-hidden="true" />
            <p>{entry.why}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Compact corner Cuso quick-chat launcher & inline popover inside the post
 * modal: sends scoped edit requests through the existing Cuso chat seam.
 */
function CusoCornerChat({
  entry,
  hasVisual,
  open,
  onToggle,
  onClose,
  onAsk,
  onOpenChat,
}: {
  entry: Entry;
  hasVisual: boolean;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onAsk: (text: string) => Promise<void>;
  onOpenChat?: () => void;
}) {
  const [text, setText] = useState("");
  const [sentRequest, setSentRequest] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [sending, startSending] = useTransition();
  const sendingRef = useRef(false);
  const panelId = useId();
  const inputId = useId();

  const suggestions = hasVisual
    ? ["Sharpen the hook", "Make it shorter", "Change the visual"]
    : ["Sharpen the hook", "Make it shorter", "Add stronger proof"];

  function send(raw: string) {
    const request = raw.trim();
    if (!request || sending || sendingRef.current) return;
    sendingRef.current = true;
    startSending(async () => {
      setFailed(false);
      try {
        await onAsk(
          `Change this post: "${entry.title}" (${entry.channel}, ${entry.date}, id ${entry.id}). ${request}`,
        );
        setSentRequest(request);
        setText("");
      } catch {
        setFailed(true);
      } finally {
        sendingRef.current = false;
      }
    });
  }

  return (
    <div className="cuso-corner">
      {open ? (
        <section
          id={panelId}
          className="cuso-corner-pop"
          aria-label={`Quick chat with ${AGENT_NAME}`}
        >
          <div className="cuso-corner-head">
            <CusoFace size={26} />
            <span className="cuso-corner-title">
              <b>Ask {AGENT_NAME}</b>
              <span className="note">
                {channelLabel(entry.channel)} ·{" "}
                {formatDay(entry.date, { day: "numeric", month: "short" })}
              </span>
            </span>
            <button
              type="button"
              className="sheet-close"
              onClick={onClose}
              aria-label={`Close ${AGENT_NAME} quick chat`}
            >
              <X size={14} />
            </button>
          </div>

          {sentRequest ? (
            <div className="cuso-corner-sent" role="status">
              <p className="note">
                Sent to {AGENT_NAME}: &ldquo;{sentRequest}&rdquo;. He will
                update this post and reply in Chat.
              </p>
              <div className="cuso-corner-sent-actions">
                {onOpenChat ? (
                  <button
                    type="button"
                    className="button button-small"
                    onClick={onOpenChat}
                  >
                    <MessageSquare size={13} aria-hidden="true" />
                    Open Chat
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button button-ghost button-small"
                  onClick={() => setSentRequest(null)}
                >
                  Ask another
                </button>
              </div>
            </div>
          ) : (
            <>
              <div
                className="cuso-corner-chips"
                role="group"
                aria-label="Quick edit ideas"
              >
                {suggestions.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="chip"
                    disabled={sending}
                    onClick={() => send(chip)}
                  >
                    {chip}
                  </button>
                ))}
              </div>
              <form
                className="cuso-corner-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  send(text);
                }}
              >
                <label className="sr-only" htmlFor={inputId}>
                  Ask {AGENT_NAME} to change this post
                </label>
                <input
                  id={inputId}
                  className="sheet-change-input"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder={`Tell ${AGENT_NAME} what to change…`}
                  maxLength={500}
                  disabled={sending}
                />
                <button
                  type="submit"
                  className="button button-small"
                  disabled={sending || !text.trim()}
                  aria-label="Send"
                >
                  {sending ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : (
                    <Send size={13} aria-hidden="true" />
                  )}
                  Send
                </button>
              </form>
              {failed ? (
                <p className="note" role="alert">
                  That didn&apos;t send. Try again.
                </p>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      <button
        type="button"
        className="button button-small cuso-corner-btn"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <CusoFace size={26} />
        <span>Ask {AGENT_NAME}</span>
      </button>
    </div>
  );
}

function PostPerformanceStrip({
  metrics,
  fallbackUrl,
  byOwner = false,
}: {
  metrics?: CmoPostMetrics;
  fallbackUrl: string | null;
  /** The owner posted it himself: no account, so no numbers come in. */
  byOwner?: boolean;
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
        <p className="note">
          {byOwner
            ? "Posted by you, no numbers until you connect"
            : "Numbers arrive after the daily sync"}
        </p>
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
