"use client";

import type {
  CmoOverview,
  CmoTikTokCreator,
  TikTokPostSettings,
} from "@sokosumi/core-client";
import { ChevronDown, Clock, Maximize2, Minimize2 } from "lucide-react";
import { useCallback, useId, useState, useTransition } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { AGENT_NAME } from "../../lib/agent";
import { channelLabel } from "../../lib/calendar";
import { ChannelIcon } from "../channel-icon";
import { CusoPicture } from "../cuso";
import { LocalStamp } from "../local-day";
import { StatusDisc } from "../status";

export type Draft = CmoOverview["drafts"][number];
type MediaItem = Draft["media"][number];

/** A change to a draft: the overview after it, or why Core refused it. */
export interface DraftResult {
  overview: CmoOverview | null;
  error: string | null;
}

/** The owner's choices and confirmation for one TikTok video. */
export type TikTokSettings = TikTokPostSettings;

/** What the owner can do with a post that waits for them. */
export interface DraftActions {
  approve: (
    postId: string,
    revision: number,
    tikTokSettings?: TikTokSettings,
  ) => Promise<string | null>;
  /** What TikTok allows on the account a waiting video goes to. */
  tikTokCreator: (
    postId: string,
  ) => Promise<{ creator: CmoTikTokCreator | null; error: string | null }>;
  decline: (postId: string, revision: number) => Promise<string | null>;
  edit: (
    postId: string,
    revision: number,
    text: string,
  ) => Promise<string | null>;
}

/** A picture or video Cuso made, playable where it is shown. */
export function MadeMedia({ media }: { media: MediaItem }) {
  return media.kind === "video" ? (
    <video
      className="draft-media"
      src={media.url}
      controls
      playsInline
      preload="metadata"
      aria-label={`Video by ${AGENT_NAME}: ${media.name}`}
    />
  ) : (
    <img
      className="draft-media"
      src={media.url}
      alt={`Picture by ${AGENT_NAME}: ${media.name}`}
    />
  );
}

function DraftTime({
  at,
  timeZone,
}: {
  at: string;
  timeZone: string | undefined;
}) {
  if (!timeZone) return <LocalStamp at={at} />;
  return (
    <time dateTime={at}>
      {new Date(at).toLocaleString("en-US", {
        timeZone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      })}
    </time>
  );
}

const SENT = new Set(["PUBLISHING", "PUBLISHED", "CANCELED", "FAILED"]);

/** Alexa checks a post she sent back or a video no review passed: nothing to press until she has. */
function HeldForAlexa() {
  return (
    <p className="cf note alexa-held-note" role="status">
      <span className="alexa-badge-face" aria-hidden="true">
        <img src="/images/alexa.jpg" alt="" loading="lazy" />
      </span>
      <span>
        Alexa, our human CMO, is checking this post before it goes out.
      </span>
    </p>
  );
}

/** Where the post stands, in words beside a small mark. */
function DraftState({
  draft,
  canApprove,
  timeZone,
}: {
  draft: Draft;
  canApprove: boolean;
  timeZone: string | undefined;
}) {
  const at = draft.scheduledAt ? new Date(draft.scheduledAt) : null;
  if (draft.heldForReview && !SENT.has(draft.status)) {
    return <span className="state">With Alexa</span>;
  }
  switch (draft.status) {
    case "NEEDS_APPROVAL":
      return (
        <span className="state">
          <StatusDisc status="warn" decorative />
          {canApprove ? "Waiting for you" : "Needs approval"}
        </span>
      );
    case "SCHEDULED":
      return (
        <span className="state">
          <Clock size={13} aria-hidden="true" />
          Goes out{" "}
          {at ? (
            <DraftTime at={at.toISOString()} timeZone={timeZone} />
          ) : (
            "soon"
          )}
        </span>
      );
    case "PUBLISHING":
    case "PUBLISHED":
      return (
        <span className="state">
          <StatusDisc status="ok" decorative />
          Posted
        </span>
      );
    case "CANCELED":
      return <span className="state">Declined. It won't go out.</span>;
    case "DRAFT":
      return <span className="state">Written, no time yet</span>;
    default:
      return (
        <span className="state">
          <StatusDisc status="fail" decorative />
          Didn't go out
        </span>
      );
  }
}

