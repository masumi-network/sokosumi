import type { CmoOverview } from "@sokosumi/core-client";
import { useState } from "react";
import { channelLabel } from "../../lib/calendar";
import { StatusDisc } from "../status";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
export type RetryComment = (
  id: string,
  revision: number,
) => Promise<string | null>;

export function missingComment(entry: Entry) {
  return (
    entry.status === "published" &&
    entry.firstComment &&
    entry.firstCommentStatus &&
    entry.firstCommentStatus !== "sent"
  );
}

export function FirstCommentAlert({
  entry,
  overview,
  retry,
  view,
}: {
  entry: Entry;
  overview: CmoOverview;
  retry?: RetryComment;
  view?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reply = entry.channel.toLowerCase() === "x";
  const kind = reply ? "reply" : "comment";
  if (entry.status === "published" && entry.firstCommentStatus === "sent")
    return (
      <p className="state" role="status">
        First {kind} sent for {entry.title}.
      </p>
    );
  if (!missingComment(entry)) return null;
  const failed = entry.firstCommentStatus === "failed";
  const revision = overview.postRevisions[entry.id];
  async function send() {
    if (!retry || revision === undefined || busy) return;
    setBusy(true);
    setError(null);
    try {
      setError(await retry(entry.id, revision));
    } catch {
      setError("Check the live post before trying again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="card comment-alert"
      aria-label={`First ${kind} for ${entry.title}`}
    >
      <div className="state">
        <StatusDisc status="warn" decorative />
        <strong>
          {channelLabel(entry.channel)} post live ·{" "}
          {failed
            ? `First ${kind} failed`
            : entry.firstCommentStatus === "manual"
              ? `First ${kind} missing`
              : `First ${kind} unconfirmed`}
        </strong>
      </div>
      <div>{entry.title}</div>
      <p className="note">
        {failed
          ? `The post went out without its first ${kind}. Retrying sends only the ${kind}.`
          : `Check the live post. If the ${kind} is missing, copy it from the post preview and add it manually.`}
      </p>
      <div className="comment-actions">
        {failed &&
        overview.viewerCanApprove &&
        retry &&
        revision !== undefined ? (
          <button
            className="button button-primary button-small"
            type="button"
            disabled={busy}
            onClick={send}
          >
            {busy ? "Sending…" : `Retry ${kind}`}
          </button>
        ) : null}
        {view ? (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={view}
          >
            View post
          </button>
        ) : null}
        {entry.publishedUrl?.startsWith("https://") ? (
          <a
            className="button button-ghost button-small"
            href={entry.publishedUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open on {channelLabel(entry.channel)}
          </a>
        ) : null}
      </div>
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
