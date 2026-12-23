"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { Check, Copy, Download, ExternalLink, Play } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { renderSVG } from "uqr";
import { useLoaded } from "../../hooks/effects/use-loaded";
import {
  bestTime,
  composeUrl,
  linkOnNetwork,
  postsFromPhone,
} from "../../lib/by-hand";
import { channelLabel } from "../../lib/calendar";
import { writeClipboard } from "../../lib/clipboard";
import { ChannelIcon } from "../channel-icon";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
type Media = CmoOverview["media"][number];

/** Where Instagram and TikTok are posted from this page, as the CSS says. */
const PHONE = "(max-width: 767px)";

/** Marks a post posted (with its link) or takes it back; a refusal comes back as text. */
export type MarkPosted = (
  postId: string,
  posted: boolean,
  url?: string | null,
) => Promise<string | null>;

/** The post on a phone: Today opens it, behind the owner's sign-in. */
export function phoneLink(projectId: string, entryId: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}/?project=${encodeURIComponent(projectId)}&post=${encodeURIComponent(entryId)}`;
}

function mediaFileUrl(media?: Media): string | null {
  return media ? (media.slides?.[0] ?? media.url ?? null) : null;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function mediaWord(media?: Media): string {
  return media?.kind === "video" ? "video" : "picture";
}

async function fileOf(media: Media, title: string): Promise<File | null> {
  const url = mediaFileUrl(media);
  if (!url) return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    const extension =
      blob.type.split("/")[1]?.split(";")[0] ??
      (media.kind === "video" ? "mp4" : "png");
    const name = `${title.replace(/[^\w-]+/g, "-").slice(0, 40) || "post"}.${extension}`;
    return new File([blob], name, { type: blob.type });
  } catch {
    return null;
  }
}

/** Saves the post's picture or video; a file the browser cannot fetch opens instead. */
async function saveMedia(media: Media, title: string): Promise<void> {
  const file = await fileOf(media, title);
  const url = mediaFileUrl(media);
  if (!file) {
    if (url) window.open(url, "_blank", "noopener");
    return;
  }
  const href = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = href;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** A QR code to the post on the owner's phone, and where else he finds it. */
function SendToPhone({ link }: { link: string }) {
  const [open, setOpen] = useState(false);
  const popId = useId();
  const qr = useMemo(
    () =>
      open
        ? `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(link, { border: 1 }))}`
        : null,
    [link, open],
  );
  return (
    <span className="byhand-send">
      <button
        type="button"
        className="button button-small"
        aria-expanded={open}
        aria-controls={popId}
        onClick={() => setOpen((now) => !now)}
      >
        Send to my phone
      </button>
      {open && qr ? (
        <span id={popId} className="card byhand-pop" role="dialog">
          <img src={qr} alt="QR code to this post" width={148} height={148} />
          <span className="ob-small">
            Scan with your phone. This post opens there, ready to share.
          </span>
          <span className="note">
            Or find it in the email I send each morning.
          </span>
        </span>
      ) : null}
    </span>
  );
}

/**
 * Instagram and TikTok on a phone: the caption goes to the clipboard and the
 * share sheet opens with the picture or video, or it saves when the phone
 * cannot share files.
 */
function ShareFromPhone({
  entry,
  media,
  network,
}: {
  entry: Entry;
  media?: Media;
  network: string;
}) {
  const [done, setDone] = useState<string | null>(null);
  // Fetched before the tap, and only on a phone: a share sheet opens only
  // straight from the tap.
  const loadFile = useMemo(
    () =>
      media &&
      typeof navigator !== "undefined" &&
      typeof navigator.canShare === "function" &&
      window.matchMedia(PHONE).matches
        ? () => fileOf(media, entry.title)
        : null,
    [media, entry.title],
  );
  const { value: file } = useLoaded(loadFile, { resetOnChange: true });
  return (
    <span className="byhand-share">
      <button
        type="button"
        className="button button-small"
        onClick={async () => {
          const copied = writeClipboard(entry.draft ?? "");
          const ready = file;
          // The share sheet opens straight from the tap; the note does not wait for it.
          const shared =
            ready && navigator.canShare?.({ files: [ready] })
              ? navigator.share({ files: [ready] }).catch(() => undefined)
              : media
                ? saveMedia(media, entry.title)
                : Promise.resolve();
          setDone(
            (await copied)
              ? `Caption copied. Paste it in ${network}.`
              : "Couldn't copy the caption. Open the post to copy it.",
          );
          await shared;
        }}
      >
        Share to {network}
      </button>
      <span className="note" role="status">
        {done ?? "Copies the caption for you"}
      </span>
    </span>
  );
}

/**
 * The one button that gets a post out, named by its outcome. X and LinkedIn
 * open their compose page with the words, and the picture saves alongside;
 * Instagram and TikTok are posted from a phone; the other networks get the
 * words copied, the file saved and their site opened.
 */
export function PostAction({
  entry,
  media,
  link,
}: {
  entry: Entry;
  media?: Media;
  link: string;
}) {
  const network = channelLabel(entry.channel);
  const text = entry.draft ?? "";
  const compose = composeUrl(entry.channel, text);
  if (compose) {
    return (
      <a
        className="button button-small"
        href={compose}
        target="_blank"
        rel="noreferrer"
        onClick={() => {
          if (media) void saveMedia(media, entry.title);
        }}
      >
        <ExternalLink size={13} aria-hidden="true" />
        Post on {network}
      </a>
    );
  }
  if (postsFromPhone(entry.channel)) {
    return (
      <>
        <span className="byhand-desk">
          <SendToPhone link={link} />
        </span>
        <span className="byhand-phone">
          <ShareFromPhone entry={entry} media={media} network={network} />
        </span>
      </>
    );
  }
  return (
    <button
      type="button"
      className="button button-small"
      onClick={async () => {
        window.open(networkHome(entry.channel), "_blank", "noopener");
        await writeClipboard(text);
        if (media) await saveMedia(media, entry.title);
      }}
    >
      <ExternalLink size={13} aria-hidden="true" />
      Post on {network}
    </button>
  );
}

function networkHome(channel: string): string {
  switch (channel.toLowerCase()) {
    case "facebook":
      return "https://www.facebook.com/";
    case "youtube":
      return "https://studio.youtube.com/";
    default:
      return `https://www.${channel.toLowerCase()}.com/`;
  }
}

