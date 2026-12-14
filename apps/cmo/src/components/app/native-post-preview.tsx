"use client";

import "./native-post-preview.css";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  BarChart2,
  Bookmark,
  Camera,
  ChevronLeft,
  ChevronRight,
  Film,
  Forward,
  Globe,
  Heart,
  ImageIcon,
  ImageOff,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquareText,
  MoreHorizontal,
  MoreVertical,
  Music2,
  Play,
  Plus,
  RefreshCw,
  Repeat2,
  Search,
  Send,
  Share2,
  ThumbsDown,
  ThumbsUp,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { channelLabel, formatDay } from "../../lib/calendar";
import { formatHasImage, formatHasVideo } from "../../lib/channels";
import { hostOf } from "../brand-profile";
import { BusinessMark, businessDisplayName, handleOf } from "../business-mark";
import { DraftText, plainText } from "../draft-text";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
type Media = CmoOverview["media"][number];

const HASHTAG_OR_MENTION = /((?:^|\s)[#@][A-Za-z0-9_]+)/g;
const HEADING = /^#{1,6}\s+/;
const BULLET = /^(?:[-*•]|\d+[.)])\s+/;

/** Highlights `#hashtags` and `@mentions` while preserving bold markdown segments. */
function renderInlineTokens(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*)/g).flatMap((chunk, chunkIdx) => {
    if (chunk.startsWith("**") && chunk.endsWith("**") && chunk.length > 4) {
      return <strong key={`b-${chunkIdx}`}>{chunk.slice(2, -2)}</strong>;
    }
    return chunk.split(HASHTAG_OR_MENTION).map((part, partIdx) => {
      const trimmed = part.trimStart();
      if (trimmed.startsWith("#") || trimmed.startsWith("@")) {
        const leading = part.slice(0, part.length - trimmed.length);
        return (
          <span key={`t-${chunkIdx}-${partIdx}`}>
            {leading}
            <span className="np-tag">{trimmed}</span>
          </span>
        );
      }
      return part;
    });
  });
}

function NativeCopyText({ text, title }: { text: string; title?: string }) {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => line.trim());
  const firstLine = lines[first]?.replace(HEADING, "").trim();
  if (
    title &&
    firstLine &&
    firstLine.toLowerCase() === title.trim().toLowerCase()
  ) {
    lines.splice(first, 1);
  }
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length === 0) return;
    blocks.push(
      <ul key={`l-${blocks.length}`}>
        {list.map((item, idx) => (
          <li key={idx}>{renderInlineTokens(item)}</li>
        ))}
      </ul>,
    );
    list = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (BULLET.test(line)) {
      list.push(line.replace(BULLET, ""));
      continue;
    }
    flush();
    if (!line) continue;
    blocks.push(
      HEADING.test(line) ? (
        <p key={blocks.length} className="np-copy-heading">
          {renderInlineTokens(line.replace(HEADING, ""))}
        </p>
      ) : (
        <p key={blocks.length}>{renderInlineTokens(line)}</p>
      ),
    );
  }
  flush();
  return <div className="np-copy">{blocks}</div>;
}

