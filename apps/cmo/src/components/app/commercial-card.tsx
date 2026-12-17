"use client";

import { Clock, Film, Play } from "lucide-react";
import { formatDay } from "../../lib/calendar";
import {
  type CmoCommercial,
  commercialChannelLabel,
  scheduledCommercialProviders,
} from "../../lib/commercials";
import { StatusDisc } from "../status";

/**
 * Weekly commercial video card on the Calendar grid (Mon, Wed or Fri UTC).
 * Completed and failed commercials open CommercialSheet on click; queued or
 * rendering commercials show a quiet dashed making card.
 */
export function CommercialCard({
  commercial,
  open,
  onOpen,
  today,
}: {
  commercial: CmoCommercial;
  open: boolean;
  onOpen: () => void;
  today: boolean;
}) {
  const when = (
    <span className={today ? "cal-when cal-when-today num" : "cal-when num"}>
      <Clock size={12} aria-hidden="true" />
      {today
        ? "Today"
        : formatDay(commercial.scheduledDate, {
            weekday: "short",
            day: "numeric",
          })}
    </span>
  );

  if (commercial.status === "QUEUED" || commercial.status === "RUNNING") {
    return (
      <div className="cal-card cal-making">
        <span className="cal-thumb" aria-hidden="true">
          <span className="cal-making-lines">
            <span />
            <span />
          </span>
        </span>
        <span className="cal-body">
          <span className="cal-meta">
            <Film size={13} aria-hidden="true" />
            <span className="cal-commercial-tag">Commercial</span>
            {when}
          </span>
          {commercial.pillar ? (
            <span className="cal-pillar">{commercial.pillar}</span>
          ) : null}
          <span className="cal-title">{commercial.title}</span>
          <span className="state">
            <span className="ob-box-dot" aria-hidden="true" />
            {commercial.status === "QUEUED"
              ? "Queued to render"
              : "Rendering video"}
          </span>
        </span>
      </div>
    );
  }

  const failed =
    commercial.status === "FAILED" || commercial.status === "CANCELLED";
  const scheduledProviders = [...scheduledCommercialProviders(commercial)];
  const hasTikTokWaiting = commercial.linkedPosts.some(
    (post) => post.needsConfirmation,
  );

  return (
    <button
      type="button"
      className={open ? "cal-card card-focus" : "cal-card"}
      onClick={onOpen}
    >
      <span className="cal-thumb">
        {!failed && commercial.videoUrl ? (
          <>
            <video
              src={`${commercial.videoUrl}#t=0.1`}
              poster={commercial.posterUrl ?? undefined}
              muted
              playsInline
              preload="metadata"
            />
            <Play size={18} className="cal-play" aria-hidden="true" />
          </>
        ) : (
          <Film size={26} aria-hidden="true" />
        )}
        {commercial.durationSeconds ? (
          <span className="cal-slides num">{commercial.durationSeconds}s</span>
        ) : null}
      </span>
      <span className="cal-body">
        <span className="cal-meta">
          <Film size={13} aria-hidden="true" />
          <span className="cal-commercial-tag">Commercial</span>
          {when}
        </span>
        {commercial.pillar ? (
          <span className="cal-pillar">{commercial.pillar}</span>
        ) : null}
        <span className="cal-title">{commercial.title}</span>
        {failed && commercial.error ? (
          <span className="cal-excerpt">{commercial.error}</span>
        ) : null}
        {commercial.status === "UNAVAILABLE" ? (
          <span className="state">Video unavailable</span>
        ) : commercial.status === "CHECKING" ? (
          <span className="state">Checking render status</span>
        ) : failed ? (
          <span className="state">
            <StatusDisc status="fail" decorative />
            {commercial.status === "CANCELLED"
              ? "Cancelled"
              : "Couldn't render"}
          </span>
        ) : scheduledProviders.length > 0 ? (
          <span className="state">
            <StatusDisc status={hasTikTokWaiting ? "warn" : "ok"} decorative />
            {hasTikTokWaiting && scheduledProviders.length === 1
              ? "Needs confirmation on TikTok"
              : `On ${scheduledProviders.map(commercialChannelLabel).join(", ")}`}
          </span>
        ) : (
          <span className="state">
            <StatusDisc status="ok" decorative />
            Ready to schedule or download
          </span>
        )}
      </span>
    </button>
  );
}