export function PostedCheck({
  checked,
  busy,
  onChange,
}: {
  checked: boolean;
  busy: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="byhand-mark">
      <input
        type="checkbox"
        checked={checked}
        disabled={busy}
        onChange={(event) => onChange(event.target.checked)}
      />
      Posted
    </label>
  );
}

function Thumb({ media }: { media?: Media }) {
  if (!media) return null;
  const tall = media.kind === "video";
  return (
    <span className={tall ? "byhand-thumb byhand-thumb-tall" : "byhand-thumb"}>
      {media.kind === "video" ? (
        <>
          <video
            muted
            playsInline
            preload="metadata"
            src={`${media.url}#t=0.1`}
          />
          <span className="byhand-play" aria-hidden="true">
            <Play size={12} />
          </span>
        </>
      ) : (
        <img alt="" src={media.slides?.[0] ?? media.url} loading="lazy" />
      )}
    </span>
  );
}

/** One of today's posts: the whole card opens it; its buttons keep their own press. */
function PostCard({
  entry,
  media,
  nowTime,
  link,
  busy,
  onOpen,
  onMark,
}: {
  entry: Entry;
  media?: Media;
  nowTime: string;
  link: string;
  busy: boolean;
  onOpen: () => void;
  onMark: (posted: boolean) => void;
}) {
  const stop = (event: { stopPropagation: () => void }) =>
    event.stopPropagation();
  return (
    <li
      className="card byhand-post"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget)
          onOpen();
      }}
      tabIndex={0}
      aria-label={`${entry.title}, open the post`}
    >
      <Thumb media={media} />
      <div className="byhand-post-body">
        <p className="byhand-post-meta">
          <ChannelIcon channel={entry.channel} size={16} />
          <b>{channelLabel(entry.channel)}</b>
          <span className="note">· {bestTime(entry, nowTime)}</span>
        </p>
        <p className="byhand-post-text">
          {(entry.draft ?? "").replace(/\s+/g, " ")}
        </p>
        <div className="byhand-actions" onClick={stop} onKeyDown={stop}>
          <PostAction entry={entry} media={media} link={link} />
          <PostedCheck checked={false} busy={busy} onChange={onMark} />
        </div>
      </div>
    </li>
  );
}

function PostedRow({
  entry,
  busy,
  onUndo,
}: {
  entry: Entry;
  busy: boolean;
  onUndo: () => void;
}) {
  return (
    <li className="card byhand-done">
      <span className="byhand-check" aria-hidden="true">
        <Check size={12} />
      </span>
      <ChannelIcon channel={entry.channel} size={16} />
      <span className="grow">
        <b>{entry.title}</b>{" "}
        <span className="note">posted on {channelLabel(entry.channel)}</span>
      </span>
      <button
        type="button"
        className="byhand-text-button note"
        disabled={busy}
        onClick={onUndo}
      >
        Undo
      </button>
    </li>
  );
}

