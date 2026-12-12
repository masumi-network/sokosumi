import type { CmoPublishing } from "@sokosumi/core-client";
import { channelLabel } from "../../lib/calendar";

const list = new Intl.ListFormat("en", { type: "conjunction" });
function networks(channels: string[]) {
  return list.format(channels.map(channelLabel));
}

export function PublishingStatus({
  status,
  canApprove,
  openDraft,
  connect,
}: {
  status: CmoPublishing;
  canApprove: boolean;
  openDraft: (id: string) => void;
  connect?: () => void;
}) {
  const {
    scheduled,
    scheduledChannels,
    written,
    waitingChannels,
    paused,
    pausedChannels,
    draftId,
    needsApproval,
  } = status;
  return (
    <div className="publishing">
      <dl>
        <dt className="num">{scheduled} scheduled</dt>
        <dd>
          {scheduled
            ? `Automatic on ${networks(scheduledChannels)}.`
            : "Nothing will post automatically."}
        </dd>
        {written || paused ? (
          <>
            <dt className="num">{written} written</dt>
            <dd>
              {written
                ? `Copy now or connect ${networks(waitingChannels)}.`
                : "No drafts waiting for a connection."}
            </dd>
            <dt className="num">{paused} paused</dt>
            <dd>
              {paused
                ? `Not written yet. Connect ${networks(pausedChannels)} to start.`
                : "No posts waiting to be written."}
            </dd>
          </>
        ) : null}
        {needsApproval ? (
          <>
            <dt className="num">{needsApproval} to approve</dt>
            <dd>
              {canApprove
                ? "You decide whether to publish."
                : "An owner or admin decides whether to publish."}
            </dd>
          </>
        ) : null}
      </dl>
      {draftId || (connect && paused) ? (
        <div className="publishing-actions">
          {connect ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={connect}
            >
              Connect channels
            </button>
          ) : null}
          {draftId ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => openDraft(draftId)}
            >
              View draft
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
