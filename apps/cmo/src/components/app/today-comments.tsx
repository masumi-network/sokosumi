"use client";

import type { CmoComments, CmoOverview } from "@sokosumi/core-client";
import { ExternalLink, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import type {
  LoadCommentsOptions,
  LoadCommentsResult,
} from "../../app/cmo-actions";
import { useModalDialog } from "../../hooks/effects/use-modal-dialog";
import { AGENT_NAME } from "../../lib/agent";
import { channelLabel } from "../../lib/calendar";
import { safeExternalUrl } from "../../lib/trends";
import { ChannelIcon } from "../channel-icon";
import { LocalStamp } from "../local-day";

/** Comments shown when collapsed; expanding loads all handled history. */
const COMMENTS_SHOWN = 4;
const COMMENTS_PAGE_SIZE = 50;

type CommentStatusFilter = "all" | "replied" | "owner";
type HandledComment = CmoOverview["comments"][number];

function CommentThreadDialog({
  comment,
  onClose,
}: {
  comment: HandledComment;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useModalDialog(dialogRef, true, onClose);

  const networkLabel = channelLabel(comment.network);
  const authorLabel = comment.author ?? "Someone";
  const postUrl = safeExternalUrl(comment.postUrl);
  const commentUrl = safeExternalUrl(comment.commentUrl);
  const replyUrl = safeExternalUrl(comment.replyUrl);
  const replyAction = replyUrl
    ? { href: replyUrl, label: `Open reply on ${networkLabel}` }
    : commentUrl
      ? { href: commentUrl, label: `Open comment on ${networkLabel}` }
      : null;

  return (
    <dialog
      ref={dialogRef}
      className="cmt-dialog"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="cmt-dialog-head">
        <div className="cmt-dialog-author">
          <ChannelIcon channel={comment.network} size={16} />
          <h2 id={titleId} className="cmt-dialog-title">
            {authorLabel}
          </h2>
          <span className="note">on {networkLabel}</span>
          <span className="note num">
            <LocalStamp at={comment.handledAt} />
          </span>
        </div>
        <button
          type="button"
          className="sheet-close"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="cmt-dialog-body">
        {comment.postText || postUrl ? (
          <section className="cmt-dialog-block cmt-dialog-post">
            <div className="cmt-dialog-block-head">
              <span className="cmt-dialog-label">Original post</span>
              {postUrl ? (
                <a
                  className="cmt-dialog-link"
                  href={postUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open post
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              ) : null}
            </div>
            {comment.postText ? (
              <p className="cmt-dialog-copy">{comment.postText}</p>
            ) : null}
          </section>
        ) : null}

        <section className="cmt-dialog-block">
          <div className="cmt-dialog-block-head">
            <span className="cmt-dialog-label">{authorLabel}</span>
            {commentUrl ? (
              <a
                className="cmt-dialog-link"
                href={commentUrl}
                target="_blank"
                rel="noreferrer"
              >
                Open comment on {networkLabel}
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            ) : null}
          </div>
          <p className="cmt-dialog-copy">{comment.text}</p>
        </section>

        {comment.status === "replied" ? (
          <section className="cmt-dialog-block cmt-dialog-reply">
            <div className="cmt-dialog-block-head">
              <span className="cmt-dialog-label">{AGENT_NAME} replied</span>
              {replyAction ? (
                <a
                  className="cmt-dialog-link"
                  href={replyAction.href}
                  target="_blank"
                  rel="noreferrer"
                >
                  {replyAction.label}
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              ) : null}
            </div>
            <p className="cmt-dialog-copy">{comment.reply}</p>
          </section>
        ) : (
          <section className="cmt-dialog-block cmt-dialog-owner">
            <div className="cmt-dialog-block-head">
              <span className="cmt-dialog-label">Left for you</span>
              {commentUrl ? (
                <a
                  className="cmt-dialog-link"
                  href={commentUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open comment on {networkLabel}
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              ) : null}
            </div>
            {comment.note ? (
              <p className="cmt-dialog-copy">{comment.note}</p>
            ) : null}
          </section>
        )}
      </div>
    </dialog>
  );
}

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
  const [networks, setNetworks] = useState<CmoComments["networks"] | null>(
    null,
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<CommentStatusFilter>("all");
  const [networkFilter, setNetworkFilter] = useState<string | null>(null);
  const [selected, setSelected] = useState<HandledComment | null>(null);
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
    else {
      setLoaded(null);
      setLoadingMore(false);
      setLoading(true);
    }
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
      if (!params.network && params.status === "all")
        setNetworks(incoming.networks);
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

  const availableNetworks =
    networks ??
    loaded?.networks ??
    [...new Set(comments.map((comment) => comment.network))].sort();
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
      ? (loaded?.comments ?? [])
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
      : error
        ? ""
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
          {error}{" "}
          {!loaded ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() =>
                void fetchPage({
                  status: statusFilter,
                  network: networkFilter,
                  append: false,
                })
              }
            >
              Try again
            </button>
          ) : null}
        </p>
      ) : null}

      <ul className="cmts" data-expanded={expanded ? "" : undefined}>
        {error && !loaded ? null : visibleComments.length === 0 ? (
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
              <button
                type="button"
                className="button button-ghost button-small"
                onClick={() => setSelected(comment)}
              >
                View
              </button>
            </li>
          ))
        )}
      </ul>

      {selected ? (
        <CommentThreadDialog
          comment={selected}
          onClose={() => setSelected(null)}
        />
      ) : null}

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