const TIKTOK_MUSIC_URL =
  "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";

/** The day a TikTok video is planned for, in the owner's time zone. */
interface PlannedDay {
  /** "Wednesday, Dec 23" */
  label: string;
  /** The planned day is after today, so pressing Post would send it early. */
  later: boolean;
}

function plannedDay(
  at: Date | string | null,
  timeZone: string | undefined,
): PlannedDay | null {
  if (!at) return null;
  const zone = timeZone ? { timeZone } : {};
  const date = new Date(at);
  const day = (value: Date) => value.toLocaleDateString("en-CA", zone);
  return {
    label: date.toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
      ...zone,
    }),
    later: day(date) > day(new Date()),
  };
}

/** A TikTok video goes out when the owner presses Post, never by itself. */
function TikTokTiming({ planned }: { planned: PlannedDay | null }) {
  return (
    <span className="note">
      Goes out the moment you press Post.
      {planned ? ` Planned for ${planned.label}.` : ""}
    </span>
  );
}

/**
 * TikTok asks its creator to confirm each video, so this is the only way a
 * TikTok video goes out: the owner sees who it posts as and who can see it,
 * chooses what viewers may do, and confirms this video. Nothing is ticked
 * for them. Before its planned day, Post asks once more: an owner who read
 * Post as "approve for that day" sent eleven videos at once (December 2026).
 */
function TikTokConfirm({
  draft,
  actions,
  compact,
  pending,
  planned,
  post,
}: {
  draft: Draft;
  actions: DraftActions;
  compact: boolean;
  pending: boolean;
  planned: PlannedDay | null;
  post: (settings: TikTokSettings) => void;
}) {
  const [allow, setAllow] = useState({
    comment: false,
    duet: false,
    stitch: false,
  });
  const [confirmed, setConfirmed] = useState(false);
  const [early, setEarly] = useState(false);
  const readCreator = actions.tikTokCreator;
  const loadCreator = useCallback(
    () =>
      readCreator(draft.id).catch(() => ({
        creator: null,
        error: "TikTok could not be read. Try again.",
      })),
    [draft.id, readCreator],
  );
  const { value: creatorRead, loading, reload } = useLoaded(loadCreator);
  const creator = creatorRead?.creator ?? null;
  const error = creatorRead?.error ?? null;

  if (error) {
    return (
      <div>
        <p className="note" role="alert">
          {error}
        </p>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={loading}
          onClick={reload}
        >
          {loading ? "Checking…" : "Try again"}
        </button>
      </div>
    );
  }
  if (!creator) {
    return (
      <p className="note" role="status">
        Reading your TikTok account…
      </p>
    );
  }
  const open = creator.privacy_level_options.includes("PUBLIC_TO_EVERYONE");
  if (!open) {
    return (
      <p className="note" role="alert">
        TikTok takes no more videos from {creator.creator_nickname} right now.
        Try again later.
      </p>
    );
  }
  const choices = [
    ["comment", "Allow comments", creator.comment_disabled],
    ["duet", "Allow Duet", creator.duet_disabled],
    ["stitch", "Allow Stitch", creator.stitch_disabled],
  ] as const;
  const send = () =>
    post({
      privacyLevel: "PUBLIC_TO_EVERYONE",
      allowComment: allow.comment && !creator.comment_disabled,
      allowDuet: allow.duet && !creator.duet_disabled,
      allowStitch: allow.stitch && !creator.stitch_disabled,
      promotesOwnBrand: true,
      acceptedMusicUsage: true,
      previewConsent: true,
    });
  const confirmation = (
    <fieldset className="tiktok-confirm" disabled={pending}>
      <legend>Post to TikTok</legend>
      <p>
        Posts as <b>{creator.creator_nickname}</b>. Everyone on TikTok can see
        it.
      </p>
      {choices.map(([key, label, off]) => (
        <label key={key}>
          <input
            type="checkbox"
            checked={allow[key] && !off}
            disabled={off}
            onChange={(event) =>
              setAllow({ ...allow, [key]: event.target.checked })
            }
          />{" "}
          {label}
          {off ? " (turned off in your TikTok settings)" : ""}
        </label>
      ))}
      <p>
        TikTok labels it as promotional content, because it promotes your own
        brand, and as made with AI when {AGENT_NAME} made the video.
      </p>
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />{" "}
        I watched this video, read its caption and want it posted to TikTok. I
        agree to TikTok's{" "}
        <a
          className="ob-link"
          href={TIKTOK_MUSIC_URL}
          target="_blank"
          rel="noreferrer"
        >
          Music Usage Confirmation
        </a>
        .
      </label>
      <TikTokTiming planned={planned} />
      {early && planned ? (
        <div className="crow-confirm" role="group" aria-label="Post early">
          <p>Post this now instead of on {planned.label}?</p>
          <div className="crow-confirm-actions">
            <button
              type="button"
              className="button button-small"
              disabled={pending || !confirmed}
              onClick={send}
            >
              {pending ? "Posting…" : "Post now"}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={pending}
              onClick={() => setEarly(false)}
            >
              Wait until {planned.label}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="button button-small"
          disabled={pending || !confirmed}
          onClick={() => (planned?.later ? setEarly(true) : send())}
        >
          {pending ? "Posting…" : "Post to TikTok"}
        </button>
      )}
      <span className="note">TikTok can take a few minutes to show it.</span>
    </fieldset>
  );
  if (!compact) return confirmation;
  return (
    <details className="draft-review">
      <summary className="button button-small">
        Review <ChevronDown size={14} aria-hidden="true" />
      </summary>
      {confirmation}
    </details>
  );
}

