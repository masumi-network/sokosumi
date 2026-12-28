"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { CMO_COMMERCIAL_RETRY_MAX_CREDITS } from "@sokosumi/utils";
import { CalendarDays, Clock, Download, Film, X } from "lucide-react";
import { motion } from "motion/react";
import { useId, useState, useTransition } from "react";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { AGENT_NAME } from "../../lib/agent";
import { formatDay } from "../../lib/calendar";
import {
  type CmoCommercial,
  type CmoCommercialScheduleChannel,
  commercialChannelLabel,
  commercialDefaultCaption,
  commercialDownloadFilename,
  connectedCommercialChannels,
  defaultScheduleDateTime,
  linkedPostSummary,
  localDateTimeToIso,
  type ScheduleCommercialAction,
  scheduledCommercialProviders,
} from "../../lib/commercials";
import { ChannelIcon } from "../channel-icon";
import { StatusDisc } from "../status";
import { SubmitButton } from "../submit-button";

/**
 * Side sheet for a weekly commercial video on the Calendar: plays the MP4
 * inline, offers direct Download MP4 for paid ads, shows channels it is
 * already scheduled on, and lets the owner schedule it to connected channels
 * while keeping TikTok confirmation-required.
 */
export function CommercialSheet({
  commercial,
  overview,
  onClose,
  onSchedule,
  onConnect,
  onRetry,
  now,
}: {
  commercial: CmoCommercial;
  overview: CmoOverview;
  onClose: () => void;
  onSchedule?: ScheduleCommercialAction;
  onConnect?: () => void;
  onRetry?: (commercial: CmoCommercial) => Promise<string | null>;
  now?: Date;
}) {
  const connected = connectedCommercialChannels(overview);
  const alreadyScheduled = scheduledCommercialProviders(commercial);
  const availableChannels = connected.filter(
    (option) => !alreadyScheduled.has(option.key),
  );
  const defaultSlot = defaultScheduleDateTime(overview.timeZone, now);
  const [selected, setSelected] = useState<CmoCommercialScheduleChannel[]>(
    () => (availableChannels.length === 1 ? [availableChannels[0].key] : []),
  );
  const [date, setDate] = useState(defaultSlot.date);
  const [time, setTime] = useState(defaultSlot.time);
  const [caption, setCaption] = useState(() =>
    commercialDefaultCaption(overview.businessName, commercial),
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const dateId = useId();
  const timeId = useId();
  const captionId = useId();

  useEventListener("window", "keydown", (event) => {
    if (event.key === "Escape") onClose();
  });

  const activeSelected = selected.filter((ch) => !alreadyScheduled.has(ch));
  const tikTokSelected = activeSelected.includes("tiktok");
  const autoChannelsSelected = activeSelected.some((ch) => ch !== "tiktok");
  const xSelected = activeSelected.includes("x");

  function toggleChannel(channel: CmoCommercialScheduleChannel) {
    setError(null);
    setNotice(null);
    setSelected((current) =>
      current.includes(channel)
        ? current.filter((item) => item !== channel)
        : [...current, channel],
    );
  }

  function submitSchedule(event: React.FormEvent) {
    event.preventDefault();
    if (!onSchedule || activeSelected.length === 0) return;
    setError(null);
    setNotice(null);

    let scheduledAt: string | undefined;
    if (autoChannelsSelected) {
      const iso = localDateTimeToIso(date, time, overview.timeZone);
      if (!iso) {
        setError("Choose a valid date and time.");
        return;
      }
      scheduledAt = iso;
    }

    startTransition(async () => {
      const failure = await onSchedule(commercial.id, {
        channels: activeSelected,
        ...(scheduledAt ? { scheduledAt } : {}),
        ...(caption.trim() ? { caption: caption.trim() } : {}),
      }).catch(() => "That didn't go through. Try again.");
      if (failure) {
        setError(failure);
        return;
      }
      setSelected([]);
      if (tikTokSelected && autoChannelsSelected) {
        setNotice(
          "Saved for your selected channels. Confirm TikTok and review any pending posts in Waiting for you.",
        );
      } else if (tikTokSelected) {
        setNotice(
          "Saved in Waiting for you on Calendar so you can confirm and post it to TikTok.",
        );
      } else {
        setNotice(
          "Saved for your selected channels. Posts that need approval are in Waiting for you.",
        );
      }
    });
  }

  const ready =
    commercial.status === "COMPLETED" && Boolean(commercial.videoUrl);
  const failed =
    commercial.status === "FAILED" || commercial.status === "CANCELLED";

  return (
    <>
      <motion.div
        className="sheet-scrim"
        aria-hidden="true"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      />
      <motion.aside
        className="sheet"
        role="dialog"
        aria-label={commercial.title}
        initial={{ x: 40, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 40, opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.25, 1, 0.5, 1] as const }}
      >
        <div className="sheet-head">
          <Film size={18} aria-hidden="true" />
          <span>
            Weekly commercial
            {commercial.durationSeconds
              ? ` · ${commercial.durationSeconds}s`
              : ""}
            {commercial.aspectRatio ? ` · ${commercial.aspectRatio}` : ""}
          </span>
          <button
            type="button"
            className="sheet-close"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <p className="note sheet-when">
          <Clock size={13} aria-hidden="true" />
          {formatDay(commercial.scheduledDate, {
            weekday: "long",
            day: "numeric",
            month: "long",
          })}
        </p>

        {commercial.pillar ? (
          <span className="cal-pillar">{commercial.pillar}</span>
        ) : null}
        <h3 className="sheet-title">{commercial.title}</h3>
        {commercial.angle ? <p className="note">{commercial.angle}</p> : null}

        {ready && commercial.videoUrl ? (
          <>
            <video
              className="sheet-media"
              src={commercial.videoUrl}
              poster={commercial.posterUrl ?? undefined}
              controls
              playsInline
              preload="metadata"
              aria-label={`Weekly commercial: ${commercial.title}`}
            />

            <div className="commercial-download-row">
              <a
                className="button button-secondary button-small"
                href={commercial.videoUrl}
                download={commercialDownloadFilename(commercial)}
                target="_blank"
                rel="noreferrer"
              >
                <Download size={14} aria-hidden="true" />
                Download MP4
              </a>
              <span className="note">
                Ready for Meta Ads, Google Ads or TikTok Ads Manager.
              </span>
            </div>

            {commercial.linkedPosts.length > 0 ? (
              <section
                className="commercial-panel"
                aria-label="Scheduled channels"
              >
                <h4 className="commercial-panel-title">Scheduled channels</h4>
                <ul className="commercial-linked-list">
                  {commercial.linkedPosts.map((post) => (
                    <li key={post.id} className="commercial-linked-item">
                      <ChannelIcon channel={post.provider} size={14} />
                      <b>{commercialChannelLabel(post.provider)}</b>
                      <span className="note">
                        {linkedPostSummary(post, overview.timeZone)}
                      </span>
                      {post.publishedUrl ? (
                        <a
                          className="ob-link"
                          href={post.publishedUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {onSchedule ? (
              <section
                className="commercial-panel"
                aria-label="Schedule to social"
              >
                <h4 className="commercial-panel-title">
                  <CalendarDays size={15} aria-hidden="true" />
                  Schedule to social
                </h4>

                {connected.length === 0 ? (
                  <div className="stack-sm">
                    <p className="note">
                      Connect{" "}
                      {overview.tiktokEnabled
                        ? "Instagram, TikTok, YouTube or X"
                        : "Instagram, YouTube or X"}{" "}
                      to schedule this commercial.
                    </p>
                    {onConnect ? (
                      <div>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={onConnect}
                        >
                          Connect a channel
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : availableChannels.length === 0 ? (
                  <p className="note">
                    This commercial is already scheduled or waiting confirmation
                    on every connected video channel.
                  </p>
                ) : (
                  <form className="commercial-form" onSubmit={submitSchedule}>
                    <div
                      className="cal-filters"
                      role="group"
                      aria-label="Choose channels"
                    >
                      {connected.map((option) => {
                        const used = alreadyScheduled.has(option.key);
                        const picked =
                          !used && activeSelected.includes(option.key);
                        return (
                          <button
                            key={option.key}
                            type="button"
                            className="chip"
                            disabled={used || pending}
                            aria-pressed={picked}
                            onClick={() => toggleChannel(option.key)}
                          >
                            <ChannelIcon channel={option.key} size={13} />
                            {option.label}
                            {used ? " (scheduled)" : ""}
                          </button>
                        );
                      })}
                    </div>

                    {tikTokSelected ? (
                      <p className="commercial-tiktok-note" role="note">
                        <StatusDisc status="warn" decorative />
                        <span>
                          Needs confirmation on TikTok. TikTok videos are never
                          auto-published. We will save a draft in Waiting for
                          you so you can confirm and post it there.
                        </span>
                      </p>
                    ) : null}

                    {autoChannelsSelected ? (
                      <div className="commercial-when-grid">
                        <div className="field">
                          <label htmlFor={dateId}>Date</label>
                          <input
                            id={dateId}
                            type="date"
                            value={date}
                            disabled={pending}
                            onChange={(event) => setDate(event.target.value)}
                            required
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={timeId}>
                            Time ({overview.timeZone})
                          </label>
                          <input
                            id={timeId}
                            type="time"
                            value={time}
                            disabled={pending}
                            onChange={(event) => setTime(event.target.value)}
                            required
                          />
                        </div>
                      </div>
                    ) : null}

                    <div className="field">
                      <label htmlFor={captionId}>Caption</label>
                      <textarea
                        id={captionId}
                        rows={3}
                        value={caption}
                        disabled={pending}
                        onChange={(event) => setCaption(event.target.value)}
                      />
                      {xSelected && caption.trim().length > 280 ? (
                        <span className="note">
                          X posts are limited to 280 characters unless your
                          account has X Premium.
                        </span>
                      ) : null}
                    </div>

                    <div className="commercial-submit-row">
                      <button
                        type="submit"
                        className="button button-small"
                        disabled={pending || activeSelected.length === 0}
                      >
                        {pending
                          ? "Scheduling…"
                          : tikTokSelected && !autoChannelsSelected
                            ? "Save TikTok draft"
                            : "Schedule to social"}
                      </button>
                    </div>
                  </form>
                )}

                {notice ? (
                  <p className="note" role="status">
                    {notice}
                  </p>
                ) : null}
                {error ? (
                  <p className="note" role="alert">
                    {error}
                  </p>
                ) : null}
              </section>
            ) : null}
          </>
        ) : commercial.status === "UNAVAILABLE" ? (
          <div className="commercial-panel">
            <p className="state">Video unavailable</p>
            <p className="note">
              The video file couldn’t be opened. Check again later.
            </p>
          </div>
        ) : commercial.status === "CHECKING" ? (
          <div className="commercial-panel">
            <p className="state">Checking render status</p>
            <p className="note">
              {AGENT_NAME} is checking whether the video started. This page will
              update when the check finishes.
            </p>
          </div>
        ) : failed ? (
          <div className="commercial-panel">
            <p className="state">
              <StatusDisc status="fail" decorative />
              {commercial.status === "CANCELLED"
                ? "Cancelled"
                : "Couldn't render"}
            </p>
            <p className="note">
              {commercial.error ?? "This commercial could not be rendered."}
            </p>
            {commercial.canRetry && onRetry ? (
              <>
                <p className="note">
                  Retrying costs up to {CMO_COMMERCIAL_RETRY_MAX_CREDITS}{" "}
                  credits. {AGENT_NAME} will schedule the video on connected
                  channels in your strategy and follow your review settings.
                </p>
                <form
                  action={async () => {
                    setError(null);
                    const failure = await onRetry(commercial).catch(
                      () =>
                        "Couldn’t confirm the retry. Refresh Calendar to check its status.",
                    );
                    if (failure) setError(failure);
                    else onClose();
                  }}
                >
                  <SubmitButton className="button button-secondary button-small">
                    Ask {AGENT_NAME} to try again
                  </SubmitButton>
                </form>
              </>
            ) : null}
            {error ? (
              <p className="note" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="commercial-panel">
            <p className="state">
              <span className="ob-box-dot" aria-hidden="true" />
              {commercial.status === "QUEUED"
                ? "Queued to render"
                : "Rendering video"}
            </p>
            <p className="note">
              {AGENT_NAME} is rendering this commercial. Once finished, you can
              play it here, schedule it to your channels or download the MP4.
            </p>
          </div>
        )}
      </motion.aside>
    </>
  );
}