function MediaImage({
  src,
  alt,
  className = "post-media",
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [prevSrc, setPrevSrc] = useState(src);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  if (prevSrc !== src) {
    setPrevSrc(src);
    setFailed(false);
    setAttempt(0);
  }

  if (failed) {
    return (
      <div className="np-media-fallback" role="status">
        <ImageOff size={20} aria-hidden="true" />
        <span>Image preview could not load.</span>
        <button
          type="button"
          className="np-media-retry"
          onClick={() => {
            setFailed(false);
            setAttempt((count) => count + 1);
          }}
        >
          <RefreshCw size={12} aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  const imageSrc =
    attempt > 0
      ? `${src}${src.includes("?") ? "&" : "?"}retry=${attempt}`
      : src;

  return (
    <img
      key={`${src}-${attempt}`}
      className={className}
      src={imageSrc}
      alt={alt}
      onError={() => setFailed(true)}
    />
  );
}

function CarouselMedia({
  slides,
  title,
  regenerating,
  rounded = false,
}: {
  slides: string[];
  title: string;
  regenerating?: boolean;
  rounded?: boolean;
}) {
  const [slideIndex, setSlideIndex] = useState(0);
  const total = slides.length;
  const active = Math.min(slideIndex, Math.max(total - 1, 0));
  const current = slides[active];

  return (
    <div className="np-carousel">
      <div className={rounded ? "np-media-frame rounded" : "np-media-frame"}>
        {regenerating ? (
          <span className="np-media-regen" aria-hidden="true">
            <Loader2 size={12} className="spin" aria-hidden="true" />
            Remaking visual…
          </span>
        ) : null}
        {current ? (
          <MediaImage
            src={current}
            alt={`Slide ${active + 1} of ${total} for ${title}`}
          />
        ) : null}
        {total > 1 ? (
          <>
            <span className="np-carousel-counter">
              {active + 1} / {total}
            </span>
            {active > 0 ? (
              <button
                type="button"
                className="np-carousel-arrow prev"
                aria-label="Previous slide"
                onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
              >
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
            ) : null}
            {active < total - 1 ? (
              <button
                type="button"
                className="np-carousel-arrow next"
                aria-label="Next slide"
                onClick={() => setSlideIndex((i) => Math.min(total - 1, i + 1))}
              >
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ) : null}
          </>
        ) : null}
      </div>
      {total > 1 ? (
        <div className="np-carousel-dots" role="group" aria-label="Slides">
          {slides.map((slide, idx) => (
            <button
              key={`${slide}-${idx}`}
              type="button"
              className="np-carousel-dot"
              aria-label={`Slide ${idx + 1} of ${total}`}
              aria-current={idx === active ? "true" : undefined}
              onClick={() => setSlideIndex(idx)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function StandardMedia({
  entry,
  media,
  regenerating,
  rounded = false,
}: {
  entry: Entry;
  media?: Media;
  regenerating?: boolean;
  rounded?: boolean;
}) {
  if (media?.slides && media.slides.length > 0) {
    return (
      <CarouselMedia
        slides={media.slides}
        title={entry.title}
        regenerating={regenerating}
        rounded={rounded}
      />
    );
  }
  if (media?.kind === "video") {
    return (
      <div className={rounded ? "np-media-frame rounded" : "np-media-frame"}>
        {regenerating ? (
          <span className="np-media-regen" aria-hidden="true">
            <Loader2 size={12} className="spin" aria-hidden="true" />
            Remaking visual…
          </span>
        ) : null}
        <video
          className="post-media"
          src={media.url}
          controls
          playsInline
          preload="metadata"
          aria-label={`Video for ${entry.title}`}
        />
      </div>
    );
  }
  if (media?.kind === "image") {
    return (
      <div className={rounded ? "np-media-frame rounded" : "np-media-frame"}>
        {regenerating ? (
          <span className="np-media-regen" aria-hidden="true">
            <Loader2 size={12} className="spin" aria-hidden="true" />
            Remaking visual…
          </span>
        ) : null}
        <MediaImage src={media.url} alt={entry.title} />
      </div>
    );
  }
  if (
    formatHasImage(entry.channel, entry.format) ||
    formatHasVideo(entry.channel, entry.format)
  ) {
    return (
      <div className={rounded ? "np-media-frame rounded" : "np-media-frame"}>
        <div className="np-media-fallback">
          {formatHasVideo(entry.channel, entry.format) ? (
            <Film size={20} aria-hidden="true" />
          ) : (
            <ImageIcon size={20} aria-hidden="true" />
          )}
          <span>
            {regenerating
              ? "Remaking visual…"
              : "Visual preview will appear here once ready."}
          </span>
        </div>
      </div>
    );
  }
  return null;
}

function parseNewsletter(
  text: string,
  fallbackTitle: string,
): { subject: string; preview: string; body: string } {
  const lines = text.split("\n");
  let subject = fallbackTitle;
  let start = 0;
  const firstNonEmpty = lines.findIndex((line) => line.trim().length > 0);
  if (firstNonEmpty >= 0) {
    const match = /^subject:\s*(.+)$/i.exec(lines[firstNonEmpty]?.trim() ?? "");
    if (match?.[1]) {
      subject = match[1].trim();
      start = firstNonEmpty + 1;
    }
  }
  const body = lines.slice(start).join("\n").trim() || text;
  const plain = plainText(body).replace(/\s+/g, " ").trim();
  const preview =
    plain.length > 96 ? `${plain.slice(0, 95).trimEnd()}…` : plain;
  return { subject, preview, body };
}

/** Whether a post should render inside the vertical 9:16 Reels/TikTok/Shorts player. */
export function isVerticalVideoPreview(entry: Entry, media?: Media): boolean {
  const channel = entry.channel.toLowerCase();
  if (channel === "tiktok" || channel === "youtube") return true;
  if (
    channel === "instagram" &&
    (media?.kind === "video" || formatHasVideo(channel, entry.format))
  ) {
    return true;
  }
  return false;
}

/** A caption this long gets the two-line clamp and its "more" toggle. */
const VERTICAL_CAPTION_CLAMP = 90;

function VerticalTopBar({ channel }: { channel: string }) {
  if (channel === "tiktok") {
    return (
      <div className="np-vertical-top tabs" aria-hidden="true">
        <span className="np-vertical-tab">Following</span>
        <span className="np-vertical-tab active">For You</span>
        <Search size={20} className="np-vertical-top-end" />
      </div>
    );
  }
  if (channel === "youtube") {
    return (
      <div className="np-vertical-top" aria-hidden="true">
        <span className="np-vertical-wordmark">Shorts</span>
        <span className="np-vertical-top-icons">
          <Search size={20} />
          <MoreVertical size={20} />
        </span>
      </div>
    );
  }
  return (
    <div className="np-vertical-top" aria-hidden="true">
      <span className="np-vertical-wordmark">Reels</span>
      <span className="np-vertical-top-icons">
        <Camera size={22} />
      </span>
    </div>
  );
}

function RailItem({
  label,
  children,
}: {
  label?: string;
  children: ReactNode;
}) {
  return (
    <span className="np-vertical-rail-item">
      {children}
      {label ? <span className="np-vertical-rail-label">{label}</span> : null}
    </span>
  );
}

function VerticalRail({
  channel,
  overview,
}: {
  channel: string;
  overview: CmoOverview;
}) {
  if (channel === "tiktok") {
    return (
      <div className="np-vertical-rail filled" aria-hidden="true">
        <span className="np-vertical-rail-avatar">
          <span className="np-avatar">
            <BusinessMark overview={overview} size={40} />
          </span>
          <span className="np-vertical-rail-plus">
            <Plus size={12} strokeWidth={3} />
          </span>
        </span>
        <RailItem>
          <Heart size={30} />
        </RailItem>
        <RailItem>
          <MessageCircle size={30} />
        </RailItem>
        <RailItem>
          <Bookmark size={30} />
        </RailItem>
        <RailItem>
          <Forward size={30} />
        </RailItem>
        <span className="np-vertical-disc">
          <BusinessMark overview={overview} size={20} />
        </span>
      </div>
    );
  }
  if (channel === "youtube") {
    return (
      <div className="np-vertical-rail filled" aria-hidden="true">
        <RailItem label="Like">
          <ThumbsUp size={26} />
        </RailItem>
        <RailItem label="Dislike">
          <ThumbsDown size={26} />
        </RailItem>
        <RailItem label="Comment">
          <MessageSquareText size={26} />
        </RailItem>
        <RailItem label="Share">
          <Forward size={26} />
        </RailItem>
        <RailItem label="Remix">
          <Repeat2 size={26} />
        </RailItem>
        <span className="np-vertical-audio-art">
          <BusinessMark overview={overview} size={30} />
        </span>
      </div>
    );
  }
  return (
    <div className="np-vertical-rail" aria-hidden="true">
      <RailItem>
        <Heart size={26} />
      </RailItem>
      <RailItem>
        <MessageCircle size={26} />
      </RailItem>
      <RailItem>
        <Send size={25} />
      </RailItem>
      <RailItem>
        <MoreHorizontal size={24} />
      </RailItem>
      <span className="np-vertical-audio-art">
        <BusinessMark overview={overview} size={24} />
      </span>
    </div>
  );
}

/**
 * The 9:16 player of Reels, TikTok and Shorts. Everything sits inside the
 * frame: the video fills it, its own play and mute buttons replace the native
 * controls (which would push past the frame), and the caption opens in place.
 */
function VerticalPreview({
  entry,
  media,
  text,
  overview,
  regenerating,
}: {
  entry: Entry;
  media?: Media;
  text: string;
  overview: CmoOverview;
  regenerating: boolean;
}) {
  const channel = entry.channel.toLowerCase();
  const displayName = businessDisplayName(overview);
  const handle = handleOf(overview, channel);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [progress, setProgress] = useState(0);
  const caption = plainText(text).trim();
  const long =
    caption.length > VERTICAL_CAPTION_CLAMP || caption.includes("\n");
  const hasVideo = media?.kind === "video";

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play()?.catch(() => {});
    else video.pause();
  };

  return (
    <article
      className="post np-card np-vertical"
      data-platform={channel}
      aria-label={`Post for ${channelLabel(channel)}`}
    >
      <div
        className="np-vertical-phone"
        data-playing={playing ? "true" : undefined}
        data-expanded={expanded ? "true" : undefined}
      >
        {hasVideo ? (
          <video
            ref={videoRef}
            className="np-vertical-media"
            src={media.url}
            loop
            muted={muted}
            playsInline
            preload="metadata"
            aria-label={`Video for ${entry.title}`}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(event) => {
              const video = event.currentTarget;
              setProgress(
                video.duration > 0 ? video.currentTime / video.duration : 0,
              );
            }}
          />
        ) : media?.kind === "image" ? (
          <MediaImage
            src={media.url}
            alt={entry.title}
            className="np-vertical-media"
          />
        ) : (
          <div className="np-media-fallback">
            <Film size={24} aria-hidden="true" />
            <span>Video preview will appear here once ready.</span>
          </div>
        )}
        <span className="np-vertical-scrim" aria-hidden="true" />
        {hasVideo ? (
          <button
            type="button"
            className="np-vertical-play"
            aria-label={playing ? "Pause video" : "Play video"}
            onClick={togglePlay}
          >
            {playing ? null : (
              <span className="np-vertical-play-glyph">
                <Play size={26} aria-hidden="true" />
              </span>
            )}
          </button>
        ) : null}
        <VerticalTopBar channel={channel} />
        {regenerating ? (
          <span className="np-media-regen" aria-hidden="true">
            <Loader2 size={12} className="spin" aria-hidden="true" />
            Remaking visual…
          </span>
        ) : null}
        {hasVideo ? (
          <button
            type="button"
            className="np-vertical-mute"
            aria-label={muted ? "Unmute video" : "Mute video"}
            aria-pressed={muted}
            onClick={() => setMuted((value) => !value)}
          >
            {muted ? (
              <VolumeX size={15} aria-hidden="true" />
            ) : (
              <Volume2 size={15} aria-hidden="true" />
            )}
          </button>
        ) : null}
        <VerticalRail channel={channel} overview={overview} />
        <div className="np-vertical-overlay">
          <span className="np-vertical-author" aria-hidden="true">
            {channel === "tiktok" ? null : (
              <span className="np-avatar">
                <BusinessMark overview={overview} size={32} />
              </span>
            )}
            <span className="np-vertical-handle">
              {channel === "instagram" ? handle : `@${handle}`}
            </span>
            {channel === "instagram" ? (
              <span className="np-vertical-follow">Follow</span>
            ) : channel === "youtube" ? (
              <span className="np-vertical-follow solid">Subscribe</span>
            ) : null}
          </span>
          {caption ? (
            <span className="np-vertical-caption">
              <span className="np-vertical-caption-text">
                {renderInlineTokens(caption)}
              </span>
              {long ? (
                <button
                  type="button"
                  className="np-vertical-more"
                  aria-expanded={expanded}
                  aria-label={
                    expanded ? "Show less of the caption" : "Show the caption"
                  }
                  onClick={() => setExpanded((value) => !value)}
                >
                  {expanded ? "less" : "more"}
                </button>
              ) : null}
            </span>
          ) : null}
          {channel === "youtube" ? null : (
            <span className="np-vertical-audio" aria-hidden="true">
              <Music2 size={12} aria-hidden="true" />
              {channel === "tiktok"
                ? `Original sound - ${displayName}`
                : `Original audio · ${displayName}`}
            </span>
          )}
        </div>
        {hasVideo ? (
          <span className="np-vertical-progress" aria-hidden="true">
            <span style={{ width: `${Math.round(progress * 1000) / 10}%` }} />
          </span>
        ) : null}
      </div>
    </article>
  );
}

/**
 * Renders a post the way it genuinely appears on its destination platform:
 * X, LinkedIn, Instagram Feed/Carousel, Vertical 9:16 Reels/TikTok/Shorts,
 * Facebook, or Newsletter inbox.
 */
export function NativePostPreview({
  entry,
  media,
  text,
  overview,
  regenerating = false,
}: {
  entry: Entry;
  media?: Media;
  text: string;
  overview: CmoOverview;
  regenerating?: boolean;
}) {
  const channel = entry.channel.toLowerCase();
  const displayName = businessDisplayName(overview);
  const handle = handleOf(overview, channel);
  const domain = hostOf(overview.websiteUrl) ?? overview.businessName;
  const day = formatDay(entry.date, { day: "numeric", month: "short" });
  const when = `${day}${entry.time ? `, ${entry.time}` : ""}`;

  // 1. Newsletter inbox preview
  if (channel === "newsletter") {
    const { subject, preview, body } = parseNewsletter(text, entry.title);
    const senderDomain = domain.replace(/^www\./, "").toLowerCase();
    return (
      <article
        className="post np-card np-newsletter"
        data-platform="newsletter"
        aria-label="Newsletter preview"
      >
        <div className="np-email-bar">
          <Mail size={14} aria-hidden="true" />
          <span>Inbox preview</span>
          <span className="sp" />
          <span>{when}</span>
        </div>
        <div className="np-email-headers">
          <div className="np-email-header-row">
            <span className="np-email-header-label">From</span>
            <span>
              <b>{displayName}</b>{" "}
              <span className="note">&lt;hello@{senderDomain}&gt;</span>
            </span>
          </div>
          <div className="np-email-header-row">
            <span className="np-email-header-label">Subject</span>
            <span className="np-email-subject">{subject}</span>
          </div>
          {preview ? (
            <div className="np-email-header-row">
              <span className="np-email-header-label">Preview</span>
              <span className="note">{preview}</span>
            </div>
          ) : null}
        </div>
        <div className="np-email-body">
          <DraftText text={body} title={subject} />
        </div>
      </article>
    );
  }

  // 2. Vertical 9:16 Reels / TikTok / YouTube Shorts
  if (isVerticalVideoPreview(entry, media)) {
    return (
      <VerticalPreview
        key={media?.url ?? entry.id}
        entry={entry}
        media={media}
        text={text}
        overview={overview}
        regenerating={regenerating}
      />
    );
  }

  // 3. X native post + optional thread first reply
  if (channel === "x") {
    return (
      <article
        className="post np-card np-x"
        data-platform="x"
        aria-label="Post for X"
      >
        <div className="np-x-row">
          <div className="np-x-gutter">
            <span className="np-avatar">
              <BusinessMark overview={overview} size={40} />
            </span>
            {entry.firstComment ? <span className="np-x-thread-line" /> : null}
          </div>
          <div className="np-x-main">
            <header className="np-x-head">
              <span className="np-name-row">
                <b>{displayName}</b>
                <span className="np-sub">
                  @{handle} · {day}
                </span>
              </span>
              <MoreHorizontal
                size={18}
                className="np-chrome-icon"
                aria-hidden="true"
              />
            </header>
            <NativeCopyText text={text} title={entry.title} />
            {media?.slides && media.slides.length > 1 ? (
              <div className="np-x-grid">
                {media.slides.slice(0, 4).map((slide, idx) => (
                  <MediaImage
                    key={slide}
                    src={slide}
                    alt={`Image ${idx + 1} of ${media.slides?.length} for ${entry.title}`}
                    className="post-media"
                  />
                ))}
              </div>
            ) : (
              <StandardMedia
                entry={entry}
                media={media}
                regenerating={regenerating}
                rounded
              />
            )}
            <div className="np-x-actions" aria-hidden="true">
              <MessageCircle size={17} />
              <Repeat2 size={17} />
              <Heart size={17} />
              <BarChart2 size={17} />
              <span className="np-x-action-end">
                <Bookmark size={17} />
                <Upload size={17} />
              </span>
            </div>
          </div>
        </div>
        {entry.firstComment ? (
          <div className="np-x-row np-x-reply">
            <div className="np-x-gutter">
              <span className="np-avatar">
                <BusinessMark overview={overview} size={40} />
              </span>
            </div>
            <div className="np-x-main">
              <header className="np-x-head">
                <span className="np-name-row">
                  <b>{displayName}</b>
                  <span className="np-sub">
                    @{handle} · {day}
                  </span>
                </span>
              </header>
              <span className="np-x-reply-label">Replying to @{handle}</span>
              <NativeCopyText text={entry.firstComment} />
            </div>
          </div>
        ) : null}
      </article>
    );
  }

  // 4. Instagram Feed / Carousel (non-video)
  if (channel === "instagram") {
    return (
      <article
        className="post np-card np-instagram"
        data-platform="instagram"
        aria-label="Post for Instagram"
      >
        <header className="np-head">
          <span className="np-ig-ring">
            <span className="np-avatar">
              <BusinessMark overview={overview} size={32} />
            </span>
          </span>
          <span className="np-head-meta">
            <span className="np-name-row">
              <b>{handle}</b>
            </span>
          </span>
          <MoreHorizontal
            size={18}
            className="np-chrome-icon"
            aria-hidden="true"
          />
        </header>
        <StandardMedia
          entry={entry}
          media={media}
          regenerating={regenerating}
        />
        <div className="np-ig-actions" aria-hidden="true">
          <Heart size={24} />
          <MessageCircle size={24} />
          <Send size={23} />
          <Bookmark size={24} className="np-ig-bookmark" />
        </div>
        <div className="np-ig-caption">
          <span className="np-ig-handle">{handle}</span>
          <span>{renderInlineTokens(plainText(text))}</span>
        </div>
        <span className="np-ig-time" aria-hidden="true">
          Just now
        </span>
        {entry.firstComment ? (
          <div className="np-comment-preview">
            <span className="np-avatar">
              <BusinessMark overview={overview} size={24} />
            </span>
            <span className="np-comment-bubble">
              <b>{handle}</b>
              <span>{entry.firstComment}</span>
            </span>
          </div>
        ) : null}
      </article>
    );
  }

  // 5. Facebook post
  if (channel === "facebook") {
    return (
      <article
        className="post np-card np-facebook"
        data-platform="facebook"
        aria-label="Post for Facebook"
      >
        <header className="np-head">
          <span className="np-avatar">
            <BusinessMark overview={overview} size={40} />
          </span>
          <span className="np-head-meta">
            <span className="np-name-row">
              <b>{displayName}</b>
            </span>
            <span className="np-sub">
              {when} · <Globe size={11} aria-hidden="true" />
            </span>
          </span>
          <MoreHorizontal
            size={18}
            className="np-chrome-icon"
            aria-hidden="true"
          />
        </header>
        <div className="np-facebook-copy">
          <NativeCopyText text={text} title={entry.title} />
        </div>
        <StandardMedia
          entry={entry}
          media={media}
          regenerating={regenerating}
        />
        <div className="np-facebook-actions" aria-hidden="true">
          <span className="np-linkedin-action">
            <ThumbsUp size={15} /> Like
          </span>
          <span className="np-linkedin-action">
            <MessageCircle size={15} /> Comment
          </span>
          <span className="np-linkedin-action">
            <Share2 size={15} /> Share
          </span>
        </div>
        {entry.firstComment ? (
          <div className="np-comment-preview">
            <span className="np-avatar">
              <BusinessMark overview={overview} size={24} />
            </span>
            <span className="np-comment-bubble">
              <b>{displayName}</b>
              <span>{entry.firstComment}</span>
            </span>
          </div>
        ) : null}
      </article>
    );
  }

  // 6. LinkedIn (and any other social feed fallback)
  return (
    <article
      className="post np-card np-linkedin"
      data-platform={channel}
      aria-label={`Post for ${channelLabel(channel)}`}
    >
      <header className="np-head">
        <span className="np-avatar">
          <BusinessMark overview={overview} size={48} />
        </span>
        <span className="np-head-meta">
          <span className="np-name-row">
            <b>{displayName}</b>
          </span>
          <span className="np-sub">{domain}</span>
          <span className="np-sub">
            {day} · <Globe size={11} aria-hidden="true" />
          </span>
        </span>
        <MoreHorizontal
          size={20}
          className="np-chrome-icon"
          aria-hidden="true"
        />
      </header>
      <div className="np-linkedin-copy">
        <NativeCopyText text={text} title={entry.title} />
      </div>
      <StandardMedia entry={entry} media={media} regenerating={regenerating} />
      <div className="np-linkedin-actions" aria-hidden="true">
        <span className="np-linkedin-action">
          <ThumbsUp size={15} /> Like
        </span>
        <span className="np-linkedin-action">
          <MessageCircle size={15} /> Comment
        </span>
        <span className="np-linkedin-action">
          <Repeat2 size={15} /> Repost
        </span>
        <span className="np-linkedin-action">
          <Send size={15} /> Send
        </span>
      </div>
      {entry.firstComment ? (
        <div className="np-comment-preview">
          <span className="np-avatar">
            <BusinessMark overview={overview} size={24} />
          </span>
          <span className="np-comment-bubble">
            <b>{displayName}</b>
            <span>{entry.firstComment}</span>
          </span>
        </div>
      ) : null}
    </article>
  );
}
