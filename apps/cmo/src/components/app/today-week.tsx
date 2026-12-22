"use client";
import { Check, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { channelLabel, formatDay } from "../../lib/calendar";
import { channelTone, formatName } from "../../lib/channels";
import { type LiveMonthStage } from "../../lib/production";
import { withScopedTransition } from "../../lib/scoped-transition";
import { monthEntries, weekAround } from "../../lib/today";
import { ChannelIcon } from "../channel-icon";

type Entry = ReturnType<typeof monthEntries>[number];

/** Posts a day shows before "+N more"; two on a short window. */
const DAY_SHOWS = 3;
const SHORT_SHOWS = 2;

/**
 * Seven days around today (two before, four after); today stands on Iris. A day counts its posts per
 * network and shows the first three; "+N more" or its date opens the whole
 * day in a panel under the week, so the columns keep their size. Today's
 * panel is open at first.
 * On a phone the week is a row of dates over the open day (today at first).
 */
export function WeekStrip({
  entries,
  today,
  openEntry,
  isMade = () => true,
  generatingStage = null,
}: {
  entries: Entry[];
  today: string;
  openEntry: (entryId: string) => void;
  /** Whether a post is made and can open; one still being made cannot. */
  isMade?: (entry: Entry) => boolean;
  generatingStage?: LiveMonthStage | null;
}) {
  // Today stands open from the start; its date or the close button folds it.
  const [openDay, setOpenDay] = useState<string | null>(today);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const days = weekAround(today);
  const shownDay = openDay ?? today;
  const postsOn = (day: string) =>
    entries.filter((entry) => entry.date === day);
  const emptyLabel = (day: string) =>
    generatingStage !== null && day >= today
      ? generatingStage === "planning"
        ? "Being planned"
        : "Generating…"
      : "Nothing";
  const pick = (next: string | null) => {
    const from = openDay;
    withScopedTransition(wrapRef.current, () => setOpenDay(next));
    // Closing from the panel hands focus back to the day it showed.
    if (next === null && from) {
      wrapRef.current
        ?.querySelector<HTMLButtonElement>(`[data-day="${from}"] .week-date`)
        ?.focus();
    }
  };
  const shownPosts = postsOn(shownDay);
  const shownName = formatDay(shownDay, { weekday: "long", day: "numeric" });
  return (
    <div className="week-wrap" ref={wrapRef}>
      <ol className="week" aria-label="This week">
        {days.map((day) => {
          const posts = postsOn(day);
          const isOpen = day === openDay;
          const isToday = day === today;
          const shown = posts.slice(0, DAY_SHOWS);
          const more = posts.length - shown.length;
          const name = formatDay(day, { weekday: "long", day: "numeric" });
          const upcomingEmpty = generatingStage !== null && day >= today;
          return (
            <li
              key={day}
              className={isToday ? "week-day week-today" : "week-day"}
              aria-current={isToday ? "date" : undefined}
              data-day={day}
              data-shown={day === shownDay ? "" : undefined}
              data-empty={posts.length === 0 ? "" : undefined}
            >
              <button
                type="button"
                className="week-date"
                aria-expanded={isOpen}
                aria-controls={isOpen ? panelId : undefined}
                aria-label={`${name}${isToday ? ", today" : ""}: ${posts.length === 1 ? "1 post" : `${posts.length} posts`}`}
                onClick={() => pick(isOpen ? null : day)}
              >
                <span>{formatDay(day, { weekday: "short" })}</span>
                <b className="num">{formatDay(day, { day: "numeric" })}</b>
                {isToday ? <span className="week-label">Today</span> : null}
                <span className="week-total num" aria-hidden="true">
                  {posts.length || ""}
                </span>
              </button>
              {posts.length === 0 ? (
                <span
                  className={
                    upcomingEmpty
                      ? "week-none week-generating note"
                      : "week-none note"
                  }
                >
                  {emptyLabel(day)}
                </span>
              ) : (
                <>
                  <NetworkCounts posts={posts} />
                  <span className="week-posts">
                    {shown.map((entry, index) => (
                      <WeekPost
                        key={entry.id}
                        entry={entry}
                        openEntry={openEntry}
                        made={isMade(entry)}
                        // A short window shows two a day; the third gives way.
                        extra={index === SHORT_SHOWS}
                      />
                    ))}
                  </span>
                  {!isOpen && posts.length > SHORT_SHOWS ? (
                    <button
                      type="button"
                      className={
                        more > 0 ? "week-more" : "week-more week-more-short"
                      }
                      onClick={() => pick(day)}
                    >
                      {more > 0 ? (
                        <span className="more-wide">+{more} more</span>
                      ) : null}
                      <span className="more-short">
                        +{posts.length - SHORT_SHOWS} more
                      </span>
                    </button>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ol>
      {/* The open day in full. A wide screen shows it only once a day is
          picked; the phone always shows it under its row of dates. */}
      <section
        id={panelId}
        className="week-panel"
        aria-label={`${shownName}${shownDay === today ? ", today" : ""}`}
        data-picked={openDay ? "" : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && openDay) pick(null);
        }}
      >
        <div className="week-panel-head">
          <h3>{shownName}</h3>
          {shownPosts.length > 0 ? (
            <>
              <span className="note num">
                {shownPosts.length === 1
                  ? "1 post"
                  : `${shownPosts.length} posts`}
              </span>
              <NetworkCounts posts={shownPosts} />
            </>
          ) : null}
          <button
            type="button"
            className="sheet-close"
            aria-label="Close day"
            onClick={() => pick(null)}
          >
            <X size={16} />
          </button>
        </div>
        {shownPosts.length === 0 ? (
          <p
            className={
              emptyLabel(shownDay) === "Nothing"
                ? "week-panel-empty week-none note"
                : "week-panel-empty week-none week-generating note"
            }
          >
            {emptyLabel(shownDay) === "Nothing"
              ? `Nothing planned for ${formatDay(shownDay, { weekday: "long" })}.`
              : emptyLabel(shownDay)}
          </p>
        ) : (
          <ul className="week-panel-posts">
            {shownPosts.map((entry) => (
              <li key={entry.id}>
                <WeekPost
                  entry={entry}
                  openEntry={openEntry}
                  made={isMade(entry)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * One post of the week: its network mark, its time, its title. Opens it once
 * it is made; until then it is shown but cannot be opened, as on the Calendar.
 */
function WeekPost({
  entry,
  openEntry,
  made,
  extra = false,
}: {
  entry: Entry;
  openEntry: (entryId: string) => void;
  made: boolean;
  extra?: boolean;
}) {
  return (
    <button
      type="button"
      className={`week-post net-${channelTone(entry.channel)}${extra ? " week-post-extra" : ""}`}
      disabled={!made}
      title={made ? undefined : "Being made"}
      onClick={() => openEntry(entry.id)}
      aria-label={`${channelLabel(entry.channel)} ${formatName(entry.channel, entry.format)}${entry.time ? ` at ${entry.time}` : ""}${entry.postedBy === "owner" ? ", posted by you" : entry.status === "published" ? ", out" : ""}${made ? "" : ", being made"}: ${entry.title}`}
    >
      <ChannelIcon channel={entry.channel} size={12} />
      {entry.time ? <span className="num">{entry.time}</span> : null}
      {entry.postedBy === "owner" ? (
        <Check size={11} aria-hidden="true" className="week-post-posted" />
      ) : null}
      <span className="week-post-title">{entry.title}</span>
    </button>
  );
}

/** How many posts a day holds on each network, as small chips on its fill. */
function NetworkCounts({ posts }: { posts: Entry[] }) {
  const counts = new Map<string, number>();
  for (const post of posts) {
    counts.set(post.channel, (counts.get(post.channel) ?? 0) + 1);
  }
  return (
    <ul className="week-nets">
      {[...counts].map(([channel, count]) => (
        <li
          key={channel}
          className={`week-net net-${channelTone(channel)}`}
          aria-label={`${channelLabel(channel)}: ${count}`}
        >
          <ChannelIcon channel={channel} size={11} />
          <span className="num" aria-hidden="true">
            {count}
          </span>
        </li>
      ))}
    </ul>
  );
}
