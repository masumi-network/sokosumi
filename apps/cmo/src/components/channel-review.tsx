import type { CmoChannelModeRequest, CmoOverview } from "@sokosumi/core-client";
import { useState } from "react";
import { channelLabel } from "../lib/calendar";

export type SetChannelMode = (
  channel: string,
  mode: CmoChannelModeRequest["mode"],
) => Promise<{ overview: CmoOverview | null; error: string | null }>;

/** Who posts the month: Cuso, or the owner by hand while nothing is connected. */
export type SetPostingMode = (
  mode: CmoOverview["postingMode"],
) => Promise<{ overview: CmoOverview | null; error: string | null }>;

/**
 * Hiring's quiet version of the choice: one switch, on unless the owner asked
 * to review. Off means every post waits for approval. It flips at once and
 * saves behind it, flipping back only if the save fails, so the page never
 * waits on it.
 */
export function AutoPublishSwitch({
  provider,
  overview,
  busy,
  save,
}: {
  provider: string;
  overview: CmoOverview;
  busy: boolean;
  /** Resolves true once saved. */
  save: (mode: "review" | "auto") => Promise<boolean>;
}) {
  const [wanted, setWanted] = useState<boolean | null>(null);
  // TikTok's posting rules need the owner's yes on each video's preview.
  if (provider === "tiktok")
    return (
      <span className="auto-switch-note">
        TikTok asks you to confirm each video
      </span>
    );
  const rule = overview.channelReviews?.[provider];
  const auto =
    rule !== "always" &&
    !(rule !== undefined && new Date(rule).getTime() > Date.now());
  return (
    <label className="auto-switch">
      <span>Auto-publish</span>
      <input
        type="checkbox"
        role="switch"
        aria-label={`Auto-publish on ${channelLabel(provider)}`}
        checked={wanted ?? auto}
        disabled={!overview.viewerCanApprove || busy}
        onChange={(event) => {
          const next = event.currentTarget.checked;
          setWanted(next);
          void save(next ? "auto" : "review").finally(() => setWanted(null));
        }}
      />
    </label>
  );
}

export function ChannelReview({
  provider,
  overview,
  busy,
  save,
}: {
  provider: string;
  overview: CmoOverview;
  busy: boolean;
  save?: (mode: "review" | "review-week" | "auto") => void;
}) {
  const rule = overview.channelReviews?.[provider];
  const week =
    rule && rule !== "always" && new Date(rule).getTime() > Date.now();
  const mode = rule === "always" ? "review" : week ? "review-week" : "auto";
  if (provider === "tiktok")
    return <span className="note">Confirm each video</span>;
  return (
    <div>
      <select
        className="video-setting-select"
        aria-label={`Posting on ${channelLabel(provider)}`}
        disabled={!save || !overview.viewerCanApprove || busy}
        value={mode}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (value === "auto" || value === "review" || value === "review-week")
            save?.(value);
        }}
      >
        <option value="review">Review every post</option>
        <option value="review-week">Review for 7 days</option>
        <option value="auto">Auto-publish</option>
      </select>
      {week ? (
        <p className="note muted">
          Auto-publish resumes{" "}
          {new Date(rule).toLocaleString("en-US", {
            timeZone: overview.timeZone,
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
            timeZoneName: "short",
          })}
          .
        </p>
      ) : null}
    </div>
  );
}