/** Today's posts for an owner who posts by hand, made and ready to share. */
export function ToPostToday({
  overview,
  left,
  posted,
  nowTime,
  onOpen,
  onMark,
}: {
  overview: CmoOverview;
  left: Entry[];
  posted: Entry[];
  nowTime: string;
  onOpen: (entryId: string) => void;
  onMark?: MarkPosted;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (left.length === 0 && posted.length === 0) return null;
  const media = (entry: Entry) =>
    overview.media.find((item) => item.entryId === entry.id);
  const mark = async (entry: Entry, next: boolean) => {
    if (!onMark || busy || !entry.socialPostId) return;
    setBusy(entry.id);
    setError(null);
    try {
      setError(await onMark(entry.socialPostId, next));
    } catch {
      setError("Could not save this post. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="today-section" aria-labelledby="today-to-post">
      <div className="today-section-head">
        <h2 id="today-to-post">To post today</h2>
      </div>
      <ul className="byhand-posts">
        {left.map((entry) => (
          <PostCard
            key={entry.id}
            entry={entry}
            media={media(entry)}
            nowTime={nowTime}
            link={phoneLink(overview.projectId, entry.id)}
            busy={busy === entry.id}
            onOpen={() => onOpen(entry.id)}
            onMark={(next) => void mark(entry, next)}
          />
        ))}
        {posted.map((entry) => (
          <PostedRow
            key={entry.id}
            entry={entry}
            busy={busy === entry.id}
            onUndo={() => void mark(entry, false)}
          />
        ))}
      </ul>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** The top line while the owner posts by hand, with the way back to Cuso posting. */
export function ByHandStatus({
  onConnect,
  paused = false,
  onResume,
}: {
  onConnect: () => void;
  /** No post marked in a week: new posts wait until Resume. */
  paused?: boolean;
  onResume?: () => Promise<string | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (paused && onResume) {
    return (
      <div className="byhand-status">
        <span>
          {error ?? "Paused making new posts. You haven't posted in a week."}
        </span>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(await onResume());
            setBusy(false);
          }}
        >
          {busy ? "Resuming…" : "Resume"}
        </button>
      </div>
    );
  }
  return (
    <div className="byhand-status">
      <span>
        You&apos;re posting by hand. Connect an account and Cuso posts for you.
      </span>
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={onConnect}
      >
        Connect
      </button>
    </div>
  );
}

/** The post window's block while the owner posts by hand; it replaces the action row. */
export function PostItYourself({
  entry,
  media,
  link,
  nowTime,
  onMark,
  onConnect,
}: {
  entry: Entry;
  media?: Media;
  link: string;
  /** The owner's "HH:MM" now, so a missed time reads "Still fine today". */
  nowTime: string;
  onMark?: MarkPosted;
  onConnect: () => void;
}) {
  const posted = entry.status === "published";
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [url, setUrl] = useState(entry.publishedUrl ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const fieldId = useId();
  const network = channelLabel(entry.channel);
  const fileUrl = mediaFileUrl(media);
  const save = async (next: boolean, link?: string | null) => {
    if (!onMark || !entry.socialPostId) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const refusal = await onMark(entry.socialPostId, next, link);
      setError(refusal);
      if (!refusal && link) setSaved(true);
    } catch {
      setError("Could not save this post. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const check = (
    <PostedCheck
      checked={posted}
      busy={busy}
      onChange={(next) => void save(next)}
    />
  );
  return (
    <div className="byhand-sheet">
      <section className="entry-modal-block byhand-block">
        <b>Post it yourself</b>
        <div className="byhand-actions">
          <PostAction entry={entry} media={media} link={link} />
          <span className="grow" />
          <button
            type="button"
            className="byhand-icon-button"
            aria-label={copied ? "Caption copied" : "Copy caption"}
            title={copied ? "Caption copied" : "Copy caption"}
            onClick={async () =>
              setCopied(await writeClipboard(entry.draft ?? ""))
            }
          >
            {copied ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <Copy size={15} aria-hidden="true" />
            )}
          </button>
          {fileUrl && media ? (
            <button
              type="button"
              className="byhand-icon-button"
              aria-label={`Download ${mediaWord(media)}`}
              title={`Download ${mediaWord(media)}`}
              onClick={() => void saveMedia(media, entry.title)}
            >
              <Download size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <div className="byhand-remind">
          {check}
          <span className="note">
            {posted
              ? "Thanks. Cuso counts it."
              : `${capital(bestTime(entry, nowTime))}.`}
          </span>
        </div>
        {posted ? (
          <form
            className="byhand-link-field"
            onSubmit={(event) => {
              event.preventDefault();
              const next = url.trim();
              if (next && !linkOnNetwork(entry.channel, next)) {
                setError(`Paste the link of the post on ${network}.`);
                return;
              }
              void save(true, next || null);
            }}
          >
            <label htmlFor={fieldId} className="note">
              Paste the post link (optional, so Results can count it)
            </label>
            <span className="byhand-link-row">
              <input
                id={fieldId}
                type="url"
                inputMode="url"
                value={url}
                disabled={busy}
                placeholder={`https://${entry.channel.toLowerCase()}.com/…`}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setSaved(false);
                }}
              />
              <button
                type="submit"
                className="button button-secondary button-small"
                disabled={busy || url.trim() === (entry.publishedUrl ?? "")}
              >
                Save
              </button>
            </span>
            {saved ? (
              <span className="note" role="status">
                Saved.
              </span>
            ) : null}
          </form>
        ) : null}
        {error ? (
          <p className="alert" role="alert">
            {error}
          </p>
        ) : null}
      </section>
      {posted ? null : (
        <p className="note byhand-quiet">
          You&apos;re posting this by hand.{" "}
          <button
            type="button"
            className="byhand-text-button"
            onClick={onConnect}
          >
            Connect {network}
          </button>{" "}
          and Cuso posts {entry.time ? `at ${entry.time}` : "on time"} himself.
        </p>
      )}
      <div className="byhand-phonebar">
        <PostAction entry={entry} media={media} link={link} />
        {check}
      </div>
    </div>
  );
}
