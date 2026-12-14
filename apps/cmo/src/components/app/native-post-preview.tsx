"use client";

import "./native-post-preview.css";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  BarChart2,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Film,
  Globe,
  Heart,
  ImageIcon,
  ImageOff,
  Loader2,
  Mail,
  MessageCircle,
  MoreHorizontal,
  Music2,
  RefreshCw,
  Repeat2,
  Send,
  Share2,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { channelLabel, formatDay } from "../../lib/calendar";
import { formatHasImage, formatHasVideo } from "../../lib/channels";
import { hostOf } from "../brand-profile";
import { BusinessMark, businessDisplayName, handleOf } from "../business-mark";
import { ChannelIcon } from "../channel-icon";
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
  const when = `${formatDay(entry.date, { day: "numeric", month: "short" })}${entry.time ? `, ${entry.time}` : ""}`;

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
    const badge =
      channel === "tiktok"
        ? "TikTok"
        : channel === "youtube"
          ? "Shorts"
          : "Reels";
    const snippet = plainText(text).replace(/\s+/g, " ").trim();
    return (
      <article
        className="post np-card np-vertical"
        data-platform={channel}
        aria-label={`Post for ${channelLabel(channel)}`}
      >
        <div className="np-vertical-phone">
          <span className="np-vertical-top">
            <ChannelIcon channel={channel} size={13} />
            {badge}
          </span>
          {regenerating ? (
            <span className="np-media-regen" aria-hidden="true">
              <Loader2 size={12} className="spin" aria-hidden="true" />
              Remaking visual…
            </span>
          ) : null}
          {media?.kind === "video" ? (
            <video
              className="post-media"
              src={media.url}
              controls
              playsInline
              preload="metadata"
              aria-label={`Video for ${entry.title}`}
            />
          ) : media?.kind === "image" ? (
            <MediaImage src={media.url} alt={entry.title} />
          ) : (
            <div className="np-media-fallback">
              <Film size={24} aria-hidden="true" />
              <span>Video preview will appear here once ready.</span>
            </div>
          )}
          <div className="np-vertical-overlay" aria-hidden="true">
            <span className="np-vertical-author">
              <span className="np-avatar">
                <BusinessMark overview={overview} size={22} />
              </span>
              @{handle}
            </span>
            {snippet ? (
              <span className="np-vertical-caption">{snippet}</span>
            ) : null}
            <span className="np-vertical-audio">
              <Music2 size={11} aria-hidden="true" />
              Original audio · {displayName}
            </span>
          </div>
          <div className="np-vertical-rail" aria-hidden="true">
            {channel === "youtube" ? (
              <>
                <span className="np-vertical-rail-item">
                  <ThumbsUp size={16} />
                </span>
                <span className="np-vertical-rail-item">
                  <ThumbsDown size={16} />
                </span>
                <span className="np-vertical-rail-item">
                  <MessageCircle size={16} />
                </span>
                <span className="np-vertical-rail-item">
                  <Share2 size={16} />
                </span>
              </>
            ) : (
              <>
                <span className="np-vertical-rail-item">
                  <Heart size={16} />
                </span>
                <span className="np-vertical-rail-item">
                  <MessageCircle size={16} />
                </span>
                <span className="np-vertical-rail-item">
                  <Bookmark size={16} />
                </span>
                <span className="np-vertical-rail-item">
                  <Share2 size={16} />
                </span>
              </>
            )}
          </div>
        </div>
        <div className="np-vertical-caption-full">
          <div className="np-head">
            <span className="np-avatar">
              <BusinessMark overview={overview} size={26} />
            </span>
            <span className="np-head-meta">
              <span className="np-name-row">
                <b>{displayName}</b>
              </span>
              <span className="np-sub">
                @{handle} · {when}
              </span>
            </span>
          </div>
          <NativeCopyText text={text} title={entry.title} />
        </div>
      </article>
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
                  @{handle} · {when}
                </span>
              </span>
              <span className="np-chrome-icon">
                <ChannelIcon channel="x" size={16} />
              </span>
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
              <span className="np-x-action">
                <MessageCircle size={15} />
              </span>
              <span className="np-x-action">
                <Repeat2 size={15} />
              </span>
              <span className="np-x-action">
                <Heart size={15} />
              </span>
              <span className="np-x-action">
                <BarChart2 size={15} />
              </span>
              <span className="np-x-action">
                <Bookmark size={15} />
              </span>
              <span className="np-x-action">
                <Share2 size={15} />
              </span>
            </div>
          </div>
        </div>
        {entry.firstComment ? (
          <div className="np-x-row np-x-reply">
            <div className="np-x-gutter">
              <span className="np-avatar">
                <BusinessMark overview={overview} size={34} />
              </span>
            </div>
            <div className="np-x-main">
              <header className="np-x-head">
                <span className="np-name-row">
                  <b>{displayName}</b>
                  <span className="np-sub">@{handle}</span>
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
          <span className="np-avatar">
            <BusinessMark overview={overview} size={32} />
          </span>
          <span className="np-head-meta">
            <span className="np-name-row">
              <b>{handle}</b>
            </span>
            <span className="np-sub">{when}</span>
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
          <Heart size={20} />
          <MessageCircle size={20} />
          <Send size={19} />
          <Bookmark size={20} className="np-ig-bookmark" />
        </div>
        <div className="np-ig-caption">
          <span className="np-ig-handle">{handle}</span>
          <span>{renderInlineTokens(plainText(text))}</span>
        </div>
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
              @{handle} · {when} · <Globe size={11} aria-hidden="true" />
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
          <BusinessMark overview={overview} size={44} />
        </span>
        <span className="np-head-meta">
          <span className="np-name-row">
            <b>{displayName}</b>
          </span>
          <span className="np-sub">
            @{handle} · {domain}
          </span>
          <span className="np-sub">
            {when} · <Globe size={11} aria-hidden="true" />
          </span>
        </span>
        <span className="np-chrome-icon">
          <ChannelIcon channel={channel} size={18} />
        </span>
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