/**
 * A post that waits for the owner, with its picture or video: they watch it
 * and approve, rewrite or decline it right here. A TikTok video is confirmed
 * and posted in one step (`TikTokConfirm`).
 */
export function DraftPost({
  draft,
  actions,
  compact = false,
  canApprove = true,
  timeZone,
}: {
  compact?: boolean;
  canApprove?: boolean;
  timeZone?: string;
  draft: Draft;
  actions: DraftActions;
}) {
  const [pending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [editRevision, setEditRevision] = useState<number | null>(null);
  const editing = editRevision !== null;
  const changed = editing && draft.revision !== editRevision;
  // The owner's yes gets its moment: Cuso's check mark until the card moves on.
  const [approved, setApproved] = useState(false);
  const [text, setText] = useState(draft.text);
  const textId = useId();
  const waiting = draft.status === "NEEDS_APPROVAL";
  const tikTok = draft.provider === "tiktok";
  const network = channelLabel(draft.provider);
  const planned =
    draft.scheduledAt && new Date(draft.scheduledAt).getTime() > Date.now()
      ? new Date(draft.scheduledAt).toISOString()
      : null;
  const tikTokDay = tikTok ? plannedDay(draft.scheduledAt, timeZone) : null;

  const run = (change: () => Promise<string | null>, done?: () => void) =>
    startTransition(async () => {
      const error = await change().catch(
        () => "That didn't go through. Try again.",
      );
      setRefusal(error);
      if (!error) done?.();
    });

  return (
    <div className="card draft">
      <div className="ch">
        <ChannelIcon channel={draft.provider} size={14} />
        <b>Post for {network}</b>
        <span className="sp" />
        <DraftState draft={draft} canApprove={canApprove} timeZone={timeZone} />
      </div>
      <div className="cb">
        {draft.media.map((media) => {
          if (!compact || media.kind === "video") {
            return <MadeMedia key={media.url} media={media} />;
          }
          const large = expanded === media.url;
          const Icon = large ? Minimize2 : Maximize2;
          return (
            <button
              key={media.url}
              type="button"
              className="draft-picture"
              aria-label={`${large ? "Shrink" : "Enlarge"} ${media.name}`}
              aria-expanded={large}
              onClick={() => setExpanded(large ? null : media.url)}
            >
              <MadeMedia media={media} />
              <Icon size={16} aria-hidden="true" />
            </button>
          );
        })}
        {editing ? (
          <div className="field">
            {changed ? (
              <div role="alert">
                This post changed while you were editing. Copy your changes
                before reloading.
                <details>
                  <summary>Show latest text</summary>
                  <p className="txt">{draft.text}</p>
                </details>
              </div>
            ) : null}
            <label htmlFor={textId}>Post text</label>
            <textarea
              id={textId}
              rows={5}
              value={text}
              disabled={pending}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        ) : (
          <p className="txt">{draft.text}</p>
        )}
      </div>
      {approved ? (
        <div className="cf draft-done" role="status">
          <CusoPicture className="draft-done-cuso" art="correct" size={48} />
          {tikTok ? (
            <span>
              <b>Posted.</b> TikTok can take a few minutes to show it.
            </span>
          ) : (
            <span>
              <b>Approved.</b>{" "}
              {planned ? (
                <>
                  It goes out on {network}{" "}
                  <DraftTime at={planned} timeZone={timeZone} />.
                </>
              ) : (
                `It goes out on ${network} in about two minutes.`
              )}
            </span>
          )}
        </div>
      ) : editing ? (
        <div className="cf">
          <button
            type="button"
            className="button button-small"
            disabled={pending || changed || !text.trim() || text === draft.text}
            onClick={() =>
              run(
                () => actions.edit(draft.id, editRevision, text.trim()),
                () => setEditRevision(null),
              )
            }
          >
            {pending ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={pending}
            onClick={() => {
              setText(draft.text);
              setRefusal(null);
              setEditRevision(null);
            }}
          >
            {changed ? "Discard and reload" : "Cancel"}
          </button>
        </div>
      ) : draft.heldForReview && !SENT.has(draft.status) ? (
        <HeldForAlexa />
      ) : waiting && !canApprove ? (
        <p className="cf note">An owner or admin must approve this post.</p>
      ) : waiting ? (
        <div className="cf">
          {tikTok ? (
            <TikTokConfirm
              compact={compact}
              draft={draft}
              actions={actions}
              pending={pending}
              planned={tikTokDay}
              post={(settings) =>
                run(
                  () => actions.approve(draft.id, draft.revision, settings),
                  () => setApproved(true),
                )
              }
            />
          ) : (
            <button
              type="button"
              className="button button-small"
              disabled={pending}
              onClick={() =>
                run(
                  () => actions.approve(draft.id, draft.revision),
                  () => setApproved(true),
                )
              }
            >
              {pending ? "Working…" : "Approve"}
            </button>
          )}
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={pending}
            onClick={() => {
              setText(draft.text);
              setEditRevision(draft.revision);
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className="button button-ghost button-small"
            disabled={pending}
            onClick={() => run(() => actions.decline(draft.id, draft.revision))}
          >
            Decline
          </button>
          {draft.askedIfPosted ? (
            <span className="note">
              Did you already post this? Decline it if you did. Approve and{" "}
              {AGENT_NAME} posts it.
            </span>
          ) : tikTok ? (
            compact && <TikTokTiming planned={tikTokDay} />
          ) : (
            <span className="note">
              {planned ? (
                <>
                  Once you approve, it goes out on {network}{" "}
                  <DraftTime at={planned} timeZone={timeZone} />.
                </>
              ) : (
                `It goes out on ${network} two minutes after you approve.`
              )}
            </span>
          )}
        </div>
      ) : draft.status === "SCHEDULED" ? (
        <div className="cf">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={pending}
            onClick={() => run(() => actions.decline(draft.id, draft.revision))}
          >
            {pending ? "Stopping…" : "Don't post it"}
          </button>
        </div>
      ) : draft.publishedUrl ? (
        <div className="cf">
          <a
            className="button button-secondary button-small"
            href={draft.publishedUrl}
            target="_blank"
            rel="noreferrer"
          >
            See it on {network}
          </a>
        </div>
      ) : null}
      {refusal ? (
        <div className="cf">
          <span className="note" role="alert">
            {refusal}
          </span>
        </div>
      ) : null}
    </div>
  );
}

type Update = CmoOverview["updates"][number];

/** What a report's turn made: its posts to approve, or its pictures and videos. */
export function MadeByCuso({
  update,
  actions,
}: {
  update: Pick<Update, "posts" | "media">;
  actions: DraftActions;
}) {
  if (update.posts.length + update.media.length === 0) return null;
  return (
    <div className="stack-sm">
      {update.posts.map((draft) => (
        <DraftPost key={draft.id} draft={draft} actions={actions} />
      ))}
      {update.media.map((media) => (
        <MadeMedia key={media.url} media={media} />
      ))}
    </div>
  );
}
