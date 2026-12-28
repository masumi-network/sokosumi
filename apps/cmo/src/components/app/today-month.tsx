"use client";

import { channelLabel } from "../../lib/calendar";
import { channelTone } from "../../lib/channels";
import { type MonthStatus } from "../../lib/production";
import { monthEntries, monthProgress } from "../../lib/today";
import { ChannelIcon } from "../channel-icon";

type Entry = ReturnType<typeof monthEntries>[number];

/**
 * The month as one bar: out, scheduled, written, still to make. While the
 * month is not made yet it counts the posts ready, and the part still to make
 * pulses while Core makes it.
 */
export function MonthBar({
  entries,
  media,
  month,
  parkedNote,
  upcomingNote,
}: {
  entries: Entry[];
  media: ReadonlySet<string>;
  month: MonthStatus | null;
  parkedNote?: string | null;
  upcomingNote?: string | null;
}) {
  const progress = monthProgress(entries, media);
  const ready = progress.total - progress.planned;
  const making = month !== null && month.stage !== "paused";
  const parts = [
    ["out", "Out", progress.out],
    ["scheduled", "Scheduled", progress.scheduled],
    ["written", "Written", progress.written],
    ["planned", "To make", progress.planned],
    // Only when one did: the bar's usual four stay put.
    ...(progress.notSent > 0
      ? ([["not-sent", "Didn't go out", progress.notSent]] as const)
      : []),
  ] as const;
  return (
    <div className="month">
      <p className="month-lead">
        <span className="value num">{month ? ready : progress.out}</span>
        <span className="muted">
          of {progress.total} {progress.total === 1 ? "post" : "posts"}{" "}
          {month ? "ready" : "out"}
          {parkedNote ? ` (${parkedNote})` : ""}
        </span>
      </p>
      <span
        className="month-bar"
        role="img"
        aria-label={parts.map(([, label, n]) => `${label} ${n}`).join(", ")}
      >
        {parts.map(([key, , count]) =>
          count > 0 ? (
            <span
              key={key}
              className={`month-part month-${key}${making && key === "planned" ? " month-planned-live" : ""}`}
              style={{ flexGrow: count }}
            />
          ) : null,
        )}
      </span>
      <ul className="month-legend">
        {parts.map(([key, label, count]) => (
          <li key={key}>
            <span className={`month-swatch month-${key}`} aria-hidden="true" />
            {label} <b className="num">{count}</b>
          </li>
        ))}
      </ul>
      {upcomingNote ? (
        <p className="note month-upcoming-note">{upcomingNote}</p>
      ) : null}
    </div>
  );
}

/** Each network's posts this month: out on its colour, still to come outlined. */
export function NetworkBars({ entries }: { entries: Entry[] }) {
  const networks = [...new Set(entries.map((entry) => entry.channel))]
    .map((channel) => {
      const mine = entries.filter((entry) => entry.channel === channel);
      return {
        channel,
        total: mine.length,
        out: mine.filter((entry) => entry.status === "published").length,
      };
    })
    .sort((a, b) => b.total - a.total);
  const most = Math.max(1, ...networks.map((network) => network.total));
  return (
    <ul className="netbars">
      {networks.map(({ channel, total, out }) => (
        <li key={channel}>
          <span className="netbars-name">
            <ChannelIcon channel={channel} size={14} />
            {channelLabel(channel)}
          </span>
          <span
            className="netbars-track"
            role="img"
            aria-label={`${channelLabel(channel)}: ${out} of ${total} out`}
            style={{ width: `${(total / most) * 100}%` }}
          >
            {out > 0 ? (
              <span
                className={`netbars-out net-${channelTone(channel)}`}
                style={{ width: `${(out / total) * 100}%` }}
              />
            ) : null}
          </span>
          <span className="netbars-count num">
            {out} of {total}
          </span>
        </li>
      ))}
    </ul>
  );
}
